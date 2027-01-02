import { applyHookCheck } from "./hook-check.js";
import { MASTER_TARGET_SECONDS as TARGET_MIN_SECONDS, masterWordBudget, logUsableWordBudget, applySpeechCeiling, TEASER_CEILING_SECONDS } from "./runtime-budget.js";
import { assertPublishStuck, assertVideoExistsForRecord } from "./publish-assertion.js";
import { readLedger } from "./neuron-budget.js";
import fs from "node:fs/promises";
import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { pickTodaysBook, pickTodaysBookForChannel } from "./catalog.js";
import { runWorkersAi, generateScript, generateBonusScenes, topupScenesForRound, generateTrendExplainer, translateMeta, translateCaptionsLocal, VIDEO_LANGS, pickTodaysFormat, sanitizeScenePauses, generateCuriosityTitle, generateNumberTitle, pickTitleStyleIndex, pickTodaysStoryMode, shiftStoryMode, getTodaysGroundingItems, getTodaysEvidenceItem, lintUnsupportedClaims, regenerateClosingLine, sceneWordStats, wordCount, logAiUsageSummary, normalizeSpokenSentence, repairRepeatedSentences, repairScriptQuality, MIN_SCENE_WORDS, SCRIPT_REPAIR_MAX_SCENES, REPAIR_TARGET_MAX_WORDS,
  REPAIR_DEGENERATE_WORDS,
  assertScenePlanFits,
  deriveSceneCount,
  estimateRunNeurons,
  flushSpendWrites,
  shortTitleFrom,
  capTitle,
} from "./cf-ai.js";
import { fetchStockClip, fetchUnsplashPhoto, unsplashAttributionLine } from "./assets.js";

// Record what this run actually spent, so the next run's allowance guard is not guessing
// (main, 2026-12-24). Best effort: a ledger failure must never fail a run that already published.
async function recordNeuronSpend() {
  // The ledger is written call by call now (main, 2026-12-27): this only flushes the queue and says
  // what the books hold, so a run never adds its total a second time on top of the per-call writes.
  try {
    await flushSpendWrites();
    const ledger = await readLedger();
    const spent = estimateRunNeurons();
    console.log(`Workers AI spend this run: ${spent.toFixed(0)} neurons recorded call by call (ledger total ${Number(ledger.neurons || 0).toFixed(0)})`);
  } catch (e) {
    console.warn(`Could not finish recording this run's neuron spend: ${e.message}`);
  }
}

import { loadUsedClipIds, saveUsedClipIds } from "./scene-history.js";
import { readYieldHistory, writeYieldHistory, pessimisticYield, recordYieldRun } from "./scene-yield.js";
import { synthesizeVoice, resolveRotationRun } from "./voice.js";
import { assertSaneAudioFile } from "./audio-guard.js";
import { ensurePiperVoiceForDay } from "./piper-setup.js";
import { rotationRequiresPrivate } from "./languages.js";
import { exceedsVoicelessThreshold } from "./voiceless-gate.js";
import { fetchBackgroundMusic, attributionLine } from "./music.js";
import { loadUsedMusicTitles, saveUsedMusicTitles } from "./music-history.js";
import { buildScene, buildNewsScene, renderNewsCard, renderEvidenceCard, extractQcStills, concatScenes, buildSrt, generateThumbnail, probeDuration, mixBackgroundMusic, normalizeLoudness, extendMasterToSeconds, pickTodaysCaptionStyle, captionStyleForScene, tagVideoMetadata, tagThumbnailMetadata, getLastOutputQuality } from "./render.js";
import { exiftool } from "exiftool-vendored";
import { requireLongFormMaster, uploadVideo, uploadCaptionTrack, uploadThumbnail, addVideoToPlaylist, publishVideo, getYoutubeClient, checkVideoTrainability, isQuotaLatched } from "./youtube.js";
import { appendVideoEntry, loadRecentTitles, loadManifest } from "./manifest.js";
import { buildDailyCommunityPost } from "./community-post.js";
import { pickTodaysTrend, fetchTopHeadline, fetchTopHeadlines, buildNewsSceneLine } from "./daily-trend.js";

// Runs `items` through `fn` with at most `limit` in flight at once, preserving output order.
// Used for the per-scene caption translation loop below, which previously awaited each of
// ~690 (scenes x languages) Workers AI calls one at a time — a single slow/retried call could
// silently stall the whole run for minutes with nothing printed to the log.
async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

// Passed in by the workflow (see daily-video.yml). Channel 1 keeps unsuffixed filenames so
// its existing history isn't disturbed; channels 2/3 get their own suffixed files so their
// playlists/manifest don't overwrite each other.
const CHANNEL_ID = process.env.CHANNEL_ID || "1";

// Black-and-white thumbnail schedule. On any given day exactly ONE channel gets a black-and-white
// thumbnail (every other channel keeps its normal colour one), and the B&W slot moves to the next
// channel each day. The B&W thumbnail also alternates between the plain and text versions day to
// day, so over a full cycle every channel gets both. Anchor day = 2026-09-20: channel 4 (plain),
// then 2026-09-21: channel 3 (text), then 2026-09-22: channel 1 (plain), then back to channel 4
// (text), and so on. Channel 2 is paused, so it isn't in the rotation — add "2" to the array
// (in the position you want) when it resumes. UTC days, same as the scheduled runs.
const BW_CHANNEL_ROTATION = ["4", "3", "1"];
const BW_ANCHOR_EPOCH_DAY = Math.floor(Date.UTC(2026, 8, 20) / 86400000);
function blackAndWhiteSlotForToday() {
  const epochDay = Math.floor(Date.now() / 86400000);
  const n = epochDay - BW_ANCHOR_EPOCH_DAY;
  const mod = (a, m) => ((a % m) + m) % m;
  return {
    channel: BW_CHANNEL_ROTATION[mod(n, BW_CHANNEL_ROTATION.length)],
    variant: mod(n, 2) === 0 ? "A" : "B", // A = plain photo, B = title-text version
  };
}
// thumbnail-report.js can lock in a single "winner" variant for every video once it has enough
// CTR data. That would end the daily plain/text alternation, so it is OFF by default — the report
// still runs and records the numbers. Set to true to let a decided winner override the rotation.
const USE_THUMBNAIL_WINNER_LOCK = false;

// Audio policy: background music stays on, but only calm/relaxed/mellow/uplifting tracks —
// see GOOD_FEELS/BAD_FEELS in music.js, which already excludes anything dark, aggressive,
// intense, or action-coded before it's ever a candidate. Set to false to go narration-only.
const ENABLE_BACKGROUND_MUSIC = true;

// categoryId now comes from the BOOK being featured today (book.categoryId, set per-title in
// catalog.js), not the channel. pickTodaysBook() rotates every channel through the full 7-book
// catalog (just offset by a day), so a channel-level category was wrong on ~6 of every 7
// uploads per channel — e.g. a Bitcoin teaser tagged "Entertainment" just because it landed on
// whichever channel's fallback happened to be set that way. This fallback ("28") only fires if
// a catalog entry is somehow missing its own categoryId.
const FALLBACK_CATEGORY_ID = "28";

// Optional "Video Location" (PDF checklist item), sent via videos.insert's recordingDetails.
// Defaults to a locationDescription-only value of "United States" — no lat/lng, so it names a
// region without pinning to one point, matching all three channels' US-Eastern-scheduled, US-
// audience targeting (see daily-video.yml). GitHub Actions always sets the env var (as an empty
// string) even when the repo `vars.YT_VIDEO_LOCATION_DESCRIPTION` itself is unset, so `??` alone
// can't tell "unset" from "explicitly cleared" — an empty string is treated as "use the default"
// here; set it to the literal word "off" in repo variables to turn video location off entirely.
const rawLocationEnv = process.env.YT_VIDEO_LOCATION_DESCRIPTION;
const VIDEO_LOCATION_DESCRIPTION =
  rawLocationEnv === "off" ? "" : (rawLocationEnv || "United States");

// SEO file-rename step: a widely-repeated (and unconfirmed by any official YouTube source)
// claim is that the algorithm weighs the raw uploaded filename alongside title/description/
// tags, and gives a small discovery boost to files whose name isn't a generic export string
// like "VID_2026...mp4". There's no solid evidence this materially moves recommendations, but
// it's free (no extra render cost, no API cost, no risk of rejection) — so it's applied on
// every upload rather than skipped outright. Keep expectations calibrated: this is not the
// "biggest secret", it's a zero-cost extra in case it helps at the margin.
// Capitalizes just the first letter — the catalog's `angle` strings are a mix of
// ("AI & the information economy") and lowercase-first ("the science of happiness") since they
// were originally only ever used mid-sentence in descriptions/tags. Now that `angle` alone
// drives the public-facing title (no more book name in titles/filenames — see below), this
// keeps every title starting with a capital letter without hand-fixing each catalog entry.
function capitalizeFirst(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// Random integer in [100,000,000, 2,000,000,000], comma-formatted (e.g. "1,234,567,890") — NEVER
// spelled out in words. Used by the number-title rotation further down. Generated in code, not
// left to the AI model, so the exact digits/comma placement are guaranteed correct; the model is
// only told to reproduce this verbatim inside a title, and that's double-checked after generation.
function formatBigNumber() {
  const min = 100_000_000;
  const max = 2_000_000_000;
  const n = Math.floor(Math.random() * (max - min + 1)) + min;
  return n.toLocaleString("en-US");
}

// Logs (never blocks) the current third-party AI-training permission for a just-uploaded video —
// see checkVideoTrainability in youtube.js for why this is read-only. Called once per upload
// (main video + Short), right after each goes up.
async function logTrainabilityStatus(videoId, label) {
  try {
    const permitted = await checkVideoTrainability(videoId);
    const isOff = !permitted || permitted === "none" || (Array.isArray(permitted) && permitted.length === 0);
    if (isOff) {
      console.warn(
        `${label}: third-party AI training is OFF (permitted: ${JSON.stringify(permitted)}). ` +
          `This is a one-time CHANNEL setting in YouTube Studio (or Content Manager) — this script ` +
          `cannot turn it on per video, only verify it. See SETUP.md.`
      );
    } else {
      console.log(`${label}: third-party AI training is ON (permitted: ${JSON.stringify(permitted)}).`);
    }
  } catch (e) {
    console.warn(`${label}: could not verify third-party AI training status:`, e.message);
  }
}

function slugifyForFilename(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 80)
    .replace(/-+$/, "");
}

// Renames (copies, so the original render is untouched for debugging) the finished file to a
// keyword-bearing name right before it's streamed to the Data API. Returns the new path.
// extension covers both the video (.mp4) and, since the PDF's file-naming item explicitly
// calls out the thumbnail too, the thumbnail (.jpg).
async function renameForUpload(sourcePath, keywordText, extension = "mp4") {
  const slug = slugifyForFilename(keywordText) || "hdl-group-video";
  const destPath = path.join(BUILD_DIR, `${slug}.${extension}`);
  if (destPath !== sourcePath) await fs.copyFile(sourcePath, destPath);
  return destPath;
}

const BUILD_DIR = path.resolve("build");
const SITE_URL = "https://highdefinitionlearning.pages.dev/"; // every description link points here, not the per-book page

// Sibling-channel cross-promotion, matching the "SUB TO ALL CHANNELS" block every competitor
// video carries. Optional by design (falls back to no block at all) since this repo doesn't
// otherwise store the other 2 channels' URLs anywhere — set these as repo Variables
// (Settings -> Secrets and variables -> Actions -> Variables) once you have each channel's
// public @handle URL: HDL_CHANNEL_1_URL, HDL_CHANNEL_2_URL, HDL_CHANNEL_3_URL.
const HDL_CHANNEL_URLS = {
  1: process.env.HDL_CHANNEL_1_URL || "",
  2: process.env.HDL_CHANNEL_2_URL || "",
  3: process.env.HDL_CHANNEL_3_URL || "",
};

// Builds the cross-channel subscribe block for every channel EXCEPT the one uploading right now.
// Returns "" (no block) if fewer than 2 sibling URLs are configured, so a half-filled-in setup
// never ships an awkward 1-line "SUB TO ALL CHANNELS" pointing at just one other channel.
function buildSubscribeBlock(currentChannelId) {
  const siblings = Object.entries(HDL_CHANNEL_URLS)
    .filter(([id, url]) => id !== String(currentChannelId) && url)
    .map(([, url]) => url);
  if (siblings.length < 2) return "";
  return `\n\nSUB TO ALL HDL GROUP CHANNELS\n${siblings.join("\n")}`;
}
const PADDING_SECONDS = 0.3; // per-scene buffer after the voice line finishes, before the next scene cuts in — was 0.8s, tightened to shorten the gap between sentences (each scene is ~1 sentence in this pipeline, so this buffer IS the inter-sentence pause). Kept slightly above 0 rather than 0 flat so the cut doesn't feel like it's clipping the last word of narration.
const MIN_SCENE_SECONDS = 4;
const MAX_SCENE_SECONDS = 45;
const SHORT_MIN_SECONDS = 40; // Short target window — comfortably inside YouTube's Shorts duration
const SHORT_MAX_SECONDS = 65; // limit under either the old 60s rule or the current 3-minute one

// The main script's scene/word counts (cf-ai.js) are tuned to land near 10 minutes, but the
// exact result depends on the TTS voice's actual reading pace, which can drift. Rather than
// trust that estimate, the REAL total runtime is measured after synthesis (every scene's
// duration comes from its actual audio file, not a word-count guess) and topped up with extra
// scenes if it still lands under this floor — so "above 8 minutes" is enforced directly against
// measured audio, not against a script-length assumption that can go stale.

// H1 observability: per-call Workers AI token usage summary prints on EVERY exit path
// (success, duration-gate failure, claims-lint failure, quota 429) so even failed runs
// leave a quota-accounting trail in the CI log. Registered at module scope so calls made
// before script generation (trend tie-in selection) are covered too. Logging only.
process.on("exit", () => {
  try {
    logAiUsageSummary();
  } catch {}
});
// Channel 2 runs in a lighter AI mode (owner asked for less AI use on channel 2, Sep 23):
// news segment on the cheaper 8B model and only 1 top-up round.
const LOW_AI_CHANNEL = CHANNEL_ID === "2";
// Top-up is OFF (main's decision 2026-12-14, after run 49191794620). That run had a complete
// 36-scene 883-word script, clips that passed the 1080p60 gate and a ~6-minute cut, then spent its
// last neurons on the bonus round, hit 429/4006 and published nothing. The encoded 480s gate
// is independent of this switch.
// when it comes back it stays non-fatal (a 429/4006 inside a round logs and skips).
const TOPUP_ENABLED = false;
const MAX_TOPUP_ROUNDS = TOPUP_ENABLED ? (LOW_AI_CHANNEL ? 1 : 2) : 0; // was 4 — cut to stay inside the free Workers AI daily allowance; the 2+ min news segment now covers most of the runtime gap
const TOPUP_SCENES_PER_ROUND = 10; // floor per round; each round is right-sized from the measured shortfall up to TOPUP_MAX_SCENES_PER_ROUND (owner review 2026-11-03)
const TOPUP_MAX_SCENES_PER_ROUND = 30; // same call-count cap as before; a larger request uses more output tokens in that one call (max_tokens scales in cf-ai.js) - not zero-quota, just no extra calls. 24 -> 30 after production logs (2026-11-02) showed ch2 needs avg >= 6.62s/scene to clear 510s with 24, but measured 6.3-7.0s

// YouTube's auto-rendered chapter bar requires: first chapter at 0:00, at least 3 chapters
// total, and each at least this many seconds apart from the previous one, in ascending order.
const MIN_CHAPTERS_TO_INCLUDE = 3;

// snippet.tags is a single flat array (not per-locale) — YouTube also rejects the whole upload
// if the combined tags string goes over roughly 500 characters, so multilingual tags are added
// up to this budget rather than unconditionally for all 15 languages.
// Competitor analysis (see analyze-competitor.js) found top-performing videos ship with ZERO
// tags — YouTube's ranking signal comes from title/thumbnail/retention, not the tags field.
// TAGS_ENABLED is a full kill switch: false means every video/Short uploads with NO tags at all
// (skips the multilingual/trending-keyword tag computation entirely, not just the upload field),
// as a real test of "does removing tags change anything." Flip back to true (or ask to have it
// flipped back) to restore tags exactly as they were — nothing below this flag was deleted, only
// gated, so re-enabling needs no other changes. TAGS_CHAR_BUDGET below still applies whenever
// TAGS_ENABLED is true.
const TAGS_ENABLED = false;

// Dropped from 460 to 180: the fixed 5 + weekly-top-2 keywords (added unconditionally below,
// no budget check) still land on every upload either way; this just stops the multilingual/daily
// trending tags from maxing out the full ~500-char field for a signal that isn't earning its
// keep. Multilingual tags and trending tags still get a modest allowance, just not the whole budget.
const TAGS_CHAR_BUDGET = 180;
const MAX_TAG_LENGTH = 100; // YouTube rejects any single tag over 100 chars

// If more than this fraction of scenes end up with no narration (Fish Audio down, key revoked,
// the Aug 31 2026 free-model promo ending, etc.), the run still PUBLISHES everything as normal —
// captions-only fallback is fine for an occasional flaky scene — but throws at the very end so
// GitHub Actions shows a red X and you actually notice, instead of silently shipping an
// all-silent video indefinitely. The throw happens after uploads, so it never blocks publishing.
const VOICE_FAILURE_THRESHOLD = 0.2; // 20%
// 2026-12-21 (main): once a video is on YouTube the run's exit status reports the publish, not
// whatever breaks afterwards. Run 50252179769 published ISpggIpktjo and then exited 1 on caption
// debt, so Actions showed a red run for a video that was live - a false failure is worse than a
// missing one, because the retry logic and the on-call reading both treat red as "nothing shipped".
// Any id added here means the outcome happened; a later break is named in the log instead.
const PUBLISHED = { videoIds: [] };

// 2026-12-30 (main): a cancellation between the master getting its publishAt and the Short getting
// its own left HeMRLSR01yE private and invisible for twelve hours. The id is written to disk the
// moment it exists, so the workflow can schedule whatever was already uploaded when a run dies.
function recordUploadedId(id) {
  PUBLISHED.videoIds.push(id);
  try {
    mkdirSync(path.join(BUILD_DIR, "qc"), { recursive: true });
    writeFileSync(path.join(BUILD_DIR, "qc", "uploaded-ids.json"), JSON.stringify(PUBLISHED.videoIds));
  } catch (e) {
    console.warn("Could not record the uploaded id:", e.message);
  }
}

// Cloudflare's m2m100 model uses its own short codes (zh, es, fr...) for translation —
// those must stay untouched in VIDEO_LANGS. YouTube's localizations map, however, requires
// proper BCP-47 tags and rejects a couple of the short codes outright (most notably plain
// "zh", which YouTube wants as zh-Hans or zh-Hant) — an unrecognized code anywhere in the
// localizations map fails the ENTIRE upload with a generic, useless "invalidVideoMetadata"
// error. This maps Cloudflare's code -> the YouTube-safe equivalent only where they differ.
const YT_LOCALE_MAP = {
  zh: "zh-Hans",
};

// mm:ss for anything under an hour, h:mm:ss beyond that — matches YouTube's own timestamp format.
function formatTimestamp(totalSeconds) {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m);
  const ss = String(sec).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

// Detect verbatim recycled spoken sentences across the final cut, including topups/news.
// This is a narrow repetition gate, not factual or semantic verification.
function repeatedSpokenSentences(scenes,{minWords=12}={}){
 const seen=new Map(),flags=[];
 for(const [sceneIndex,scene] of scenes.entries()){
  for(const raw of String(scene.line||'').split(/(?<=[.!?])\s+/)){
   const text=normalizeSpokenSentence(raw); // shared with the pre-build repair (cf-ai.js) - keep the two judging the exact same text
   if(text.split(' ').filter(Boolean).length<minWords)continue;
   if(seen.has(text))flags.push({sceneIndex,firstSceneIndex:seen.get(text),sentence:raw});
   else seen.set(text,sceneIndex);
  }
 }
 return flags;
}

// Topic-level chapters. The old rule cut a chapter every 10 seconds (37 marks in an 8 minute
// video, with generic "Part N" labels and a last mark a few seconds before the end). Now:
//  - a chapter is at least MIN_CHAPTER_GAP_SECONDS long (about a minute),
//  - the news segment and the closing call-to-action each get their own named chapter,
//  - the last chapter is never shorter than MIN_LAST_CHAPTER_SECONDS (a too-close mark is dropped),
//  - labels are short complete phrases from the scene's own line, never "Part N".
// Chapter text only goes in the description; the 16 caption tracks are not touched by this.
const MIN_CHAPTER_GAP_SECONDS = 55;
const MIN_LAST_CHAPTER_SECONDS = 30;

function chapterLabel(line, fallback) {
  const MAX_CHARS = 38;
  const clean = String(line || "").trim().replace(/\s+/g, " ");
  if (!clean) return fallback;
  // First sentence/clause that fits, otherwise whole words with an ellipsis.
  const window = clean.slice(0, MAX_CHARS + 1);
  const cut = Math.max(window.lastIndexOf("."), window.lastIndexOf("!"), window.lastIndexOf("?"), window.lastIndexOf(","));
  let label = cut > 12 ? clean.slice(0, cut).trim() : null;
  if (!label) {
    if (clean.length <= MAX_CHARS) label = clean;
    else {
      const words = clean.slice(0, MAX_CHARS).split(" ");
      words.pop();
      label = words.join(" ").trim().replace(/[,;:\-\u2014]+$/, "") + "\u2026";
    }
  }
  label = label.replace(/^[\W_]+/, "");
  return label ? label.charAt(0).toUpperCase() + label.slice(1) : fallback;
}

function buildChapters(scenes) {
  const total = scenes.reduce((a, s) => a + s.duration, 0);
  const marks = [];
  let elapsed = 0;
  let last = -Infinity;
  for (let i = 0; i < scenes.length; i++) {
    const sc = scenes[i];
    const prev = scenes[i - 1];
    const isNewsStart = sc.isNewsSegment && !(prev && prev.isNewsSegment);
    const isCta = i === scenes.length - 1 && scenes.length > 1;
    const afterNews = prev && prev.isNewsSegment && !sc.isNewsSegment;
    let label = null;
    let force = false;
    if (i === 0) { label = "Intro"; force = true; }
    else if (isNewsStart) { label = "What\u2019s trending now"; force = elapsed - last >= 25; }
    else if (isCta) { label = "Get the book"; force = elapsed - last >= 25; }
    else if (afterNews) { label = chapterLabel(sc.line, "Back to the main idea"); force = elapsed - last >= 40; }
    else if (elapsed - last >= MIN_CHAPTER_GAP_SECONDS) { label = chapterLabel(sc.line, "Next idea"); force = true; }
    if (force && label) {
      marks.push({ time: elapsed, label });
      last = elapsed;
    }
    elapsed += sc.duration;
  }
  // Never leave a tiny final chapter: drop the last mark if less than MIN_LAST_CHAPTER_SECONDS remain.
  while (marks.length > 1 && total - marks[marks.length - 1].time < MIN_LAST_CHAPTER_SECONDS) marks.pop();
  // De-duplicate identical neighbouring labels.
  return marks.filter((m, i) => i === 0 || m.label !== marks[i - 1].label);
}

// Reuses the translated titles already fetched for `localizations` (zero extra Cloudflare
// calls). Pulls the core keyword phrase out of each language's translated title — dropping the
// " — angle | HDL Group" boilerplate — and adds it as a tag, up to TAGS_CHAR_BUDGET so the
// combined tags string never risks YouTube's ~500-char limit on the whole video.
function buildMultilingualTags(localizations, baseTags) {
  const tags = [];
  let usedChars = baseTags.join(",").length;
  for (const loc of Object.values(localizations)) {
    if (!loc?.title) continue;
    const coreKeyword = loc.title.split(/[—|]/)[0].trim();
    if (!coreKeyword || coreKeyword.length > MAX_TAG_LENGTH) continue;
    const addLen = coreKeyword.length + 1; // +1 for the join comma
    if (usedChars + addLen > TAGS_CHAR_BUDGET) break;
    tags.push(coreKeyword);
    usedChars += addLen;
  }
  return tags;
}

// Reads keywords-weekly.json (written every Monday 5am Africa/Johannesburg — see
// hdl-keyword-update.yml) and keywords-daily.json (written every day 5pm Africa/Johannesburg —
// see hdl-keyword-update-daily.yml) and turns them into extra tags, in the requested order:
// consistent keywords first, then this week's 2 trending words, then the rest (refreshed daily).
// This is the functional stand-in for YouTube Studio's "upload defaults" keywords box, which has
// no YouTube Data API field at all — the API only exposes per-video tags (set here, every
// upload) and channel-level Keywords (set separately by update-keywords.js via
// setChannelKeywords). Silently returns [] for whichever file doesn't exist yet or is malformed,
// so a missing/broken keyword file never blocks a daily upload.
//
// Three tiers on purpose:
//  - loadFixedWeeklyKeywords(): the 5 constant terms (Google, YouTube, MrBeast, Artificial
//    Intelligence (AI), Mirror Movie). Called FIRST, added UNCONDITIONALLY (no budget check) —
//    these 5 short words are nowhere near YouTube's ~500-char tags cap, so there's no scenario
//    where they get crowded out. Guarantees they're on every video AND every Short, every day.
//  - loadWeeklyTop2Keywords(): the 2 words locked in for the week, right after the fixed 5.
//    Also added UNCONDITIONALLY — 2 short words can't blow the budget either.
//  - loadDailyTrendingTags(usedChars): everything else, refreshed daily at 5pm, added AFTER the
//    fixed 5 + weekly 2 + multilingual tags, filling whatever budget remains. NOT guaranteed —
//    how many make it on depends on how much room is left.
async function loadWeeklyKeywordsFile() {
  try {
    const raw = await fs.readFile(path.join(process.cwd(), "keywords-weekly.json"), "utf8");
    return JSON.parse(raw);
  } catch {
    return null; // no weekly file yet, or it's malformed — not a reason to fail the day's upload
  }
}

async function loadDailyKeywordsFile() {
  try {
    const raw = await fs.readFile(path.join(process.cwd(), "keywords-daily.json"), "utf8");
    return JSON.parse(raw);
  } catch {
    return null; // no daily file yet, or it's malformed — not a reason to fail the day's upload
  }
}

// Return the next exact UTC publish slot. Never null: the publish time is fixed at 16:00 UTC every
// day (owner rule 2026-11-10, restated 2026-11-14 - "that's the one, it never changes"), so a render
// that finishes after today's slot stages for the NEXT 16:00 UTC instead of going public on
// completion (main, 2026-12-11: the publish time is fixed and the render time bends around it, never
// the other way round). Publishing immediately is never a fallback.
//
// claimedSlots: publish times already taken by another video on this channel (manifest / state
// published_at). If the chosen slot is already claimed, the video moves to the following fixed slot
// rather than doubling up at the same moment. A miss is still logged loudly, with the event name and
// run start, because a late run is a scheduling fault worth seeing - it just no longer decides the
// publish time.
export function computeScheduledPublishAt(nowMs = Date.now(), claimedSlots = []) {
  const hour = Number(process.env.PUBLISH_HOUR_UTC);
  const minute = Number(process.env.PUBLISH_MINUTE_UTC);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23 ||
      !Number.isInteger(minute) || minute < 0 || minute > 59) {
    throw new Error("Missing or invalid fixed publish target; refusing an unscheduled public upload");
  }
  const now = new Date(nowMs);
  let target = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hour, minute, 0));
  // Exactly at the slot is on time: that video publishes now. Only a target strictly in the past is
  // a miss.
  if (target.getTime() < now.getTime()) {
    const lateMin = Math.round((now.getTime() - target.getTime()) / 60000);
    const missed = target;
    target = new Date(target.getTime() + 24 * 60 * 60 * 1000);
    const msg = `PUBLISH SLOT MISSED: today's target ${missed.toISOString()} passed ${lateMin} min before upload finished (now ${now.toISOString()}, event ${process.env.GITHUB_EVENT_NAME || "unknown"}, workflow run started ${process.env.GITHUB_RUN_STARTED_AT || "unknown"}). Staging for the next fixed slot ${target.toISOString()} instead of publishing now (rule 2026-12-11).`;
    console.warn(msg);
    console.log(`::warning title=Publish slot missed::${msg.slice(0, 400)}`);
  }
  const claimed = new Set(
    (Array.isArray(claimedSlots) ? claimedSlots : [])
      .map((s) => Date.parse(s))
      .filter((t) => Number.isFinite(t))
      .map((t) => new Date(t).toISOString())
  );
  while (claimed.has(target.toISOString())) {
    const next = new Date(target.getTime() + 24 * 60 * 60 * 1000);
    console.warn(`PUBLISH SLOT ALREADY CLAIMED: ${target.toISOString()} already holds another video on this channel; staging for ${next.toISOString()} instead of doubling up.`);
    target = next;
  }
  return target.toISOString();
}



function loadFixedWeeklyKeywords(weeklyData) {
  return (weeklyData?.fixed || []).map((t) => String(t || "").trim()).filter(Boolean);
}

function loadWeeklyTop2Keywords(weeklyData) {
  return (weeklyData?.weeklyTop2 || []).map((t) => String(t || "").trim()).filter(Boolean);
}

// Every keyword term the run is working from, flattened for the claims lint (main, 2027-01-01).
// A number that appears here is a sourced number: the run was told to target that term, so a dated
// trending keyword like "Cpf Contribution Updates 2027" must not be rejected by the lint for carrying
// its own year. Reads the same two files the tags are built from, and never fails a run: a missing or
// malformed file just means no extra sourced numbers.
async function loadKeywordTermsForClaimsLint() {
  const [weekly, daily] = await Promise.all([loadWeeklyKeywordsFile(), loadDailyKeywordsFile()]);
  const terms = [];
  for (const data of [weekly, daily]) {
    if (!data) continue;
    terms.push(
      ...(data.fixed || []),
      ...(data.weeklyTop2 || []),
      ...(data.dailyRest || []),
      ...(data.googleTrendsApprox || []),
      ...Object.values(data.youtubeTopTermsByCountry || {}).flat()
    );
  }
  return terms.map((t) => String(t || "").trim()).filter(Boolean);
}
function loadDailyTrendingTags(dailyData, usedChars) {
  if (!dailyData) return [];
  const candidates = dailyData.dailyRest || [];
  const tags = [];
  let chars = usedChars;
  for (const term of candidates) {
    const t = String(term || "").trim();
    if (!t || t.length > MAX_TAG_LENGTH) continue;
    const addLen = t.length + 1;
    if (chars + addLen > TAGS_CHAR_BUDGET) break;
    tags.push(t);
    chars += addLen;
  }
  return tags;
}

async function main() {
  // Private reviewed-source render returns before model, stock, account or upload work.
  if (process.env.REVIEWED_SOURCE_MANIFEST) {
    const { renderReviewedPrivate } = await import('./reviewed-source-render.js');
    const result = await renderReviewedPrivate({manifestPath:process.env.REVIEWED_SOURCE_MANIFEST,outDir:process.env.REVIEWED_SOURCE_OUT || 'build/reviewed-private'});
    console.log(JSON.stringify(result,null,2));
    return;
  }

  await fs.mkdir(BUILD_DIR, { recursive: true });

  // Preflight: confirm the local Kokoro TTS package actually resolves before burning through a
  // whole script's worth of scenes finding out the hard way. `npm install` should always put this
  // in node_modules since it's a normal (non-optional) dependency in package.json — if this warns,
  // the run WILL still complete (Fish Audio picks up every scene instead), just check that
  // `kokoro-js` is really listed in package.json and that "Install dependencies" in the Actions
  // log shows it actually being fetched (dozens of packages, several seconds+) rather than a
  // suspiciously instant no-op.
  try {
    await import("kokoro-js");
    console.log("Preflight: kokoro-js resolved OK.");
  } catch (e) {
    console.warn(
      `Preflight WARNING: kokoro-js failed to import (${e.message}). Every scene will fall back ` +
        `to Fish Audio (or captions-only if that's also unavailable) for this entire run.`
    );
  }

  // Per-channel subject split (owner-approved 2026-11-03): each channel stays inside its own
  // niche from CHANNEL_BOOKS in catalog.js instead of rotating the full 7-book catalog a day
  // apart. Single-book channels (2, 4) revisit the same book daily - daily variety there comes
  // from story mode / format / grounding rotation, not from switching books.
  const book = pickTodaysBookForChannel(new Date(), CHANNEL_ID);
  console.log(`Today's book (Channel ${CHANNEL_ID}): ${book.displayTitle}`);

  // One narrator voice for the ENTIRE video (main + Short), computed once here and passed into
  // every synthesizeVoice() call below — never mixed voices within one video. Same per-channel
  // offset as book/format/captionStyle above — this used to be missing here, which meant every
  // channel got the identical voice on the same day regardless of channelOffset; now channel 2
  // and 3 each land on a different voice than channel 1 today, and tomorrow's video gets the
  // next voice in each channel's own rotation (see VOICE_POOL in voice.js).
  // Make sure the day's voice exists before any narration: on a non-English rotation day this
  // installs piper-tts and fetches that language's model; on English it is a no-op.
  const rotationRun = resolveRotationRun(new Date(), Number(CHANNEL_ID) - 1);
  if (!rotationRun.voice) throw new Error(`No narration voice for ${rotationRun.language}; no upload.`);
  console.log(`Rotation run: ${rotationRun.utcDate} UTC, day language ${rotationRun.language}, narrator ${rotationRun.voice}, private hold ${rotationRequiresPrivate(rotationRun)}`);
  await ensurePiperVoiceForDay({ language: rotationRun.language });
  const narratorVoice = rotationRun.voice;
  const runtimeBudget = masterWordBudget(narratorVoice);
  console.log(`Today's narrator voice: ${narratorVoice}`);

  // Scene yield history (main, 2026-12-22). The generator writes about 24 words a scene when asked
  // for 40-55, so the scene count is derived from the LOWEST per-run mean actually observed rather
  // than a nominal 50. Undershoot fails the run; overshoot is trimmed by the speech ceiling, so the
  // plan aims high on purpose. Every run appends what the generator produced, so the divisor drifts
  // with the model instead of being hardcoded blind.
  const yieldHistoryFile = "scene-yield-history.json";
  const yieldHistory = await readYieldHistory(yieldHistoryFile);
  const sceneYieldWords = pessimisticYield(yieldHistory);
  console.log(
    `Scene yield: divisor ${sceneYieldWords} words/scene, pessimistic of ${yieldHistory.length} recorded run(s)` +
      `${yieldHistory.length ? ` (means ${yieldHistory.map((r) => Number(r.mean).toFixed(1)).join(", ")})` : " (none yet, using the seed)"}` +
      ` - scene count is derived from the budget with this divisor, not a nominal 50`
  );

  // Same per-channel-offset rotation pattern as pickTodaysBook — see FORMAT_POOL in cf-ai.js.
  // Directly targets "every video is shaped the same way" (the core inauthentic-content risk):
  // content already varies daily via the book; this makes the script's structural shape vary too.
  const format = pickTodaysFormat(new Date(), Number(CHANNEL_ID) - 1);
  console.log(`Today's script format: ${format.label}`);

  // Own independent rotation (4 styles) — see CAPTION_STYLE_POOL in render.js. Captions are
  // the most visually dominant, most-of-the-runtime element in every video, so this is the
  // highest-leverage remaining "every video looks identical" gap after the script-format fix.
  const captionStyle = pickTodaysCaptionStyle(new Date(), Number(CHANNEL_ID) - 1);
  console.log(`Today's caption style: ${captionStyle.label}`);

  // Today's storytelling mode (case study / comparison / viewer question / process / deep-dive)
  // — owner requirement 2026-11-03: videos from the same channel must feel different every day,
  // not templated. Own rotation (see pickTodaysStoryMode in cf-ai.js), passed into the script
  // prompt below.
  let storyMode = pickTodaysStoryMode(new Date(), Number(CHANNEL_ID) - 1);
  // Grounded variety check (owner review 2026-11-03): the day-index formula guarantees different
  // modes on consecutive DAYS, but a skipped day or a re-run can collide with the channel's last
  // upload. Check the manifest's most recent entry and shift one step if it matches.
  try {
    const prev = (await loadManifest()).videos?.[0];
    if (prev?.story_mode && prev.story_mode === storyMode.id) {
      const shifted = shiftStoryMode(storyMode, 1);
      console.log(`Story mode "${storyMode.id}" matches the previous upload - shifting to "${shifted.id}" so consecutive uploads never repeat a mode.`);
      storyMode = shifted;
    }
  } catch (e) {
    console.warn("Story-mode variety check skipped (manifest unreadable):", e.message);
  }
  // Genuine viewer question (owner review 2026-11-03): the question-led mode may only claim a
  // viewer asked when a REAL comment exists. comment-watch/channel-<id>.json is maintained by
  // the read-only comment watcher; take the newest question-like pending comment, if any.
  try {
    const watch = JSON.parse(await fs.readFile(`comment-watch/channel-${CHANNEL_ID}.json`, "utf8"));
    const q = (watch.pending || []).filter((c) => String(c.text || "").includes("?")).pop();
    if (q) {
      storyMode = { ...storyMode, viewerQuestion: String(q.text).slice(0, 300) };
      console.log(`Genuine viewer question available from ${q.author || "a commenter"} - the script may honestly say a viewer asked.`);
    }
  } catch {}
  console.log(`Today's story mode: ${storyMode.label}`);

  // 1) Script (teaser-only, scene count set by the model within the schema's range)
  // channelOffset passed here (previously omitted) so the disclaimer rotation and the
  // grounding-fact rotation (both keyed by day-of-year + channelOffset — see cf-ai.js)
  // actually differ across the 3 channels on the same calendar day, same as book/format/voice.
  // Today's trending Google search term (or null) — worked into the narration, the title, and the
  // description, and it drives the news-headline scene below. Picked BEFORE the script is written
  // so the narration can use it. Any failure just means "no trend today": the video is built
  // exactly the way it always was.
  let trend = null;
  try {
    trend = await pickTodaysTrend({ book, channelId: CHANNEL_ID });
  } catch (e) {
    console.warn("Trend selection failed, continuing without a trend tie-in:", e.message);
  }
  // Pre-flight before a single word is generated (main, 2026-12-22): the scene count and the
  // per-scene floor have to fit inside the speech ceiling for the voice in use. On 22 Dec they did
  // not - 36 scenes at 45 words is 1,620 words, 633s at the measured rate, over the 620s ceiling -
  // and the run produced a script that split the difference instead of stopping. A configuration
  // error should stop the run with the numbers, not produce a video.
  const scenePlan = assertScenePlanFits({
    scenes: deriveSceneCount(runtimeBudget.targetWords, sceneYieldWords),
    yieldWords: sceneYieldWords,
    wordsPerSecond: runtimeBudget.wordsPerSecond,
    ceilingSeconds: TEASER_CEILING_SECONDS,
  });
  scenePlan.perScene = Math.max(1, Math.round(scenePlan.plannedWords / deriveSceneCount(runtimeBudget.targetWords, sceneYieldWords)));
  console.log(
    `Scene plan: ${deriveSceneCount(runtimeBudget.targetWords, sceneYieldWords)} scenes at the ${scenePlan.yieldWords}-word yield is ${scenePlan.plannedWords} words, ` +
      `about ${scenePlan.plannedSeconds.toFixed(0)}s of speech at ${runtimeBudget.wordsPerSecond} words/s (ceiling ${TEASER_CEILING_SECONDS}s); ` +
      `if every scene hit the ${MIN_SCENE_WORDS}-word floor instead it would be ${scenePlan.floorWords} words, ${scenePlan.floorSeconds.toFixed(0)}s`
  );
  const rawScenes = await generateScript(book, format, Number(CHANNEL_ID) - 1, trend, storyMode, [], runtimeBudget, sceneYieldWords);
  // Deterministic text-level fix for the "skip this don't" run-on-pause issue — see
  // sanitizeNarrationPauses in cf-ai.js. Applied here (not inside generateScript) so it also
  // catches anything a future prompt change might introduce, without relying on the model.
  let scenes = sanitizeScenePauses(rawScenes);
  console.log(`Generated ${scenes.length} scenes`);
  // H1 observability: record the ACTUAL word counts the model wrote, which is also the yield the
  // next run's scene count is derived from.
  let generatorWordStats = null;
  {
    const ws = sceneWordStats(scenes);
    generatorWordStats = ws;
    console.log(
      `Script word stats (main script): scenes=${ws.scenes} totalWords=${ws.totalWords} mean=${ws.mean.toFixed(1)} median=${ws.median} min=${ws.min} max=${ws.max} words/scene (generator yield; the count was derived from a ${sceneYieldWords}-word divisor)`
    );
  }

  // Small-call comparison (2026-12-11, main): with SMALLCALL_COMPARE=1, write the same script a
  // second time through the one-scene-per-call plain-text path on the cheap 8B, on this run's own
  // book and format, and log both side by side. Diagnostic only - the published script stays the
  // one generated above, and every failure here is swallowed so it can never cost the day's upload.
  // Cost: about 40 small calls, roughly 150 neurons on the 8B.
  if (process.env.SMALLCALL_COMPARE === "1") {
    try {
      const { compareScriptsForRun, TEASER_MIN_SCENES } = await import("./teaser-smallcall.js");
      const comparison = await compareScriptsForRun({
        book,
        format,
        productionScenes: scenes,
        stats: sceneWordStats,
        sceneCount: Math.max(TEASER_MIN_SCENES, Math.min(46, scenes.length || TEASER_MIN_SCENES)),
        callModel: async (prompt) => {
          const r = await runWorkersAi("@cf/meta/llama-3.1-8b-instruct-fast", { messages: [{ role: "user", content: prompt }], max_tokens: 400 });
          return r?.response ?? "";
        },
      });
      const p = comparison.production.stats, c = comparison.candidate.stats;
      console.log(
        `SMALLCALL_COMPARE stats: production scenes=${p.scenes} words=${p.totalWords} mean=${p.mean.toFixed(1)} min=${p.min} | ` +
        `candidate scenes=${c.scenes} words=${c.totalWords} mean=${c.mean.toFixed(1)} min=${c.min} | calls=${comparison.deltas.calls} delta_words=${comparison.deltas.words} ` +
        `under_45=${comparison.candidate.calls.filter((x) => x.words < 45).length}`
      );
      console.log(`SMALLCALL_COMPARE candidate_script ${JSON.stringify(comparison.candidate.scenes.map((x) => x.line))}`);
      console.log(`SMALLCALL_COMPARE production_script ${JSON.stringify(comparison.production.scenes.map((x) => x.line))}`);
    } catch (e) {
      console.warn("Small-call comparison failed (non-fatal, upload continues):", e.message);
    }
  }

  // Claims lint: heuristic check that every study-flavoured claim or specific number in the
  // script traces to today's verified grounding items (see lintUnsupportedClaims in cf-ai.js).
  // Policy (2026-11-03): at most ONE revision pass, only when flags fire (an extra 70B call is
  // justified only then); if flags persist after it, the run FAILS rather than publishing
  // unsupported claims (owner review). The lint NEVER silently edits or strips a scene itself.
  // Quota note: this adds at most one extra Workers AI call per run, only on flagged runs -
  // actual quota headroom on the shared Cloud Palat account is unknown, so no fit is claimed.
  const todaysGrounding = getTodaysGroundingItems(book.slug, 3, new Date(), Number(CHANNEL_ID) - 1);
  const keywordTerms = await loadKeywordTermsForClaimsLint();
  let claimFlags = lintUnsupportedClaims(scenes, todaysGrounding, { keywords: keywordTerms });
  if (claimFlags.length > 0) {
    console.warn(`Claims lint: ${claimFlags.length} unsupported-looking claim(s):`, JSON.stringify(claimFlags.slice(0, 5)));
    try {
      // Flags-aware revision (2026-11-10): pass the exact rejected sentences into the
      // revision prompt so the model knows what failed. Same single revision pass, same
      // quota, lint re-checks the result unchanged.
      const revised = sanitizeScenePauses(await generateScript(book, format, Number(CHANNEL_ID) - 1, trend, storyMode, claimFlags.map((f) => f.fullSentence || f.sentence), runtimeBudget, sceneYieldWords));
      const revisedFlags = lintUnsupportedClaims(revised, todaysGrounding, { keywords: keywordTerms });
      if (revisedFlags.length < claimFlags.length) {
        console.warn(`Claims lint: revision improved (${claimFlags.length} -> ${revisedFlags.length}) — using the revised script.`);
        scenes = revised;
        claimFlags = revisedFlags;
      } else {
        console.warn(`Claims lint: revision no better (${claimFlags.length} -> ${revisedFlags.length}) — keeping the first script.`);
      }
    } catch (e) {
      console.warn("Claims lint revision pass failed, keeping the original script:", e.message);
    }
    if (claimFlags.length > 0) {
      // Owner review 2026-11-03: unsupported-looking claims must NEVER auto-publish. One
      // revision pass happened above; flags that remain fail the run loudly so a human reviews
      // the flagged sentences instead of the video quietly shipping with them.
      throw new Error(`Claims lint: ${claimFlags.length} unsupported-looking claim(s) remain after the revision pass - failing the run instead of publishing them. Flags: ${JSON.stringify(claimFlags.slice(0, 5))}`);
    }
  }

  // Script quality repair (2026-12-20, main's instruction after run 50610071403): the prompt's own
  // 45-word scene minimum and its no-repeat rule are now ENFORCED instead of logged and shipped.
  // Only the offending scenes are rewritten, in ONE bounded call, and the closing call-to-action
  // scene is never touched. Non-fatal by design: a failed or refused repair leaves the script
  // exactly as it was, and the claims lint below re-judges whatever actually ships.
  let scriptRepairFailure = null;
  try {
    // The repair aims at the run's divisor, not at MIN_SCENE_WORDS (main, 2026-12-22). Asking for 24
    // words a scene and then measuring the result against 45 is the same contradiction as the
    // prompt's false arithmetic: it flags nearly every scene, rewrites up to the cap, inflates the
    // words, and hands the ceiling a bloated script to cut down. One number governs the run.
    // The repair is a repeat and degenerate-line fixer, not a length lever (main, 2026-12-22). Run
    // 51076262453 spent four batches on 30 length offenders and every rewrite came back no better
    // than what it replaced, so the length rule now fires only on a genuinely degenerate fragment and
    // the batches are not spent chasing the model's word count.
    console.log(
      `Script quality repair scope: repeats, repeated openings, and scenes under ${REPAIR_DEGENERATE_WORDS} words; ` +
        `no length lifting (the plan asks ${scenePlan.perScene} words a scene and the repair cannot deliver it)`
    );
    const repair = await repairScriptQuality(scenes, {
      minWords: REPAIR_DEGENERATE_WORDS,
      maxWords: REPAIR_TARGET_MAX_WORDS,
      maxScenes: SCRIPT_REPAIR_MAX_SCENES,
      topic: book.angle,
    });
    if (repair.failed) {
      // A repair that could not run is a run-reported failure (main, 2026-12-22): the script ships
      // un-repaired and the manifest entry carries the reason.
      scriptRepairFailure = repair.failed;
      console.error(`SCRIPT REPAIR FAILED (teaser script unchanged): ${repair.failed}`);
    } else if (repair.accepted) {
      const repairFlags = lintUnsupportedClaims(repair.scenes, todaysGrounding, { keywords: keywordTerms });
      if (repairFlags.length) {
        console.warn(
          `Script quality repair: rewrote ${repair.accepted} scene(s) but the rewrite introduced ${repairFlags.length} unsupported-looking claim(s) - keeping the original script. Flags: ${JSON.stringify(repairFlags.slice(0, 3))}`
        );
      } else {
        scenes = repair.scenes;
        console.log(
          `Script quality repair: rewrote ${repair.accepted}/${repair.offenders.length} offending scene(s)` +
            (repair.skipped ? ` (${repair.skipped} more over the ${SCRIPT_REPAIR_MAX_SCENES}-scene cap)` : "") +
            `; words ${repair.before.totalWords} -> ${repair.after.totalWords}, mean ${repair.before.mean.toFixed(1)} -> ${repair.after.mean.toFixed(1)}, min ${repair.before.min} -> ${repair.after.min}` +
            `; repeats ${repair.repeatsBefore} -> ${repair.repeatsAfter}`
        );
        console.log(
          `Script quality repair targets: ${repair.offenders
            .slice(0, 4)
            .map((o) => `scene ${o.index + 1} (${o.reasons[0]})`)
            .join("; ")}${repair.offenders.length > 4 ? ` and ${repair.offenders.length - 4} more` : ""}`
        );
      }
    } else if (repair.offenders.length) {
      console.warn(
        `Script quality repair: ${repair.offenders.length} offending scene(s) found, none of the rewrites improved on them (${repair.rejected} refused) - shipping the original script.`
      );
    }
  } catch (e) {
    // A repair that throws used to be swallowed here, and run 51067898871 then reported numbers for
    // a script that had never been repaired (main, 2026-12-22). A run whose repair failed cannot be
    // read, so it stops and says why at the top of its own log.
    console.error(`SCRIPT REPAIR ERRORED - refusing to continue with an un-repaired script: ${e.message}`);
    throw new Error(`Script quality repair errored: ${e.message}`);
  }
  // Two yields are recorded, not one (main, 2026-12-22): what the GENERATOR produced before any
  // repair, and what the script became after it. The first is the only evidence of whether the
  // model can be made to follow an instruction at all; the second is what the run was actually
  // built from. Keeping only one would hide the question the other answers.
  const postRepairWordStats = sceneWordStats(scenes);
  console.log(
    `Scene yield before/after repair: generator mean ${generatorWordStats ? generatorWordStats.mean.toFixed(1) : "n/a"} min ${generatorWordStats ? generatorWordStats.min : "n/a"}, ` +
      `post-repair mean ${postRepairWordStats.mean.toFixed(1)} words over ${postRepairWordStats.scenes} scenes`
  );

  // News-headline beat: the top fresh headline for today's trending term, drawn as a card that
  // slides in over a blurred clip (see buildNewsScene in render.js), inserted right after scene 2 —
  // i.e. after the hook that first mentions the trend. Skipped (video is unchanged) if there is no
  // trend, no safe headline, or the card fails to render.
  let newsInfo = null;
  // Scenes of the trending-news segment, tracked so the closing CTA stays last (see top-up below).
  if (trend) {
    try {
      // Owner request (Sep 23): 3+ real headline screenshots and 2+ minutes of narration on WHY
      // the term is trending, instead of a single "this is trending today" line. Each headline
      // gets its own news card; the narrator walks through them. Background footage stays Pexels
      // stock (free license) picked from each scene's own visual, never news footage.
      const headlines = await fetchTopHeadlines(trend, 4);
      if (headlines.length) {
        newsInfo = headlines[0];
        const cardPaths = [];
        for (let h = 0; h < headlines.length; h++) {
          const cardPath = path.join(BUILD_DIR, `news_card_${h}.png`);
          try {
            await renderNewsCard({ headline: headlines[h].headline, source: headlines[h].source, dateText: headlines[h].dateText, outPath: cardPath });
            cardPaths.push(cardPath);
          } catch (e) {
            console.warn(`News card ${h + 1} failed to render, skipping it:`, e.message);
          }
        }
        if (headlines.length < 3) {
          console.warn(`Only ${headlines.length} safe headline(s) found for "${trend.term}" — the news segment will have fewer than 3 screenshots today.`);
        }
        let newsScenes = [];
        try {
          newsScenes = sanitizeScenePauses(await generateTrendExplainer(book, trend, headlines, 14, LOW_AI_CHANNEL));
        } catch (e) {
          console.warn("Trend explainer generation failed, using the single news line instead:", e.message);
        }
        if (!newsScenes.length) {
          newsScenes = [{ line: buildNewsSceneLine(trend.term, CHANNEL_ID), visual: "person scrolling news on phone" }];
        }
        // Spread the cards across the segment: card k lands on the first scene of its share.
        cardPaths.forEach((cardPath, k) => {
          const at = Math.min(newsScenes.length - 1, Math.floor((k * newsScenes.length) / cardPaths.length));
          if (!newsScenes[at].newsCardPath) newsScenes[at] = { ...newsScenes[at], newsCardPath: cardPath };
        });
        const insertAt = Math.min(2, Math.max(0, scenes.length - 1));
        newsScenes = newsScenes.map((sc) => ({ ...sc, isNewsSegment: true }));
        // Spoken intro for the headline-screenshot segment (owner request 2026-11-10,
        // WhatsApp): the narrator must clearly SAY the trending-screenshots section is
        // starting, so the first screenshot never appears on screen unexplained. Fixed
        // grounded wording from today's real trend term - the owner's sample phrasing
        // ("before we get into it, let's see what's trending today around the world"),
        // treated as guidance, not exact dictation. Added AFTER the card spread above so
        // headline cards stay on explainer scenes; no card on the intro itself.
        newsScenes.unshift({
          line: `Before we get into it, let's see what's trending today around the world, starting with ${trend.term}.`,
          visual: "person scrolling news headlines on a phone",
          isNewsSegment: true,
        });
        scenes.splice(insertAt, 0, ...newsScenes);
        console.log(`Inserted news segment: ${newsScenes.length} scenes, ${cardPaths.length} headline screenshot(s), starting at position ${insertAt + 1}.`);
      }
    } catch (e) {
      console.warn("News segment failed, continuing without it:", e.message);
      newsInfo = null;
    }
  }

  // Evidence beat: one verified grounding item rendered as an on-screen card in its own scene
  // (the fact is narrated from the library entry itself, not paraphrased by the model, so what
  // is said always matches what is shown and cited). Uses the 4th grounding pick — an item the
  // script prompt did NOT see — so this beat adds substance rather than repeating a scene.
  // Inserted around the 60% mark, past the mid-video peak. Skipped entirely (video unchanged)
  // when the book has fewer than 4 library items or the card fails to render.
  let evidenceInfo = null;
  try {
    const evidenceItem = getTodaysEvidenceItem(book.slug, new Date(), Number(CHANNEL_ID) - 1);
    if (evidenceItem) {
      const cardPath = path.join(BUILD_DIR, "evidence_card.png");
      // Book-derived items are claims about the owner's own books, verified against the
      // English master PDFs, not external facts - label them truthfully instead of "VERIFIED FACT".
      const label =
        evidenceItem.type === "counter" ? "THE OTHER SIDE"
        : evidenceItem.type === "estimate" ? "ESTIMATE"
        : evidenceItem.type === "book" ? "FROM THE BOOK"
        : "VERIFIED FACT";
      // The credit line carries its own date ("K33 Research ..., September 2022"); the separate
      // right-aligned date row is left empty - it visually collided with the credit otherwise.
      await renderEvidenceCard({ label, text: evidenceItem.fact, source: evidenceItem.source, dateText: "", outPath: cardPath });
      const leadIns = [
        "Here is something you can check for yourself.",
        "This one is worth pausing on.",
        "Look at this one closely.",
      ];
      const dayOfYearForLeadIn = Math.floor((new Date() - new Date(new Date().getFullYear(), 0, 0)) / 86400000);
      const leadIn = leadIns[dayOfYearForLeadIn % leadIns.length];
      const factText = evidenceItem.fact.charAt(0).toUpperCase() + evidenceItem.fact.slice(1);
      const line = `${leadIn} ${factText}${/[.!?]$/.test(factText) ? "" : "."}`;
      const insertAt = Math.min(scenes.length - 1, Math.max(2, Math.floor(scenes.length * 0.6)));
      scenes.splice(insertAt, 0, { line, visual: "person writing notes at desk close up", evidenceCardPath: cardPath });
      evidenceInfo = { type: evidenceItem.type, source: evidenceItem.source, label, url: evidenceItem.url || null, alsoUrl: evidenceItem.alsoUrl || null };
      console.log(`Inserted evidence card scene at position ${insertAt + 1} (${label}: ${String(evidenceItem.source).slice(0, 60)}).`);
    }
  } catch (e) {
    console.warn("Evidence card scene failed, continuing without it:", e.message);
    evidenceInfo = null;
  }

  // Pexels video IDs used across recent runs (any channel-scoped history file), so a repeat
  // keyword doesn't deterministically re-download the exact same clip every time this book comes
  // back around in the rotation — see scene-history.js. `newlyUsedIds` also gets checked so
  // scenes WITHIN this same video don't double up on a clip either.
  const recentlyUsedIds = await loadUsedClipIds();
  const avoidIds = new Set(recentlyUsedIds);
  const newlyUsedIds = [];

  // 2) Per-scene: stock clip + Kokoro narration + burned caption -> scene_N.mp4.
  // Scene duration comes from the ACTUAL narration length (probed after synthesis), not an
  // estimate — captions and the video cut are timed to the real voice track.
  // If TTS fails for a scene (rate limit, transient API error) after retries, that one scene
  // falls back to captions-only over the stock clip's ambient sound rather than failing the
  // entire day's video. `index` drives both the filename and the stock-keyword cycling, and
  // must stay globally unique across the main script AND any top-up scenes added below —
  // callers pass built.length so it keeps counting up rather than restarting at 0.
  async function buildOneScene(scene, index) {
    const clipPath = path.join(BUILD_DIR, `clip_${index}.mp4`);
    const voicePath = path.join(BUILD_DIR, `voice_${index}.mp3`);
    const outPath = path.join(BUILD_DIR, `scene_${index}.mp4`);

    // Prefer the LLM's per-scene `visual` description (matches what's actually being said) over
    // the book's generic, fixed stockKeywords list — falls back to the old cycling behavior only
    // if a scene is somehow missing one (e.g. an older cached script shape).
    const keyword = scene.visual?.trim() || book.stockKeywords[index % book.stockKeywords.length];
    const { id: clipId } = await fetchStockClip(keyword, clipPath, { index, avoidIds, subjectKeywords: [...(book.stockKeywords || []), book.angle], fallbackKeywords: [book.stockKeywords[index % book.stockKeywords.length], book.stockKeywords[(index + 1) % book.stockKeywords.length]], neutralText: keyword, neutralLabel: book.title });
    avoidIds.add(clipId);
    newlyUsedIds.push(clipId);

    let usableVoicePath = null;
    let duration = MIN_SCENE_SECONDS;
    try {
      await synthesizeVoice(scene.line, voicePath, narratorVoice);
      const voiceDuration = await probeDuration(voicePath);
      duration = Math.min(MAX_SCENE_SECONDS, Math.max(MIN_SCENE_SECONDS, voiceDuration + PADDING_SECONDS));
      usableVoicePath = voicePath;
    } catch (e) {
      console.warn(`Voice synthesis failed for scene ${index}, falling back to captions-only:`, e.message);
      // Rough fallback so the scene still gets a reasonable amount of screen time to be read.
      const words = scene.line.trim().split(/\s+/).filter(Boolean).length;
      duration = Math.min(MAX_SCENE_SECONDS, Math.max(MIN_SCENE_SECONDS, words / 2.3 + PADDING_SECONDS));
    }
    // Refuse degenerate narration before it reaches a rendered scene (main, 2026-12-22). Deliberately
    // OUTSIDE the try above: the catch there is the captions-only fallback for a synthesis failure,
    // and a guard failure must fail the run rather than quietly become a silent scene.
    if (usableVoicePath) {
      await assertSaneAudioFile(usableVoicePath, { label: "scene narration", voice: narratorVoice, scene: index });
    }

    const sceneCaptionStyle = captionStyleForScene(captionStyle, index);
    let built_scene;
    if (scene.newsCardPath || scene.evidenceCardPath) {
      // Animated card (news headline OR evidence fact) over a blurred clip. If ffmpeg rejects it
      // for any reason, fall back to a normal captioned scene with the same narration, so the
      // day's video never fails over this.
      const cardForScene = scene.newsCardPath || scene.evidenceCardPath;
      try {
        built_scene = await buildNewsScene({ clipPath, cardPath: cardForScene, duration, text: scene.line, outPath, voicePath: usableVoicePath, captionStyle: sceneCaptionStyle });
      } catch (e) {
        console.warn("News card scene failed to render, using a normal scene instead:", e.message);
        built_scene = await buildScene({ clipPath, duration, text: scene.line, outPath, voicePath: usableVoicePath, captionStyle: sceneCaptionStyle });
      }
    } else {
      built_scene = await buildScene({ clipPath, duration, text: scene.line, outPath, voicePath: usableVoicePath, captionStyle: sceneCaptionStyle });
    }
    return { ...scene, duration, outPath: built_scene.outPath, clipPath, voicePath: usableVoicePath };
  }

  // Pre-build repeat repair (2026-11-10): strip verbatim duplicate sentences BEFORE
  // synthesis instead of discovering them in the finished cut and losing the whole
  // day's upload (Nov 9: all 4 channels failed the final-cut repeat gate and nothing
  // uploaded). First occurrences always stay; only exact repeats are removed, and
  // scenes left empty are dropped. The hard gate on the final cut below is unchanged
  // and still fails the run if any repeat survives this repair.
  {
    const repair = repairRepeatedSentences(scenes);
    if (repair.removedSentences || repair.removedScenes) {
      console.warn(
        `Repeat repair: removed ${repair.removedSentences} verbatim duplicate sentence(s) and dropped ${repair.removedScenes} now-empty scene(s) before build (first occurrences kept; final-cut gate unchanged).`
      );
      scenes = repair.scenes;
    }
  }

  // H1 observability: word stats on the FINAL pre-build scene list (after news/evidence
  // insertions), so the logged numbers match what is actually voiced. Logging only.
  {
    const ws = sceneWordStats(scenes);
    logUsableWordBudget(ws.totalWords, runtimeBudget);
    console.log(
      `Script word stats (final pre-build): scenes=${ws.scenes} totalWords=${ws.totalWords} mean=${ws.mean.toFixed(1)} median=${ws.median} min=${ws.min} max=${ws.max} words/scene`
    );
    // Carry this run's observed yield forward (main, 2026-12-22): what the GENERATOR produced is the
    // yield, so the record keeps the pre-repair mean and minimum alongside the final numbers. The
    // next run's divisor is the lowest mean in this file. Written even when the run later refuses to
    // publish - a short run is exactly the evidence the divisor needs.
    if (generatorWordStats) {
      const nextHistory = recordYieldRun(yieldHistory, {
        runId: process.env.GITHUB_RUN_ID || null,
        recordedAt: new Date().toISOString(),
        scenes: generatorWordStats.scenes,
        words: generatorWordStats.totalWords,
        mean: generatorWordStats.mean,
        min: generatorWordStats.min,
        postRepairScenes: postRepairWordStats.scenes,
        postRepairWords: postRepairWordStats.totalWords,
        postRepairMean: postRepairWordStats.mean,
        finalScenes: ws.scenes,
        finalWords: ws.totalWords,
        finalMean: ws.mean,
      });
      await writeYieldHistory(yieldHistoryFile, nextHistory);
      console.log(
        `Scene yield recorded: generator mean ${generatorWordStats.mean.toFixed(1)} min ${generatorWordStats.min}, final mean ${ws.mean.toFixed(1)}; ` +
          `divisor for the next run ${pessimisticYield(nextHistory)} words/scene from ${nextHistory.length} run(s)`
      );
    }
  }

  // 2a-hook) Hook restatement check (main, 2026-12-21): run 50762100996 opened twice on the same
  // subject - "people are searching for openai..." then "people are searching openai let s find out
  // why...". If the second scene's first sentence restates the first scene's, cut the second scene's
  // first two sentences and keep it from its third. Both openings are quoted in the log so a wrong
  // cut is visible, not silent.
  const hook = applyHookCheck(scenes.map((s) => s.line));
  if (hook.changed) {
    console.warn(
      `HOOK RESTATEMENT: the first two scenes announced the same subject ("${hook.phrase}"). ` +
        `First opening: ${JSON.stringify(hook.firstOpening)}. Second opening: ${JSON.stringify(hook.secondOpening)}. ` +
        (hook.action === "trimmed-second-opening"
          ? `Removed the second scene's first ${hook.removedSentences} sentence(s); it now opens at its third.`
          : `The second scene had only ${hook.removedSentences} sentence(s), so it was dropped whole.`)
    );
    scenes = scenes.map((s, i) => (i < hook.lines.length ? { ...s, line: hook.lines[i] } : s)).slice(0, hook.lines.length);
  }

  // 2a-ceiling) Speech ceiling (main, 2026-12-21). The 480s gate is a floor and nothing bounded the
  // top: run 50762100996 published a 982s master against a 500s budget, twice the channel's longest
  // long-form. Warn at 660s of estimated speech, and past 780s drop trailing scenes WHOLE - no line is
  // rewritten, and the cut lands on a scene boundary, which is the only boundary this script has (a
  // teaser scene carries no section marker). The log names the word count it fired at and the first
  // scene it did not keep, so a cut is never silent.
  const ceiling = applySpeechCeiling({
    sceneWords: scenes.map((s) => wordCount(s.line)),
    wordsPerSecond: runtimeBudget.wordsPerSecond,
    // Only a measured rate may cut scenes (main, 2026-12-25). See applySpeechCeiling.
    rateMeasured: runtimeBudget.measured !== false,
  });
  if (ceiling.warned && !ceiling.cut) {
    console.warn(
      `SPEECH CEILING WARNING: estimated ${Math.round(ceiling.totalSeconds)}s of speech from ${ceiling.totalWords} words ` +
        `at ${runtimeBudget.wordsPerSecond} words/s - over the ${ceiling.warnSeconds}s warning line, under the ${ceiling.ceilingSeconds}s ceiling. Publishing as written.`
    );
  }
  if (ceiling.cut) {
    console.warn(
      `SPEECH CEILING FIRED: estimated ${Math.round(ceiling.beforeSeconds)}s of speech from ${ceiling.beforeWords} words ` +
        `at ${runtimeBudget.wordsPerSecond} words/s, over the ${ceiling.ceilingSeconds}s ceiling. Dropped the last ` +
        `${ceiling.droppedScenes} scene(s) whole; cut before scene ${ceiling.keepScenes + 1} of ${scenes.length}. ` +
        `Keeping ${ceiling.keepScenes} scene(s), ${ceiling.afterWords} words, ~${Math.round(ceiling.afterSeconds)}s. Nothing was rewritten.`
    );
    scenes = scenes.slice(0, ceiling.keepScenes);
  }

  const built = [];
  for (let i = 0; i < scenes.length; i++) {
    built.push(await buildOneScene(scenes[i], i));
  }
  let nextSceneIndex = built.length; // unique per-scene file index for any top-up scenes
  let totalSeconds = built.reduce((a, b) => a + b.duration, 0);
  console.log(`Runtime after main script: ~${Math.round(totalSeconds / 60)} min (${built.length} scenes)`);
  // H1 observability: measured narration rate from THIS run's real audio (voiced scenes
  // only; duration includes PADDING_SECONDS, subtracted back out). This is the measured
  // words/sec that pre-synthesis projection needs - logged, not yet used for decisions.
  let measuredNarrationRate = null; // words/sec, from THIS run's real audio - feeds R1 top-up word budgets below
  {
    let voicedWords = 0;
    let voicedSeconds = 0;
    for (const b of built) {
      if (!b.voicePath) continue;
      voicedWords += wordCount(b.line);
      voicedSeconds += Math.max(0, b.duration - PADDING_SECONDS);
    }
    if (voicedSeconds > 0) {
      measuredNarrationRate = voicedWords / voicedSeconds;
      console.log(
        `Narration rate (measured): ${voicedWords} words over ~${voicedSeconds.toFixed(1)}s of voice = ${measuredNarrationRate.toFixed(2)} words/sec across ${built.filter((b) => b.voicePath).length} voiced scenes`
      );
    }
  }

  // 2b) Duration top-up: if the measured runtime still lands under the 510s (8.5-minute) floor
  // (TARGET_MIN_SECONDS), generate and build extra scenes and append them, re-measuring after
  // each round, until the target is hit or MAX_TOPUP_ROUNDS is reached. Bounded so a persistent
  // shortfall (or a flaky Workers AI response) can't loop the run forever — if still short after
  // the cap, the run FAILS rather than publishing a short video (owner review 2026-11-03).
  let topupRound = 0;
  while (totalSeconds < TARGET_MIN_SECONDS && topupRound < MAX_TOPUP_ROUNDS) {
    topupRound++;
    // Right-size the round: measure the actual average seconds/scene of what we already built,
    // ask for enough scenes to cover the gap with a 25% safety margin (production logs show real
    // narration averages 6.3-7.0s/scene, not the 15-22s the prompt asks for). Same one AI call
    // per round - no extra quota. Sizing lives in cf-ai.js's topupScenesForRound so the offline
    // fixture test exercises the real production function.
    const { avgSceneSeconds, shortfall, request: scenesThisRound, wordBudget } = topupScenesForRound(
      built.map((b) => b.duration),
      totalSeconds,
      { targetSeconds: TARGET_MIN_SECONDS, roundFloor: TOPUP_SCENES_PER_ROUND, roundCap: TOPUP_MAX_SCENES_PER_ROUND, narrationRate: measuredNarrationRate }
    );
    console.log(
      `Runtime ~${Math.round(totalSeconds / 60)} min is under the target by ~${Math.round(shortfall)}s ` +
        `(avg ${avgSceneSeconds.toFixed(1)}s/scene), generating ${scenesThisRound} bonus scenes with word budget ${wordBudget} (round ${topupRound}/${MAX_TOPUP_ROUNDS})...`
    );
    let bonusScenes;
    // One generation+repair attempt for this round. Pass every line built so far (main
    // script + any earlier top-up rounds) so the round is steered away from — and
    // hard-checked against — ideas/openings already used; then drop bonus lines that
    // verbatim-repeat anything already in the cut (or each other) BEFORE paying
    // synthesis for them. A batch that repairs to empty stops the top-up, same as a
    // generation failure - the duration invariant below still judges the result.
    const tryBonusRound = async () => {
      const existingLines = built.map((s) => s.line);
      let round = sanitizeScenePauses(await generateBonusScenes(book, scenesThisRound, existingLines, { wordBudget }));
      const repair = repairRepeatedSentences(round, { priorLines: existingLines, protectLast: false });
      if (repair.removedSentences || repair.removedScenes) {
        console.warn(
          `Repeat repair (top-up round ${topupRound}): removed ${repair.removedSentences} verbatim duplicate sentence(s) and dropped ${repair.removedScenes} now-empty bonus scene(s).`
        );
        round = repair.scenes;
      }
      return round;
    };
    try {
      bonusScenes = await tryBonusRound();
    } catch (e) {
      if (e?.quotaExhausted) {
        // Non-fatal by design (main, 2026-12-14): a top-up must never be what loses the video.
        console.warn(
          `Top-up round ${topupRound} skipped, Workers AI pool exhausted - assembling at the runtime we already have:`,
          e.message
        );
        break;
      }
      // One bounded retry on hard generation failure (2026-11-10): the Nov 9 ch3 run lost
      // its only top-up round to a degenerate model response (unparseable whitespace),
      // leaving the cut 201s short with no second chance. One extra call, only on hard
      // failure; a second failure still stops the top-up and the gates decide.
      console.warn(`Bonus scene generation failed (round ${topupRound}), retrying once:`, e.message);
      try {
        bonusScenes = await tryBonusRound();
      } catch (e2) {
        if (e2?.quotaExhausted) {
          console.warn(
            `Top-up round ${topupRound} skipped on retry, Workers AI pool exhausted - assembling at the runtime we already have:`,
            e2.message
          );
          break;
        }
        // One hard-failed round must not forfeit the remaining round(s) (2026-11-12): the
        // Nov 12 ch3 run lost top-up round 1 of 2 to malformed model JSON and broke out,
        // so round 2 never ran and the cut failed the duration invariant at 334s. A failed
        // round produced no scenes and changed no state, so the next round retries the same
        // shortfall fresh. Still bounded: at most MAX_TOPUP_ROUNDS x (1 initial + 1 retry)
        // Workers AI calls, and the duration invariant below still fails the run loudly if
        // every round fails. Single-round channels (MAX_TOPUP_ROUNDS=1) keep the old stop.
        if (topupRound < MAX_TOPUP_ROUNDS) {
          console.warn(
            `Bonus scene generation failed on retry (round ${topupRound}/${MAX_TOPUP_ROUNDS}); continuing to the remaining round(s) - the duration invariant still judges the final cut:`,
            e2.message
          );
          continue;
        }
        console.warn("Bonus scene generation failed on retry, stopping top-up early:", e2.message);
        break;
      }
    }
    if (!bonusScenes.length) {
      console.warn(`Top-up round ${topupRound}: every bonus scene duplicated earlier narration - stopping top-up early.`);
      break;
    }
    // Truncation check (owner review 2026-11-03): if the model returned fewer scenes than
    // requested, say so with real numbers - silently accepting a short round is how the
    // undershoot hid before.
    if (bonusScenes.length < scenesThisRound) {
      console.warn(`Top-up round ${topupRound}: requested ${scenesThisRound} scenes, model returned ${bonusScenes.length} - continuing with what was returned.`);
    }
    const deliveredWords = bonusScenes.reduce((a, s) => a + wordCount(s.line), 0);
    console.log(`Top-up round ${topupRound}: word budget ${wordBudget}, model delivered ${deliveredWords} words across ${bonusScenes.length} scenes.`);
    // Insert top-up scenes BEFORE the closing call-to-action scene (always the last scene of
    // the main script), so the CTA stays at the very end of the video instead of landing in the
    // middle with more scenes after it. `nextIndex` keeps scene filenames unique.
    const ctaScene = built.pop();
    for (const scene of bonusScenes) {
      built.push(await buildOneScene(scene, nextSceneIndex++));
    }
    if (ctaScene) built.push(ctaScene);
    totalSeconds = built.reduce((a, b) => a + b.duration, 0);
  }

  // Check the FINAL cut, not only the initial script. Includes news and every topup round.
  // One bounded repair before the loud refusal (2026-12-08, approved by main after run
  // 48143765421 lost the day's ch3 upload to a single repeated sentence): strip the repeated
  // sentence(s) from the LATER scene and rebuild just the affected scenes (fresh voice and
  // render, same stock clip), then re-check. Only exact verbatim repeats are touched, first
  // occurrences always stay, the closing CTA scene is never silently emptied, and any repeat
  // that survives the repair still refuses the upload below - the gate itself is unchanged.
  let finalRepeats = repeatedSpokenSentences(built);
  if (finalRepeats.length) {
    console.warn(
      `Final-cut repeat gate: ${finalRepeats.length} verbatim repeat(s) found - attempting one bounded repair pass before refusing the upload. Pairs: ${JSON.stringify(finalRepeats.slice(0, 8).map(({sceneIndex, firstSceneIndex}) => ({sceneIndex, firstSceneIndex})))}`
    );
    // Descending order so dropping a scene never shifts the indexes still to process.
    const affected = [...new Set(finalRepeats.map((r) => r.sceneIndex))].sort((a, b) => b - a);
    let rebuilt = 0, dropped = 0;
    for (const sceneIndex of affected) {
      const scene = built[sceneIndex];
      if (!scene) continue;
      const isLast = sceneIndex === built.length - 1;
      const priorLines = built.slice(0, sceneIndex).map((s) => s.line);
      const repair = repairRepeatedSentences([scene], { priorLines, protectLast: isLast });
      const repaired = repair.scenes[0];
      if (!repaired) {
        // The scene was nothing but repeated narration: drop it. Never the closing CTA
        // scene - protectLast keeps its line, so an unrepaired CTA reaches the gate below.
        if (isLast) continue;
        console.warn(`Final-cut repeat repair: scene ${sceneIndex} was entirely repeated narration - dropping it.`);
        built.splice(sceneIndex, 1);
        dropped++;
        continue;
      }
      if (repaired.line === scene.line) continue; // nothing to repair
      console.warn(`Final-cut repeat repair: removed repeated sentence(s) from scene ${sceneIndex} - re-synthesizing its voice and re-rendering it (same stock clip).`);
      const voicePath = path.join(BUILD_DIR, `voice_repair_${sceneIndex}.mp3`);
      const outPath = path.join(BUILD_DIR, `scene_repair_${sceneIndex}.mp4`);
      let usableVoicePath = null;
      let duration = scene.duration;
      try {
        await synthesizeVoice(repaired.line, voicePath, narratorVoice);
        const voiceDuration = await probeDuration(voicePath);
        duration = Math.min(MAX_SCENE_SECONDS, Math.max(MIN_SCENE_SECONDS, voiceDuration + PADDING_SECONDS));
        usableVoicePath = voicePath;
      } catch (e) {
        console.warn(`Final-cut repeat repair: voice re-synthesis failed for scene ${sceneIndex}, keeping it captions-only:`, e.message);
        const words = repaired.line.trim().split(/\s+/).filter(Boolean).length;
        duration = Math.min(MAX_SCENE_SECONDS, Math.max(MIN_SCENE_SECONDS, words / 2.3 + PADDING_SECONDS));
      }
      const sceneCaptionStyle = captionStyleForScene(captionStyle, sceneIndex);
      let rebuiltScene;
      if (scene.newsCardPath || scene.evidenceCardPath) {
        const cardForScene = scene.newsCardPath || scene.evidenceCardPath;
        try {
          rebuiltScene = await buildNewsScene({ clipPath: scene.clipPath, cardPath: cardForScene, duration, text: repaired.line, outPath, voicePath: usableVoicePath, captionStyle: sceneCaptionStyle });
        } catch (e) {
          console.warn("Final-cut repeat repair: card scene failed to render, using a normal scene instead:", e.message);
          rebuiltScene = await buildScene({ clipPath: scene.clipPath, duration, text: repaired.line, outPath, voicePath: usableVoicePath, captionStyle: sceneCaptionStyle });
        }
      } else {
        rebuiltScene = await buildScene({ clipPath: scene.clipPath, duration, text: repaired.line, outPath, voicePath: usableVoicePath, captionStyle: sceneCaptionStyle });
      }
      built[sceneIndex] = { ...repaired, duration, outPath: rebuiltScene.outPath, clipPath: scene.clipPath, voicePath: usableVoicePath };
      rebuilt++;
    }
    if (rebuilt || dropped) {
      totalSeconds = built.reduce((a, b) => a + b.duration, 0);
      console.warn(`Final-cut repeat repair: rebuilt ${rebuilt} scene(s), dropped ${dropped} - re-checking the cut.`);
    }
    finalRepeats = repeatedSpokenSentences(built);
  }
  // One bounded regeneration of the CLOSING scene's line (never a loop, never any other scene):
  // if the only surviving repeat is the closing call-to-action scene, ask the small model for one
  // fresh closing line, rebuild that scene, and re-run the full gate on it. Any failure falls
  // through to the refusal below exactly as before.
  const lastIdx = built.length - 1;
  if (finalRepeats.length && finalRepeats.every((r) => r.sceneIndex === lastIdx) && lastIdx > 0) {
    const oldLine = built[lastIdx].line;
    console.warn(`Closing scene repeat: old closing line was ${JSON.stringify(oldLine)}; repeated sentence(s): ${JSON.stringify(finalRepeats.map((r) => r.sentence))}`);
    const regen = await regenerateClosingLine(book, built.slice(0, lastIdx).map((s) => s.line), oldLine);
    if (regen) {
      console.warn(`Closing line regenerated by ${regen.model}. OLD: ${JSON.stringify(oldLine)} NEW: ${JSON.stringify(regen.line)}`);
      const scene = built[lastIdx];
      const voicePath = path.join(BUILD_DIR, `voice_repair_${lastIdx}.mp3`);
      const outPath = path.join(BUILD_DIR, `scene_repair_${lastIdx}.mp4`);
      let usableVoicePath = null;
      let duration = scene.duration;
      try {
        await synthesizeVoice(regen.line, voicePath, narratorVoice);
        duration = Math.min(MAX_SCENE_SECONDS, Math.max(MIN_SCENE_SECONDS, (await probeDuration(voicePath)) + PADDING_SECONDS));
        usableVoicePath = voicePath;
      } catch (e) {
        console.warn("Closing line regeneration: voice synthesis failed, keeping the scene captions-only:", e.message);
        duration = Math.min(MAX_SCENE_SECONDS, Math.max(MIN_SCENE_SECONDS, regen.line.split(/\s+/).length / 2.3 + PADDING_SECONDS));
      }
      // The regenerated closing line must not introduce a repeat the pre-build repair never saw:
      // run 51076262453 was refused at the final gate because this step rewrote the last scene into
      // a sentence scene 44 already spoke (main, 2026-12-22). Judge the candidate first; if it is
      // worse than what is already there, keep the original closing line.
      const candidate = built.map((s, i) => (i === lastIdx ? { ...s, line: regen.line } : s));
      if (repeatedSpokenSentences(candidate).length > finalRepeats.length) {
        console.warn(
          `Closing line regeneration refused: the new line repeats a sentence already spoken ("${regen.line.slice(0, 90)}"). Keeping the original closing scene.`
        );
      } else {
        const rebuilt = await buildScene({ clipPath: scene.clipPath, duration, text: regen.line, outPath, voicePath: usableVoicePath, captionStyle: captionStyleForScene(captionStyle, lastIdx) });
        built[lastIdx] = { ...scene, line: regen.line, duration, outPath: rebuilt.outPath, voicePath: usableVoicePath };
        totalSeconds = built.reduce((a, b) => a + b.duration, 0);
        finalRepeats = repeatedSpokenSentences(built); // the full gate re-judges the edited scene
      }
    }
  }
  if (finalRepeats.length) {
    throw new Error(`Final narration repeats ${finalRepeats.length} verbatim sentence(s) across the cut; refusing upload. Scene pairs: ${JSON.stringify(finalRepeats.slice(0, 8).map(({sceneIndex, firstSceneIndex}) => ({sceneIndex, firstSceneIndex})))}. Repeated sentence text: ${JSON.stringify(finalRepeats.slice(0, 8).map((r) => r.sentence))}`);
  }

  console.log(
    `Total runtime ~${Math.round(totalSeconds / 60)} min (${built.length} scenes)` +
      (topupRound ? ` after ${topupRound} top-up round(s)` : "")
  );
  if (totalSeconds < TARGET_MIN_SECONDS) {
    console.warn(`DURATION SHORTFALL (scene estimate): ${Math.round(totalSeconds)}s against ${TARGET_MIN_SECONDS}s. The encoded master decides; no top-up or retry added.`);
  } else {
    console.log(`Duration target met: ${Math.round(totalSeconds)}s against the ${TARGET_MIN_SECONDS}s target.`);
  }

  // Persist today's clip choices so tomorrow's (and future) runs avoid re-downloading the same
  // Pexels clips for the same recurring keywords — see scene-history.js.
  await saveUsedClipIds([...recentlyUsedIds, ...newlyUsedIds]);

  // Track how many scenes had no narration at all — checked at the very end of the run (see
  // VOICE_FAILURE_THRESHOLD above), after everything has already been uploaded.
  const voicelessCount = built.filter((b) => !b.voicePath).length;
  const voicelessRatio = built.length ? voicelessCount / built.length : 0;
  if (voicelessCount > 0) {
    console.warn(`${voicelessCount}/${built.length} scenes (${Math.round(voicelessRatio * 100)}%) have no narration.`);
  }

  // Soft check on the "mention the title exactly once" prompt instruction — an LLM
  // following a numeric instruction isn't guaranteed, so this just makes drift visible in the
  // log rather than silently trusting the model got it right. Bonus top-up scenes are
  // instructed never to mention the title at all, so they shouldn't move this count.
  const titleMentions = built
    .map((b) => b.line.toLowerCase().split(book.title.toLowerCase()).length - 1)
    .reduce((a, b) => a + b, 0);
  if (titleMentions !== 1) {
    console.warn(`Expected the title mentioned exactly once (closing scene), script actually has ${titleMentions}.`);
  }

  // 3) Concat scenes — each scene already has its narration mixed in, no separate mix step needed
  const listFile = path.join(BUILD_DIR, "concat.txt");
  const finalPath = path.join(BUILD_DIR, "final.mp4");
  await concatScenes(built.map((b) => b.outPath), listFile, finalPath);

  // QC stills: a few evenly spaced frames from the finished cut, uploaded as a run artifact
  // (build/qc/ — see daily-video.yml) so caption placement, card rendering and footage variety
  // can be reviewed without pulling the full video. Pure diagnostics; never blocks the run.
  try {
    await extractQcStills({ videoPath: finalPath, outDir: path.join(BUILD_DIR, "qc"), count: 5 });
    console.log("QC stills saved for artifact upload.");
  } catch (e) {
    console.warn("QC still extraction failed (non-fatal):", e.message);
  }

  // 3b) Loudness normalization (Ch. 25: audio quality is a bigger retention killer than video
  // quality, and YouTube auto-normalizes playback to -14 LUFS anyway — anything already quieter
  // just stays quiet turned-down relative to everyone else's pre-mastered audio). Runs on the
  // narration/ambient mix BEFORE music is added — loudnorm's single-pass mode is a dynamic
  // filter tuned to the loudest element in the stream (narration), so if it ran AFTER music was
  // mixed in it would squash the quiet music bed toward inaudibility instead of preserving the
  // MUSIC_VOLUME ratio. Normalizing narration-only first, then adding music after at a fixed
  // volume, keeps the music level deterministic regardless of what loudnorm does to narration.
  // A failure here should never block publishing — falls back to the un-normalized mix.
  let uploadPath = finalPath;
  try {
    const normalizedPath = path.join(BUILD_DIR, "final_normalized.mp4");
    await normalizeLoudness({ videoPath: uploadPath, outPath: normalizedPath });
    uploadPath = normalizedPath;
  } catch (e) {
    console.warn("Loudness normalization failed, uploading un-normalized audio:", e.message);
  }

  // 3b2) Background music — picked from the full live incompetech catalog (see music.js),
  // filtered down to a calm/neutral mood, mixed in as a quiet bed under the now-normalized
  // narration. Runs AFTER loudnorm (see above) so the music's audibility isn't at the mercy of
  // loudnorm's dynamic gain curve. `recentMusicTitles` steers the pick away from tracks this
  // channel has used lately (see music-history.js) — otherwise, with only 6 hardcoded tracks
  // before, every viewer heard the same couple on repeat. If the download or mix fails for any
  // reason, fall back to uploading without music rather than failing the run.
  let musicTrack = null;
  const recentMusicTitles = await loadUsedMusicTitles();
  if (ENABLE_BACKGROUND_MUSIC) {
    try {
      const musicPath = path.join(BUILD_DIR, "music.mp3");
      musicTrack = await fetchBackgroundMusic(musicPath, { channel: CHANNEL_ID, recentTitles: recentMusicTitles });
      const musicOutPath = path.join(BUILD_DIR, "final_with_music.mp4");
      await mixBackgroundMusic({ videoPath: uploadPath, musicPath, outPath: musicOutPath });
      uploadPath = musicOutPath;
      await saveUsedMusicTitles([...recentMusicTitles, musicTrack.title]);
    } catch (e) {
      console.warn("Background music failed, uploading without it:", e.message);
    }
  }

  // Verify the actual final encoded mix after music, not only narration before it.
  // A failure must stop before upload rather than fall back to unverified audio.
  const finalMasterPath = path.join(BUILD_DIR, "final_mastered.mp4");
  await normalizeLoudness({ videoPath: uploadPath, outPath: finalMasterPath });
  uploadPath = finalMasterPath;

  // 5c) The runtime we are actually about to publish, probed on the encoded master rather than
  // only summed from the scenes (main asked for this number on every run, 2026-12-14).
  // A master that encoded a few seconds short is extended rather than thrown away (main,
  // 2026-12-20). Run 50598269039 lost its slot at 470.1s against 480s with a correctly built
  // script; holding the last shot for the deficit keeps the invariant and the slot.
  let publishedSeconds = await probeDuration(finalMasterPath);
  // A hold on the last shot may close a small gap; it may not manufacture a third of the runtime
  // (main, 2026-12-22). Run 51013129000 published 480.3s where only 326.2s was content, because the
  // extension added 154.07s of frozen frame to clear the floor. A shortfall that large means the
  // script is wrong, and the right outcome is a failed run that says so - not a video that meets a
  // floor by stopping. Cap: the smaller of 15s and 5% of the floor.
  const MAX_EXTENSION_SECONDS = Math.min(15, TARGET_MIN_SECONDS * 0.05);
  if (publishedSeconds < TARGET_MIN_SECONDS) {
    const deficit = TARGET_MIN_SECONDS - publishedSeconds;
    if (deficit > MAX_EXTENSION_SECONDS) {
      throw new Error(
        `Encoded master is ${publishedSeconds.toFixed(1)}s, ${deficit.toFixed(1)}s under the ${TARGET_MIN_SECONDS}s floor - ` +
          `more than the ${MAX_EXTENSION_SECONDS.toFixed(1)}s a held last shot is allowed to cover. Refusing to publish: ` +
          `a shortfall this large is a script that is too short, and holding a still frame for ${deficit.toFixed(0)}s would ` +
          `meet the floor without making a video. Fix the script, not the runtime.`
      );
    }
    console.warn(
      `Encoded master is ${publishedSeconds.toFixed(1)}s, ${deficit.toFixed(3)}s under the ${TARGET_MIN_SECONDS}s floor - ` +
        `holding the last shot for ${deficit.toFixed(1)}s (cap ${MAX_EXTENSION_SECONDS.toFixed(1)}s) and re-encoding.`
    );
    try {
      const extendedPath = path.join(BUILD_DIR, "final_mastered_extended.mp4");
      const extension = await extendMasterToSeconds({ videoPath: finalMasterPath, outPath: extendedPath, targetSeconds: TARGET_MIN_SECONDS });
      if (extension.extended) {
        uploadPath = extendedPath;
        publishedSeconds = extension.seconds;
        console.log(`Extended master runtime: ${publishedSeconds.toFixed(1)}s after adding ${extension.added.toFixed(2)}s.`);
      }
    } catch (e) {
      console.warn(`Master extension failed; the unchanged floor gate decides: ${e.message}`);
    }
  }
  publishedSeconds = await requireLongFormMaster(uploadPath, "upload");
  console.log(
    `ENCODED MASTER RUNTIME: ${publishedSeconds.toFixed(1)}s (${(publishedSeconds / 60).toFixed(2)} min) against the ` +
      `${TARGET_MIN_SECONDS}s target`
  );


  // 3bb) Title — computed HERE, before the thumbnail block below, so the thumbnail's text
  // overlay (variant B) can draw the ACTUAL final title/number instead of a separate
  // approximation built from the book alone. Title deliberately does NOT include the book name
  // (e.g. "Art of Joy", "Bitcoin Standard") — just the topic/angle. Anyone who wants the book
  // name gets it from the description (translatableDescription below) and the narration.
  //
  // Number-title rotation: 2 of the 3 channels use a number-driven title on any given day, the
  // third keeps the plain functional title — rotates which channel is "plain" by dayOfYear % 3
  // (same pattern as pickTodaysFormat/pickTodaysVoice elsewhere in this file), so it drifts
  // independently of which book/format/voice landed on that channel today. Falls back to the
  // plain title (and drops the number, so nothing gets bolded on the thumbnail either) on any
  // generation failure, so a bad AI call never blocks the day's upload. The non-number channel
  // now gets a curiosity title (generateCuriosityTitle) instead of the plain one — see below.
  const todaysDayOfYear = Math.floor((new Date() - new Date(new Date().getFullYear(), 0, 0)) / 86400000);
  const plainChannelToday = (todaysDayOfYear % 3) + 1; // 1, 2, or 3 — the ONE channel staying plain today
  // Random big-number titles/thumbnails are switched off: every channel gets the number-free
  // curiosity title, and no number is drawn on thumbnails or Short titles.
  const isNumberChannelToday = false;
  const plainTitle = `${capitalizeFirst(book.angle)} | HDL Group`;
  let enTitle = plainTitle;
  let todaysNumber = null; // set only once a number has actually landed in enTitle
  let titleIsGenerated = false; // true when enTitle came from the AI (number OR curiosity), not the plain fallback
  // Title variety: each channel/day gets a different title STYLE, and the model is shown the recent
  // titles from every channel so it can't fall back into the same shape (see cf-ai.js TITLE_STYLES).
  const titleStyleIdx = pickTitleStyleIndex(todaysDayOfYear, CHANNEL_ID);
  const recentTitles = await loadRecentTitles();
  // With a trending term today, the title must contain it (honestly framed — see the prompt in
  // cf-ai.js). If the model can't produce one that does after 3 tries, ask again WITHOUT the term
  // rather than ship a title that doesn't match the narration's tie-in or a stuffed one.
  let titleHasTrend = false;
  async function makeTitle(generate) {
    if (trend?.term) {
      try {
        const t = await generate(trend.term);
        titleHasTrend = true;
        return t;
      } catch (e) {
        console.warn(`Title with trending term "${trend.term}" failed (${e.message}) — generating one without it.`);
      }
    }
    return generate(null);
  }
  if (isNumberChannelToday) {
    todaysNumber = formatBigNumber();
    try {
      enTitle = await makeTitle((term) => generateNumberTitle(book, todaysNumber, titleStyleIdx, recentTitles, term));
      titleIsGenerated = true;
      console.log(`Number title (channel ${CHANNEL_ID}): "${enTitle}"`);
    } catch (e) {
      console.warn("Number title generation failed, falling back to the plain title:", e.message);
      enTitle = plainTitle;
      todaysNumber = null;
    }
  } else {
    // The former "plain" channel used to post the identical "<angle> | HDL Group" title every time
    // that book came round. It now gets a number-free curiosity title in its own style instead;
    // the plain title only remains as the fallback.
    try {
      enTitle = await makeTitle((term) => generateCuriosityTitle(book, titleStyleIdx, recentTitles, term));
      titleIsGenerated = true;
      console.log(`Curiosity title (channel ${CHANNEL_ID}): "${enTitle}"`);
    } catch (e) {
      console.warn("Curiosity title generation failed, falling back to the plain title:", e.message);
      enTitle = plainTitle;
    }
  }

  // 3c) Thumbnail image — TWO different real Unsplash photos matching the book's topic.
  // Variant A is the plain, text-free photo. Variant B is the same kind of photo but with a
  // short high-contrast title overlay burned in (see thumbTitleText below) — a deliberate
  // plain-vs-text A/B test, not two copies of the same style.
  // Falls back to a grabbed video frame if Unsplash fails entirely (missing key, rate limit,
  // network hiccup) so a thumbnail always gets set either way. Done here, BEFORE metadata is
  // built, so both photographers' attribution can be included in the description —
  // uploadThumbnail itself still happens later, once a videoId exists.
  const thumbPath = path.join(BUILD_DIR, "thumbnail.jpg");
  let thumbAttributionA = null;
  let thumbAttributionB = null;
  let thumbSourcePathA;
  let thumbSourcePathB;
  try {
    const thumbKeyword = book.stockKeywords[0];
    const baseIndex = Math.floor(scenes.length / 2);
    const thumbPhotoPathA = path.join(BUILD_DIR, "thumb_photo_a.jpg");
    const thumbPhotoPathB = path.join(BUILD_DIR, "thumb_photo_b.jpg");
    thumbAttributionA = await fetchUnsplashPhoto(thumbKeyword, thumbPhotoPathA, baseIndex);

    // Guarantee variant B is a genuinely different photo, not the one already picked for A —
    // fetchUnsplashPhoto picks results[index % results.length], so a small result pool can
    // otherwise hand back the exact same photo for two different index values. Walk forward
    // through the result list until the photo id actually differs (or give up after 5 tries —
    // only happens if Unsplash returned fewer than ~6 usable results for this keyword).
    let bIndex = baseIndex + 1;
    for (let attempt = 0; attempt < 5; attempt++) {
      thumbAttributionB = await fetchUnsplashPhoto(thumbKeyword, thumbPhotoPathB, bIndex);
      if (thumbAttributionB.photoId !== thumbAttributionA.photoId) break;
      bIndex++;
    }
    thumbSourcePathA = thumbPhotoPathA;
    thumbSourcePathB = thumbPhotoPathB;
  } catch (e) {
    console.warn("Unsplash thumbnail photos failed, falling back to a video frame:", e.message);
    thumbSourcePathA = path.join(BUILD_DIR, `clip_${Math.floor(scenes.length / 2)}.mp4`);
    thumbSourcePathB = thumbSourcePathA;
    thumbAttributionA = null;
    thumbAttributionB = null;
  }

  // A/B thumbnail testing: YouTube's native "Test & compare" tool lives in Studio only and
  // isn't reachable through the Data API, and since this channel publishes a different one-off
  // book each day there's no repeat audience to split-test *within* a single video anyway.
  // Instead this alternates which of the two DIFFERENT plain photos above becomes the actual
  // uploaded thumbnail, day to day — same day-of-year rotation pattern as the narrator voice.
  // scripts/thumbnail-report.js runs weekly (see .github/workflows/thumbnail-report.yml),
  // pulls real per-video CTR from the YouTube Analytics API, and writes thumbnail-winner.json
  // with a decided variant once there's enough data and a clear lead. If that file names a
  // winner, EVERY video uses it from here on — no manual step. Otherwise (file missing, no
  // winner yet, or not enough data) this keeps alternating exactly as before.
  const dayOfYear = Math.floor((new Date() - new Date(new Date().getFullYear(), 0, 0)) / 86400000);
  let thumbnailVariant = dayOfYear % 2 === 0 ? "A" : "B";
  if (USE_THUMBNAIL_WINNER_LOCK) {
    try {
      const winnerRaw = await fs.readFile(path.resolve("thumbnail-winner.json"), "utf8");
      const winnerData = JSON.parse(winnerRaw);
      if (winnerData.winner === "A" || winnerData.winner === "B") {
        thumbnailVariant = winnerData.winner;
        console.log(`thumbnail-winner.json has a decided winner: variant ${thumbnailVariant}. Using it (no more alternating).`);
      }
    } catch {
      // No winner file yet (first run before thumbnail-report.js has ever run) — keep alternating.
    }
  }
  // Black-and-white day? Exactly one channel per day (see blackAndWhiteSlotForToday at the top of
  // this file). On that channel the B&W thumbnail's plain/text version is set by the schedule,
  // overriding the colour alternation above; every other channel today keeps its colour thumbnail.
  const bwSlot = blackAndWhiteSlotForToday();
  const isBlackAndWhiteToday = bwSlot.channel === String(CHANNEL_ID);
  if (isBlackAndWhiteToday) {
    thumbnailVariant = bwSlot.variant;
  }
  console.log(
    `Thumbnail: variant ${thumbnailVariant} (${thumbnailVariant === "A" ? "plain" : "text"}), ` +
      `${isBlackAndWhiteToday ? "BLACK & WHITE" : "colour"} — today's B&W slot is channel ${bwSlot.channel} (${bwSlot.variant === "A" ? "plain" : "text"}).`
  );
  // Variant A stays the plain, text-free photo exactly as before. Variant B now gets a short,
  // high-contrast title overlay (book's Ch. 8: face/text thumbnails beat plain photos 2-4x on
  // CTR) — this is a deliberate A/B test between the two styles, not a replacement of A. Built
  // from the REAL final title (enTitle, computed just above) instead of the book alone, so the
  // thumbnail actually matches what the title says. thumbTitleText is capped at ~5 words / 40
  // chars so drawtext in generateThumbnail doesn't have to wrap or shrink to illegible size on a
  // 1280x720 canvas. The number (if today's channel has one) is stripped out of this text and
  // passed separately as numberText below, so it isn't drawn twice — once small in the title
  // line, once big in the bold callout.
  const thumbTitleSource = todaysNumber ? enTitle.replace(todaysNumber, "") : enTitle;
  const thumbTitleWords = thumbTitleSource.split(/\s+/).filter(Boolean).slice(0, 5).join(" ");
  const thumbTitleText = thumbTitleWords.slice(0, 40).toUpperCase();

  const thumbSourcePath = thumbnailVariant === "A" ? thumbSourcePathA : thumbSourcePathB;
  const thumbTitleTextForVariant = thumbnailVariant === "B" ? thumbTitleText : null;
  // Bold number callout only ever appears on variant B (the "has text" variant) — variant A
  // stays completely plain/text-free, per the existing A/B design.
  const thumbNumberTextForVariant = thumbnailVariant === "B" ? todaysNumber : null;
  try {
    await generateThumbnail({ imagePath: thumbSourcePath, outPath: thumbPath, titleText: thumbTitleTextForVariant, numberText: thumbNumberTextForVariant, grayscale: isBlackAndWhiteToday });
  } catch (e) {
    const otherSourcePath = thumbnailVariant === "A" ? thumbSourcePathB : thumbSourcePathA;
    console.warn(`Thumbnail generation (variant ${thumbnailVariant}) failed, retrying with the other photo:`, e.message);
    // Keep the same text/no-text treatment on the fallback photo — only the source image
    // changes, not which variant's style is being attempted.
    await generateThumbnail({ imagePath: otherSourcePath, outPath: thumbPath, titleText: thumbTitleTextForVariant, numberText: thumbNumberTextForVariant, grayscale: isBlackAndWhiteToday });
  }

  // 3d) Chapters — built from the already-measured scene durations, zero extra API calls or
  // translation cost. Skipped entirely (chaptersBlock stays "") if fewer than 3 valid marks
  // come out of buildChapters, since YouTube won't render a chapter bar below that anyway.
  const chapterEntries = buildChapters(built);
  let chaptersBlock = "";
  if (chapterEntries.length >= MIN_CHAPTERS_TO_INCLUDE) {
    chaptersBlock = "\n\n" + chapterEntries.map((c) => `${formatTimestamp(c.time)} ${c.label}`).join("\n");
    console.log(`Chapters: ${chapterEntries.length} marks.`);
  } else {
    console.log(`Only ${chapterEntries.length} chapter mark(s) (need ${MIN_CHAPTERS_TO_INCLUDE}+) — skipping chapters block.`);
  }

  // 4) English metadata (title/enTitle already computed in step 3bb, above the thumbnail block)
  // Only the plain descriptive sentence goes to the translation model. Everything else —
  // the URL, the hashtags, the chapters block, and (further below) the music/thumbnail credit
  // lines — is appended AFTER translation, untranslated, for every language including English.
  // This used to only apply to the credit lines; the URL was still being sent through
  // translation and Cloudflare's model was silently corrupting it in every single non-English
  // localization (e.g. "highdefinitionlearning.pages.dev" coming back as
  // "hbhefinitionlearning.pages.d ev" — a broken link in the description of every translated
  // video). Hashtags and chapter timestamps are static identifiers too, so they're pulled out
  // for the same reason even though they're lower-risk than a URL.
  // Hook first, sales pitch after — competitor descriptions open with the premise/question, not
  // a disclaimer. Previously this one translated sentence bundled both ("X explores Y. Available
  // in English only...") so the very first thing a reader hit was a disclaimer, not a hook. Now
  // only the hook gets translated per-language; "Available in English only..." moves into the
  // untranslated suffix below (which is also more internally consistent — translating a sentence
  // that says "English only" into Spanish was always a little odd).
  const translatableDescription = `Curious about ${book.angle}? ${book.title} breaks it down.`;
  const untranslatedSuffix =
    `\n\nAvailable in English only, on Google Play Books.` +
    `\nRead the full book: ${SITE_URL}` +
    buildSubscribeBlock(CHANNEL_ID) +
    `\n\n#HDLGroup #${book.slug.replace(/-/g, "")}`;
  const baseDescription = translatableDescription + chaptersBlock + untranslatedSuffix;
  let attributionSuffix = "";
  // Trending-term disclosure + headline credit (English only, appended after translation like the
  // credit lines below). Says plainly why the term appears, and credits the outlet whose headline
  // is shown in the video.
  if (trend?.term) {
    attributionSuffix += `\n\nTrending in searches right now: ${trend.term}`;
    if (newsInfo) {
      attributionSuffix += `\nHeadline shown in the video: ${newsInfo.headline} (${newsInfo.source})`;
      if (/^https?:\/\//.test(newsInfo.url || "")) attributionSuffix += `\n${newsInfo.url}`;
    }
  }
  // The description carries the checkable citation (owner review 2026-11-03): the card itself
  // shows source + date; the URL lives here so every on-screen fact is one tap from its source.
  if (evidenceInfo) attributionSuffix += `\n\nEvidence shown on screen: ${evidenceInfo.source}${evidenceInfo.url ? ` - ${evidenceInfo.url}` : ""}${evidenceInfo.alsoUrl ? ` (response: ${evidenceInfo.alsoUrl})` : ""}`;
  if (musicTrack) attributionSuffix += `\n\n${attributionLine(musicTrack)}`;
  // Credit both thumbnail photographers, not just whichever photo ended up as the actual
  // thumbnail — both photos were sourced and rendered for this video's A/B test.
  if (thumbAttributionA) attributionSuffix += `\n\n${unsplashAttributionLine(thumbAttributionA)}`;
  if (thumbAttributionB && thumbAttributionB.photoId !== thumbAttributionA?.photoId) {
    attributionSuffix += `\n\n${unsplashAttributionLine(thumbAttributionB)}`;
  }
  const enDescription = baseDescription + attributionSuffix;

  // 5) Translated titles/descriptions -> YouTube localizations map
  // Translate with Cloudflare's own code (`lang`), but key the localizations object with
  // the YouTube-safe code (`ytLang`) so a mismatch like "zh" vs "zh-Hans" can't happen.
  // Only translatableDescription goes to the model — untranslatedSuffix (URL + hashtags),
  // chaptersBlock, and attributionSuffix are appended AFTER, untranslated, exactly once
  // (see comment above).
  const localizations = {};
  for (const lang of VIDEO_LANGS) {
    const ytLang = YT_LOCALE_MAP[lang] ?? lang;
    try {
      const t = await translateMeta(enTitle, translatableDescription, lang);
      const description = t.description + chaptersBlock + untranslatedSuffix + attributionSuffix;
      localizations[ytLang] = { title: t.title, description };
    } catch (e) {
      console.warn(`Translation failed for ${lang}, skipping:`, e.message);
    }
  }

  // 5b) Multilingual keyword tags — reuses the translated titles already fetched above for
  // localizations, so this costs zero extra Cloudflare calls and zero extra YouTube quota
  // (tags ride inside the same videos.insert call). See buildMultilingualTags for the budget
  // logic that keeps the combined tags string under YouTube's ~500-char limit.
  // TAGS_ENABLED gate: see the comment on TAGS_ENABLED near the top of this file. When false,
  // this skips ALL of the tag-building work (including the keyword-file reads) and uploads with
  // an empty tags array — a real test of "no tags," not just an empty-looking field.
  let tags = [];
  if (TAGS_ENABLED) {
    const baseTags = [book.title, "HDL Group", book.angle, "ebook", ...(trend?.term ? [trend.term] : [])];
    const weeklyKeywordsData = await loadWeeklyKeywordsFile();
    const dailyKeywordsData = await loadDailyKeywordsFile();
    const fixedWeeklyKeywords = loadFixedWeeklyKeywords(weeklyKeywordsData);
    const weeklyTop2Keywords = loadWeeklyTop2Keywords(weeklyKeywordsData);
    const multilingualTags = buildMultilingualTags(localizations, [...baseTags, ...fixedWeeklyKeywords, ...weeklyTop2Keywords]);
    const usedCharsSoFar = [...baseTags, ...fixedWeeklyKeywords, ...weeklyTop2Keywords, ...multilingualTags].join(",").length;
    const dailyTrendingTags = loadDailyTrendingTags(dailyKeywordsData, usedCharsSoFar);
    tags = [...baseTags, ...fixedWeeklyKeywords, ...weeklyTop2Keywords, ...multilingualTags, ...dailyTrendingTags];
  } else {
    console.log("TAGS_ENABLED is false — uploading with no tags.");
  }

  // 6) Upload video — rename to a keyword-bearing filename first (see renameForUpload above),
  // then embed container metadata (title/keywords/comment/language) into the renamed file.
  uploadPath = await renameForUpload(uploadPath, `${book.angle} HDL Group`);
  try {
    await tagVideoMetadata({ videoPath: uploadPath, title: enTitle, comment: translatableDescription, keywords: tags.join(", ") });
  } catch (e) {
    console.warn("Video metadata tagging failed, uploading untagged:", e.message);
  }
  // Uploaded PRIVATE on purpose — thumbnail, playlist, and captions all get attached below
  // while it's still private, and only publishVideo() at the very end (step 8) flips it
  // public. This keeps YouTube from ever indexing a bare, caption-less, auto-thumbnail
  // version of the video. See publishVideo() in youtube.js for why auto-dubbing specifically
  // can't be part of this gate.
  const uploaded = await uploadVideo({
    rotationRun,
    videoPath: uploadPath,
    title: enTitle,
    description: enDescription,
    tags,
    localizations,
    categoryId: book.categoryId || FALLBACK_CATEGORY_ID,
    privacyStatus: "private",
    location: VIDEO_LOCATION_DESCRIPTION ? { description: VIDEO_LOCATION_DESCRIPTION } : undefined,
  });
  recordUploadedId(uploaded.id);
  console.log(`Uploaded (private, not yet public): https://youtube.com/watch?v=${uploaded.id}`);
  await logTrainabilityStatus(uploaded.id, "Main video");

  // 6b) Upload the thumbnail generated back in step 3c — rename to a keyword-bearing filename
  // and embed IPTC/XMP metadata first, same as the video above (PDF's file-naming and
  // container-metadata items apply to the thumbnail file too, not just the video).
  const thumbUploadPath = await renameForUpload(thumbPath, `${book.angle} thumbnail HDL Group`, "jpg");
  try {
    await tagThumbnailMetadata({ imagePath: thumbUploadPath, title: enTitle, keywords: tags });
  } catch (e) {
    console.warn("Thumbnail metadata tagging failed, uploading untagged:", e.message);
  }
  // Wrapped like every other non-critical step above/below — a thumbnail upload failure (most
  // commonly: the channel isn't phone-verified, which YouTube requires for custom thumbnails)
  // must never take down the whole run. Before this fix, uploadThumbnail was the ONE step in
  // this entire private->public window with no try/catch, so a failure here killed the script
  // before it ever reached publishVideo() at the end — leaving an otherwise-finished, fully
  // uploaded video stuck private forever. YouTube will just use an auto-generated thumbnail
  // instead if this fails.
  try {
    await uploadThumbnail({ videoId: uploaded.id, imagePath: thumbUploadPath });
  } catch (e) {
    console.warn("Thumbnail upload failed, publishing with YouTube's auto-generated thumbnail instead:", e.message);
  }

  // 6b2) Add today's video to its book's playlist (if one exists — see setup-playlists.js).
  // Non-fatal: a missing or failed playlist add should never take down an otherwise-successful
  // publish. The video is still private at this point (see step 8), so this is safe to attach
  // before anyone can see it.
  try {
    const playlistsPath = path.resolve(CHANNEL_ID === "1" ? "playlists.json" : `playlists-${CHANNEL_ID}.json`);
    const playlistsRaw = await fs.readFile(playlistsPath, "utf8");
    const playlists = JSON.parse(playlistsRaw);
    const playlistId = playlists[book.slug];
    if (playlistId) {
      await addVideoToPlaylist({ playlistId, videoId: uploaded.id });
      console.log(`Added to playlist: https://youtube.com/playlist?list=${playlistId}`);
    } else {
      console.log(`No playlist configured for ${book.slug} yet — run setup-playlists.js first.`);
    }
  } catch (e) {
    console.warn("Adding video to playlist failed, continuing:", e.message);
  }

  // Tracked across the Short block below (stays null if the Short fails/skips) so the
  // publish step (8) and manifest entry (8b) can still record it when it succeeds, without
  // blocking on it.
  let shortVideoId = null;
  let shortSceneCount = 0; // how many of `built`'s leading scenes the Short used — set below, read by the Short-caption block in step 7

  // 6c) YouTube Short — the opening few scenes (the strongest hook, since this is a teaser),
  // re-rendered vertical (9:16) instead of a new upload. Reuses the SAME stock clips already
  // fetched for the main video — no extra Pexels calls, just a second ffmpeg pass on files
  // already on disk. Scenes WITHOUT narration are still included (captions-only, same fallback
  // as the main video) rather than skipped — a total Fish Audio outage should still produce a
  // Short, just a silent one, instead of no Short at all. Stops accumulating scenes once it's
  // inside the SHORT_MIN/MAX window. No chapters here — Shorts are too short for them to matter.
  try {
    const shortScenes = [];
    let shortTotal = 0;
    for (const scene of built) {
      // Card scenes (news headline, evidence fact) only make sense with their card on screen
      // (landscape) — the vertical Short is rebuilt from clip + captions only, so it stops here.
      // Stop (not skip) at the news segment: the Short must be the LEADING scenes of `built`,
      // because the Short-caption code below slices built/captions from index 0.
      if (scene.newsCardPath || scene.evidenceCardPath || scene.isNewsSegment) break;
      if (shortTotal >= SHORT_MIN_SECONDS && shortTotal + scene.duration > SHORT_MAX_SECONDS) break;
      shortScenes.push(scene);
      shortTotal += scene.duration;
      if (shortTotal >= SHORT_MIN_SECONDS) break;
    }

    if (shortScenes.length === 0) {
      console.warn("No scenes available for a Short — skipping Short upload.");
    } else {
      const shortBuilt = [];
      for (let i = 0; i < shortScenes.length; i++) {
        const s = shortScenes[i];
        const outPath = path.join(BUILD_DIR, `short_scene_${i}.mp4`);
        const portraitClipPath = path.join(BUILD_DIR, `short_native_clip_${i}.mp4`);
        await fetchStockClip(s.visual?.trim() || book.stockKeywords[i % book.stockKeywords.length], portraitClipPath, { index: i, avoidIds, orientation: "vertical", subjectKeywords: [...(book.stockKeywords || []), book.angle], fallbackKeywords: [book.stockKeywords[i % book.stockKeywords.length], book.stockKeywords[(i + 1) % book.stockKeywords.length]], neutralText: s.visual?.trim() || book.stockKeywords[i % book.stockKeywords.length], neutralLabel: book.title });
        const built_scene = await buildScene({
          clipPath: portraitClipPath,
          duration: s.duration,
          text: s.line,
          outPath,
          voicePath: s.voicePath, // null is fine — buildScene falls back to captions-only
          orientation: "vertical",
          captionStyle: captionStyleForScene(captionStyle, i),
        });
        shortBuilt.push(built_scene.outPath);
      }

      const shortListFile = path.join(BUILD_DIR, "concat_short.txt");
      const shortFinalPath = path.join(BUILD_DIR, "short.mp4");
      await concatScenes(shortBuilt, shortListFile, shortFinalPath);

      // Same normalization as the main video (step 3b) — runs BEFORE music, same reasoning:
      // the Short is its own separate upload with its own audio mix, so it needs its own pass
      // rather than inheriting the main video's.
      let shortUploadPath = shortFinalPath;
      try {
        const shortNormalizedPath = path.join(BUILD_DIR, "short_normalized.mp4");
        await normalizeLoudness({ videoPath: shortUploadPath, outPath: shortNormalizedPath });
        shortUploadPath = shortNormalizedPath;
      } catch (e) {
        console.warn("Short loudness normalization failed, uploading un-normalized audio:", e.message);
      }

      // Same track as the main video today, already downloaded — just mix it in again, after
      // normalization so its volume stays fixed regardless of loudnorm's dynamic gain curve.
      if (musicTrack) {
        try {
          const musicPath = path.join(BUILD_DIR, "music.mp3");
          const shortMusicOutPath = path.join(BUILD_DIR, "short_with_music.mp4");
          await mixBackgroundMusic({ videoPath: shortUploadPath, musicPath, outPath: shortMusicOutPath });
          shortUploadPath = shortMusicOutPath;
        } catch (e) {
          console.warn("Short background music failed, uploading without it:", e.message);
        }
      }

      // The Short has its own encoded mix and needs the same final fail-closed check.
      const shortMasterPath = path.join(BUILD_DIR, "short_mastered.mp4");
      await normalizeLoudness({ videoPath: shortUploadPath, outPath: shortMasterPath });
      shortUploadPath = shortMasterPath;

      // No book name here either — same reasoning as enTitle above. If today's channel has a
      // number title (isNumberChannelToday/todaysNumber, computed back in step 3bb), the Short
      // carries the same number-driven title as the main video — "video+short" both get the
      // bold-number treatment together, not just the long-form upload. Otherwise keeps the
      // original plain pattern exactly as before.
      const shortPlainTitle = `${capitalizeFirst(book.angle)} #Shorts`;
      // One shaping path for both titles (main, 2026-12-30): the Short used a bare slice, so it kept a
      // duplicated title, cut it mid-word and skipped the acronym fix the main video got.
      const shortTitle = titleIsGenerated ? shortTitleFrom(enTitle) : capTitle(shortPlainTitle);
      // Same URL-safety fix as the main video's description above: only the plain sentence goes
      // to the translation model. The two URLs (YouTube link + book link) and the hashtags are
      // appended after, untranslated, so they can't come back corrupted in any language.
      const shortTranslatableDescription = `${book.title} — ${book.angle}.`;
      // Explicit continue-watching CTA, first line so it's visible without expanding the
      // description (YouTube's Shorts description is collapsed to ~1-2 lines by default).
      const shortUntranslatedSuffix =
        `\n⬇️ Want the full video? Tap the link below:\n` +
        `https://youtube.com/watch?v=${uploaded.id}\n` +
        `Read the full book: ${SITE_URL}\n\n` +
        `#Shorts #HDLGroup #${book.slug.replace(/-/g, "")}`;
      const shortBaseDescription = shortTranslatableDescription + shortUntranslatedSuffix;
      const shortAttributionSuffix =
        (trend?.term ? `\n\nTrending in searches right now: ${trend.term}` : "") +
        (musicTrack ? `\n\n${attributionLine(musicTrack)}` : "");
      const shortDescription = shortBaseDescription + shortAttributionSuffix;

      // Translated title/description, matching the main video — same 15 languages + English.
      // Same rule as the main video: only the translatable sentence goes to the model; the URLs,
      // hashtags, and credit line are appended after, untranslated.
      const shortLocalizations = {};
      for (const lang of VIDEO_LANGS) {
        const ytLang = YT_LOCALE_MAP[lang] ?? lang;
        try {
          const t = await translateMeta(shortTitle, shortTranslatableDescription, lang);
          const description = t.description + shortUntranslatedSuffix + shortAttributionSuffix;
          shortLocalizations[ytLang] = { title: t.title, description };
        } catch (e) {
          console.warn(`Short translation failed for ${lang}, skipping:`, e.message);
        }
      }

      // Same multilingual keyword tags as the main video, built from the Short's own translated
      // titles (different phrase from the main video's, so kept separate rather than reused).
      // Same TAGS_ENABLED gate as the main video above — see that comment for why.
      let shortBaseTags = [];
      let shortTags = [];
      if (TAGS_ENABLED) {
        shortBaseTags = [book.title, "HDL Group", book.angle, "Shorts", ...(trend?.term ? [trend.term] : [])];
        const shortWeeklyKeywordsData = await loadWeeklyKeywordsFile();
        const shortDailyKeywordsData = await loadDailyKeywordsFile();
        const shortFixedWeeklyKeywords = loadFixedWeeklyKeywords(shortWeeklyKeywordsData);
        const shortWeeklyTop2Keywords = loadWeeklyTop2Keywords(shortWeeklyKeywordsData);
        const shortMultilingualTags = buildMultilingualTags(shortLocalizations, [...shortBaseTags, ...shortFixedWeeklyKeywords, ...shortWeeklyTop2Keywords]);
        const shortUsedCharsSoFar = [...shortBaseTags, ...shortFixedWeeklyKeywords, ...shortWeeklyTop2Keywords, ...shortMultilingualTags].join(",").length;
        const shortDailyTrendingTags = loadDailyTrendingTags(shortDailyKeywordsData, shortUsedCharsSoFar);
        shortTags = [...shortBaseTags, ...shortFixedWeeklyKeywords, ...shortWeeklyTop2Keywords, ...shortMultilingualTags, ...shortDailyTrendingTags];
      }

      // One bad/unrecognized translation anywhere in `localizations` fails the ENTIRE upload
      // with YouTube's generic invalidVideoMetadata error (see YT_LOCALE_MAP note above) — so a
      // single mistranslated title can cost the whole Short instead of just that one language.
      // Retry once with localizations stripped: an English-only Short beats no Short at all.
      shortUploadPath = await renameForUpload(shortUploadPath, `${book.angle} Shorts HDL Group`);
      try {
        await tagVideoMetadata({ videoPath: shortUploadPath, title: shortTitle, comment: shortTranslatableDescription, keywords: shortTags.join(", ") });
      } catch (e) {
        console.warn("Short metadata tagging failed, uploading untagged:", e.message);
      }

      let uploadedShort;
      try {
        uploadedShort = await uploadVideo({
          rotationRun,
          videoKind: "short",
          videoPath: shortUploadPath,
          title: shortTitle,
          description: shortDescription,
          tags: shortTags,
          localizations: shortLocalizations,
          categoryId: book.categoryId || FALLBACK_CATEGORY_ID,
          privacyStatus: "private", // see main video's upload comment above — same reasoning
          location: VIDEO_LOCATION_DESCRIPTION ? { description: VIDEO_LOCATION_DESCRIPTION } : undefined,
        });
      } catch (e) {
        if (rotationRequiresPrivate(rotationRun) || isQuotaLatched()) throw e; // no extra rotation upload or quota retry
        console.warn(
          "Short upload with localizations failed, retrying English-only:",
          e.message
        );
        uploadedShort = await uploadVideo({
          rotationRun,
          videoKind: "short",
          videoPath: shortUploadPath,
          title: shortTitle,
          description: shortDescription,
          tags: shortBaseTags,
          localizations: {},
          categoryId: book.categoryId || FALLBACK_CATEGORY_ID,
          privacyStatus: "private",
                location: VIDEO_LOCATION_DESCRIPTION ? { description: VIDEO_LOCATION_DESCRIPTION } : undefined,
        });
        console.log("Short uploaded English-only after localizations retry.");
      }
      console.log(`Uploaded Short (private, not yet public, ~${Math.round(shortTotal)}s): https://youtube.com/watch?v=${uploadedShort.id}`);
      await logTrainabilityStatus(uploadedShort.id, "Short");
      shortVideoId = uploadedShort.id;
      recordUploadedId(shortVideoId);
      shortSceneCount = shortScenes.length;

      // Same generated thumbnail (photo + A/B text/number overlay, see step 3c above) as the
      // main video — gives the Short a custom thumbnail instead of YouTube's auto-picked frame,
      // and keeps the bold-number callout consistent between the video and its Short rather than
      // only appearing on the long-form upload. Non-fatal, same reasoning as the main video's
      // thumbnail upload: YouTube just auto-picks a frame if this fails.
      try {
        await uploadThumbnail({ videoId: shortVideoId, imagePath: thumbUploadPath });
      } catch (e) {
        console.warn("Short thumbnail upload failed, YouTube will auto-pick a frame instead:", e.message);
      }
    }
  } catch (e) {
    // A failed Short should never take down the main video, which has already uploaded successfully.
    console.warn("Short build/upload failed, continuing without it:", e.message);
  }

  // 7) Caption tracks — English first, then translated languages (reusing the same scene lines).
  // These mirror the spoken narration on screen, and are the only thing viewers watching muted see.
  // A short wait before the first caption call: calling captions.insert immediately after
  // videos.insert can otherwise hit YouTube before it's finished registering the new video
  // (uploadCaptionTrack also retries internally — this just makes the first attempt more
  // likely to succeed). Every caption upload is wrapped in try/catch: a caption failure should
  // never take down the run — the video has already uploaded successfully by this point.
  await new Promise((r) => setTimeout(r, 5000));

  let englishCaptionOk = false;
  const enSrt = buildSrt(built, built.map((b) => b.line));
  const enSrtPath = path.join(BUILD_DIR, "captions_en.srt");
  await fs.writeFile(enSrtPath, enSrt);
  try {
    await uploadCaptionTrack({ videoId: uploaded.id, language: "en", srtPath: enSrtPath, name: "English" });
    englishCaptionOk = true;
  } catch (e) {
    console.warn("English caption upload failed:", e.message);
  }

  // Stashes each language's per-scene translated lines as they're produced below, so the Short
  // captions block right after can reuse them for its own SRT (same scenes, same translations,
  // just the first shortSceneCount of them, re-timed to start at 0) instead of re-calling
  // translateMeta for lines it already has.
  const translatedCaptionLines = {};
  // Explicit per-language caption-track status. A failed language is a RECOVERABLE,
  // VISIBLE failure - recorded here, written to captions-status.json (merged into the
  // automation-health record by the workflow) and summarized in the run log. It is
  // never silently absorbed: no English-as-translation, no partial track, and the
  // status file says exactly which languages the video is missing so a later repair
  // run can re-attempt just those tracks.
  const captionStatus = {};
  const captionLangsStart = Date.now();
  let captionLangsDone = 0;
  for (const lang of VIDEO_LANGS) {
    const ytLang = YT_LOCALE_MAP[lang] ?? lang;
    try {
      // Caption tracks translate LOCALLY via Argos (translateCaptionsLocal) - zero neurons,
      // all 15 languages preserved. Was: one m2m100 Workers AI call per scene line (~2,300N
      // of the shared 10kN/day free allowance per translating channel per run). Empty lines
      // pass through untranslated, same rule as the m2m100 path. A language whose engine
      // output stays garbled after retries FAILS THE WHOLE TRACK (throws) - the video
      // keeps its other tracks and the failure is explicit, never a hidden English or
      // corrupt track.
      const lines = await translateCaptionsLocal(built.map((b) => b.line), lang);
      translatedCaptionLines[lang] = lines;
      const srt = buildSrt(built, lines);
      const srtPath = path.join(BUILD_DIR, `captions_${lang}.srt`);
      await fs.writeFile(srtPath, srt);
      await uploadCaptionTrack({ videoId: uploaded.id, language: ytLang, srtPath, name: lang });
      captionStatus[lang] = "ok";
    } catch (e) {
      captionStatus[lang] = `failed:${e.message.slice(0, 200)}`;
      console.warn(`Caption track FAILED for ${lang} (recoverable, recorded in captions-status.json):`, e.message);
    }
    captionLangsDone++;
    const elapsedMin = ((Date.now() - captionLangsStart) / 60000).toFixed(1);
    console.log(`Captions: ${captionLangsDone}/${VIDEO_LANGS.length} languages done (${elapsedMin} min elapsed).`);
  }
  const captionFailed1 = Object.entries(captionStatus).filter(([, v]) => v.startsWith("failed"));
  console.log(`CAPTION STATUS (pass 1): ${Object.values(captionStatus).filter((v) => v === "ok").length}/${Object.keys(captionStatus).length} translated tracks uploaded` +
    (captionFailed1.length ? `; failed, will retry before publish: ${captionFailed1.map(([l]) => l).join(", ")}` : "; no failures"));

  // 7b) Short captions, part 1 — English (part of the Short's baseline setup) plus the first
  // SHORT_CAPTIONS_BEFORE_PUBLISH translated languages. Logs from real runs show quota reliably
  // running out mid-way through the Short's caption loop (around caption #9-10 of 15/16) — right
  // before the old publishVideo() call, leaving an otherwise fully-uploaded, fully-captioned
  // video+Short pair stuck private. 7 is comfortably below where it's been observed to run out.
  // shortScenes is always the leading shortSceneCount entries of `built` (see the Short block
  // above), so its lines/translations are just a slice of what step 7 already computed — zero
  // extra translateMeta calls needed. Re-timed from 0 since the Short is its own, shorter file.
  // Per parent (main) instruction Oct 2: Shorts get English + these 3 translated tracks only (main video keeps all 15).
  // Cuts ~11 caption calls (4,400 units) per Short.
  const SHORT_CAPTION_LANGS = ["es", "pt", "hi"];
  const SHORT_CAPTIONS_BEFORE_PUBLISH = SHORT_CAPTION_LANGS.length;
  let shortBuiltScenes = [];
  const shortCaptionStatus = {};
  if (shortVideoId && shortSceneCount > 0) {
    shortBuiltScenes = built.slice(0, shortSceneCount);

    const shortEnSrt = buildSrt(shortBuiltScenes, shortBuiltScenes.map((b) => b.line));
    const shortEnSrtPath = path.join(BUILD_DIR, "captions_short_en.srt");
    await fs.writeFile(shortEnSrtPath, shortEnSrt);
    try {
      await uploadCaptionTrack({ videoId: shortVideoId, language: "en", srtPath: shortEnSrtPath, name: "English" });
      shortCaptionStatus.en = "ok";
    } catch (e) {
      console.warn("Short English caption upload failed:", e.message);
    }

    for (const lang of VIDEO_LANGS.filter((l) => SHORT_CAPTION_LANGS.includes(l))) {
      const ytLang = YT_LOCALE_MAP[lang] ?? lang;
      const lines = translatedCaptionLines[lang];
      if (!lines) continue;
      try {
        const shortSrt = buildSrt(shortBuiltScenes, lines.slice(0, shortSceneCount));
        const shortSrtPath = path.join(BUILD_DIR, `captions_short_${lang}.srt`);
        await fs.writeFile(shortSrtPath, shortSrt);
        await uploadCaptionTrack({ videoId: shortVideoId, language: ytLang, srtPath: shortSrtPath, name: lang });
        shortCaptionStatus[lang] = "ok";
      } catch (e) {
        console.warn(`Short caption upload failed for ${lang}, skipping:`, e.message);
      }
    }
    console.log(
      `Short captions: ${Math.min(SHORT_CAPTIONS_BEFORE_PUBLISH, VIDEO_LANGS.length)}/${VIDEO_LANGS.length} languages done before publish.`
    );
  }

  // 7d) Caption retry pass — the video is still PRIVATE here (publish is step 8), so any
  // language whose track failed in pass 1 gets a second attempt now, minutes later and on a
  // fresh engine process (Argos garbles are nondeterministic and correlate within a process).
  // A track that succeeds here uploads exactly like a pass-1 track. Only languages still
  // failing after this pass are recorded as failed in captions-status.json - explicit and
  // recoverable (a later repair can re-upload just that track), never a silent English or
  // partial track. Publication is blocked until every required main and Short track is present.
  // Uploads have no publishAt: failure leaves both videos private with no active schedule.
  for (const [lang, status] of Object.entries(captionStatus)) {
    if (status.startsWith("ok")) continue;
    const ytLang = YT_LOCALE_MAP[lang] ?? lang;
    try {
      console.log(`Retrying failed caption track for ${lang} (fresh engine, video still private)...`);
      const lines = await translateCaptionsLocal(built.map((b) => b.line), lang);
      translatedCaptionLines[lang] = lines;
      const srt = buildSrt(built, lines);
      const srtPath = path.join(BUILD_DIR, `captions_${lang}.srt`);
      await fs.writeFile(srtPath, srt);
      await uploadCaptionTrack({ videoId: uploaded.id, language: ytLang, srtPath, name: lang });
      captionStatus[lang] = "ok:retry-pass";
      console.log(`Caption retry for ${lang} succeeded.`);
    } catch (e) {
      captionStatus[lang] = `failed:after-retry:${e.message.slice(0, 160)}`;
      console.warn(`Caption retry for ${lang} failed (recoverable, recorded):`, e.message);
    }
  }
  // Retry required baseline tracks after main translations have had their retry pass.
  if (!englishCaptionOk) {
    try {
      await uploadCaptionTrack({ videoId: uploaded.id, language: "en", srtPath: enSrtPath, name: "English" });
      englishCaptionOk = true;
    } catch (e) { console.warn("English caption retry failed:", e.message); }
  }
  if (shortVideoId) {
    for (const lang of ["en", ...SHORT_CAPTION_LANGS]) {
      if (shortCaptionStatus[lang] === "ok") continue;
      try {
        const lines = lang === "en" ? shortBuiltScenes.map((b) => b.line) : translatedCaptionLines[lang]?.slice(0, shortSceneCount);
        if (!lines) throw new Error(`No translated lines for ${lang}`);
        const srtPath = path.join(BUILD_DIR, `captions_short_${lang}.srt`);
        await fs.writeFile(srtPath, buildSrt(shortBuiltScenes, lines));
        await uploadCaptionTrack({ videoId: shortVideoId, language: YT_LOCALE_MAP[lang] ?? lang, srtPath, name: lang });
        shortCaptionStatus[lang] = "ok";
      } catch (e) { shortCaptionStatus[lang] = `failed:${e.message.slice(0, 160)}`; }
    }
  }
  const captionFailedFinal = VIDEO_LANGS.filter((lang) => !captionStatus[lang]?.startsWith("ok")).map((lang) => [lang, captionStatus[lang] || "missing"]);
  const captionOkFinal = Object.values(captionStatus).filter((v) => v.startsWith("ok")).length;
  console.log(`CAPTION STATUS (final): ${captionOkFinal}/${Object.keys(captionStatus).length} translated tracks uploaded` +
    (captionFailedFinal.length ? `; STILL MISSING: ${captionFailedFinal.map(([l]) => l).join(", ")} - explicit, recoverable, NOT all-15` : "; all 15 present"));
  try {
    await assertVideoExistsForRecord({ videoId: uploaded.id });
    await fs.writeFile("captions-status.json", JSON.stringify({
      // Which channel's run wrote this (main, 2027-01-02). The file is shared across channels, so
      // without this the health record cannot tell whose captions it is holding.
      channel: String(CHANNEL_ID),
      videoId: uploaded.id,
      engine: "argos-local",
      generatedAt: new Date().toISOString(),
      expectedLanguages: VIDEO_LANGS,
      allLanguagesPresent: englishCaptionOk && captionFailedFinal.length === 0,
      englishCaptionOk,
      shortVideoId,
      shortCaptionStatus,
      status: captionStatus,
    }, null, 2) + "\n");
  } catch (e) {
    console.warn("Could not write captions-status.json:", e.message);
  }

  // 8) Publish — flip both videos from private to public now that thumbnail, playlist, the main
  // video's full caption set, and the Short's first batch of captions are all attached. Runs
  // BEFORE the Short's remaining captions (7c, below) on purpose: that loop used to run right
  // before this call and was consistently where daily quota ran out, leaving a fully-finished
  // video/Short pair stuck private. Publishing here means quota exhaustion in 7c can only ever
  // cost a few missing Short caption languages, never a stuck-private video again. If this
  // throws, the run still fails loudly (GitHub Actions red X) rather than silently leaving
  // anything stuck private — not wrapped in try/catch, same as before.
  //
  // publishAt: competitor analysis showed top channels go public at the exact same wall-clock
  // moment every day; this pipeline's actual publish instant used to be whatever time the run
  // happened to reach this line (render/TTS/translation duration varies day to day). Now it
  // schedules the fixed daily target computed in daily-video.yml (PUBLISH_HOUR_UTC/MINUTE_UTC)
  // instead, so the public timestamp stops drifting with render time. Falls back to immediate
  // publish automatically if those env vars are missing (e.g. a manual workflow_dispatch run,
  // or local testing) or if today's target has already passed by the time we get here.
  // 8a) Pre-publish quality gate (private hardening, 2026-11-05): the >20% voiceless check used
  // to run AFTER publishVideo as a red-X alert while the video went live anyway - fail-open for
  // exactly the failure it exists to catch. It now blocks BEFORE either publish call: the run
  // fails loudly and both videos stay PRIVATE (uploads, thumbnails and captions already attached
  // for inspection) instead of a mostly-silent video reaching the channel. Threshold and
  // voiceless accounting are unchanged; only the position and the publish consequence changed.
  if (exceedsVoicelessThreshold(voicelessCount, built.length)) {
    throw new Error(
      `Voice synthesis failed for ${voicelessCount}/${built.length} scenes (${Math.round(voicelessRatio * 100)}%), ` +
        `above the ${Math.round(VOICE_FAILURE_THRESHOLD * 100)}% threshold - holding the video and Short PRIVATE ` +
        `instead of publishing. Check FISH_API_KEY and your Fish Audio plan/promo status; narration is likely broken.`
    );
  }

  // CAPTION_PUBLICATION_GATE_BEGIN
  // Owner instruction 2026-11-10 ("every video should stay scheduled and released at a
  // specific time everyday on every channel"): a missing TRANSLATED caption track no longer
  // holds the videos private - both still get the fixed daily publishAt below, and the
  // missing tracks stay recorded in captions-status.json for separate repair and are named in the
  // log by language, but they no longer fail the run (main, 2026-12-21 - see the block below). A missing
  // ENGLISH track (core caption, generated locally, not a translation) still blocks
  // publication as before. All other quality gates are unchanged.
  const shortEnglishOk = !shortVideoId || shortCaptionStatus["en"] === "ok";
  if (!englishCaptionOk || !shortEnglishOk) {
    throw new Error(
      `Caption publication gate: ${!englishCaptionOk ? "main video" : "Short"} missing its English caption track. ` +
        `Both held PRIVATE with no publishAt. Repair the en track before publication.`
    );
  }
  const missingMainCaptions = VIDEO_LANGS.filter((lang) => !captionStatus[lang]?.startsWith("ok"));
  const missingShortCaptions = shortVideoId
    ? SHORT_CAPTION_LANGS.filter((lang) => shortCaptionStatus[lang] !== "ok") : [];
  if (missingMainCaptions.length || missingShortCaptions.length) {
    // 2027-01-01 (main): hold publication when the debt is broad, not when it is narrow.
    // - English missing is already a hold above: it is what YouTube dubbing reads, so without it
    //   the video cannot be dubbed at all.
    // - Quota exhausted inside this run, or most of the expected tracks missing, is a hold. That is
    //   the fault found on 31 December: a run logged "quota already exhausted this run; skipping
    //   caption" for most languages and uploaded anyway, so the video went out looking complete and
    //   was effectively English-only, with nothing in the record saying so.
    // - A single non-English track failing is debt, not a lost slot. It is named here by language
    //   and written to captions-status.json for the Repair Captions workflow, and the pair
    //   publishes as it always did.
    // This replaces both the 2026-12-21 rule that no translated-track debt holds publication and
    // the same-day rule that all of it does.
    const quotaHit = [...Object.values(captionStatus), ...Object.values(shortCaptionStatus || {})]
      .some((v) => /quota already exhausted/i.test(String(v)));
    const mainHoldAt = Math.max(1, Math.ceil(VIDEO_LANGS.length / 2));
    const shortHoldAt = Math.max(1, Math.ceil(SHORT_CAPTION_LANGS.length / 2));
    const broadMain = missingMainCaptions.length >= mainHoldAt;
    const broadShort = missingShortCaptions.length >= shortHoldAt;
    if (quotaHit || broadMain || broadShort) {
      throw new Error(
        `Caption publication gate: ${quotaHit ? "the YouTube caption quota was exhausted this run" : "most localized caption tracks are missing"} ` +
          `(main missing [${missingMainCaptions.join(", ")}]; Short missing [${missingShortCaptions.join(", ")}]) - ` +
          `holding both PRIVATE with no publishAt. Clear them with the Repair Captions workflow, then publish from a clean run.`
      );
    }
    console.error(
      `CAPTION DEBT (published, run still successful): main missing ` +
        `[${missingMainCaptions.join(", ")}]; Short missing [${missingShortCaptions.join(", ")}]. ` +
        `Narrow debt does not hold the slot - recorded in captions-status.json for the Repair Captions workflow.`
    );
  }
  // CAPTION_PUBLICATION_GATE_END

  // Slots already claimed by another video on this channel (the manifest records the publish time
  // each video was scheduled for), so a late render cannot land on top of one already scheduled.
  let claimedPublishSlots = [];
  try {
    claimedPublishSlots = ((await loadManifest()).videos || []).map((v) => v.published_at).filter(Boolean);
  } catch (e) {
    console.warn("Could not read claimed publish slots from the manifest; continuing with none:", e.message);
  }
  // One slot for the pair. The long video and its Short are placed together or not at all: the slot
  // is decided once and locked, so the ten-minute cutoff cannot push one of them to a different day
  // than the other. What gets persisted below is the timestamp YouTube actually confirmed, read
  // back from the API - not the target we aimed at and not the render time.
  if (rotationRequiresPrivate(rotationRun)) {
    console.log(`Rotation review hold: main ${uploaded.id}, Short ${shortVideoId || "none"}; private, no publishAt. Not cleared for review.`);
    return;
  }
  const pairTarget = computeScheduledPublishAt(Date.now(), claimedPublishSlots);
  const longResult = await publishVideo({
    rotationRun,
    videoPath: uploadPath,
    videoId: uploaded.id,
    publishAt: pairTarget,
    allowImmediate: !pairTarget,
    claimedSlots: claimedPublishSlots,
    lockPublishAt: Boolean(pairTarget),
  });
  let confirmedPublishAt = longResult?.publishAt || null;
  if (shortVideoId) {
    try {
      const shortResult = await publishVideo({
        rotationRun,
        videoKind: "short",
        videoId: shortVideoId,
        publishAt: confirmedPublishAt || pairTarget,
        allowImmediate: false,
        claimedSlots: claimedPublishSlots,
        lockPublishAt: Boolean(confirmedPublishAt || pairTarget),
      });
      if (!confirmedPublishAt && shortResult?.publishAt) confirmedPublishAt = shortResult.publishAt;
    } catch (e) {
      // Half a pair is worse than none. Take the long video's schedule back off, then fail loudly
      // so the run is red and both videos sit private for inspection.
      console.error(`Short could not be placed at ${confirmedPublishAt || pairTarget}: ${e.message}. Trying to leave both videos private.`);
      try {
        const yt = getYoutubeClient();
        await yt.videos.update({
          part: ["status"],
          requestBody: { id: uploaded.id, status: { privacyStatus: "private", publishAt: null } },
        });
        console.error(`Cleared the schedule on ${uploaded.id}; both videos are private.`);
      } catch (e2) {
        console.error(`Could not clear the schedule on ${uploaded.id} (${e2.message}); it is scheduled at ${confirmedPublishAt} while the Short is private. This needs a human.`);
      }
      throw e;
    }
  }
  if (!confirmedPublishAt) {
    throw new Error(`YouTube did not confirm a schedule for ${uploaded.id}; refusing to record an unconfirmed publish time.`);
  }
  // Read the state back before recording it (main, 2026-12-24). Same rule as the countdown lane:
  // the record must describe what YouTube actually has, not what we asked it for.
  await assertPublishStuck({ videoId: uploaded.id, expectPublishAt: confirmedPublishAt });
  if (shortVideoId) {
    await assertPublishStuck({ videoId: shortVideoId, expectPublishAt: confirmedPublishAt });
  }

  // 7c) Short captions, part 2 — the remaining languages, attempted only after both videos are
  // already public. Fully best-effort: if quota runs out here (the most likely place, on a
  // tight-quota day), it just means a few Short caption languages are missing, not a stuck-private
  // video — everything is already live regardless of how this loop goes.
  if (shortVideoId && shortSceneCount > 0) {
    for (const lang of []) { // remaining Short languages intentionally dropped (see SHORT_CAPTION_LANGS)
      const ytLang = YT_LOCALE_MAP[lang] ?? lang;
      const lines = translatedCaptionLines[lang];
      if (!lines) continue;
      try {
        const shortSrt = buildSrt(shortBuiltScenes, lines.slice(0, shortSceneCount));
        const shortSrtPath = path.join(BUILD_DIR, `captions_short_${lang}.srt`);
        await fs.writeFile(shortSrtPath, shortSrt);
        await uploadCaptionTrack({ videoId: shortVideoId, language: ytLang, srtPath: shortSrtPath, name: lang });
        shortCaptionStatus[lang] = "ok";
      } catch (e) {
        console.warn(`Short caption upload failed for ${lang}, skipping (video already public):`, e.message);
      }
    }
    console.log("Short captions: remaining languages attempted (video already public regardless of outcome).");
  }

  // 8b) Record today's video in videos-manifest.json — this is what the website reads (via
  // raw.githubusercontent.com, see the site's _worker.js) to embed the video on book's page,
  // list it on /videos.html, and include it in /sitemap-videos.xml. Written AFTER publish, so
  // the site never links to/embeds a video that isn't actually public yet. A failure here
  // should never take down an otherwise-successful publish — logged and swallowed, same
  // pattern as the Short and playlist steps above.
  try {
    // Whether the master only passed because the encode was repaired (main, 2026-12-26). Recorded
    // from the first run that writes it forward; older entries are not backfilled.
    const outputQuality = getLastOutputQuality();
    await appendVideoEntry({
      video_id: uploaded.id,
      short_video_id: shortVideoId,
      repaired: outputQuality.repaired === true,
      repair_reason: outputQuality.repairReason || null,
      book_slug: book.slug,
      page_url: book.pageUrl,
      title: enTitle,
      description: translatableDescription,
      thumbnail_url: `https://i.ytimg.com/vi/${uploaded.id}/maxresdefault.jpg`,
      thumbnail_variant: thumbnailVariant,
      thumbnail_bw: isBlackAndWhiteToday,
      trend_term: trend?.term || null,
      trend_in_title: titleHasTrend,
      news_headline: newsInfo?.headline || null,
      script_format: format.id,
      caption_style: captionStyle.id,
      story_mode: storyMode.id,
      evidence: evidenceInfo, // { type, source, label } of the on-screen evidence card, or null
      claims_flagged: claimFlags.length, // claims-lint result at ship time (see lint step above)
      duration_seconds: Math.round(totalSeconds),
      // The track this video actually carries (main, 2026-12-22). See the same field in
      // countdown-video.js: the history file records usage, not attribution.
      script_repair_failed: scriptRepairFailure,
      music_track: musicTrack?.title || null,
      music_attribution: musicTrack ? attributionLine(musicTrack) : null,
      duration_target_met: publishedSeconds >= TARGET_MIN_SECONDS,
      published_runtime_seconds: Math.round(publishedSeconds),
      topup_enabled: TOPUP_ENABLED,
      published_at: confirmedPublishAt,
    });
    console.log("videos-manifest.json updated.");
  } catch (e) {
    console.warn("Failed to update videos-manifest.json (video is still live on YouTube):", e.message);
  }

  // 8c) Daily Community-tab post draft (image + 16-language caption) — NOT auto-published,
  // the YouTube API has no endpoint for that. See community-post.js for why and what this
  // produces instead. A failure here should never take down the run.
  try {
    await buildDailyCommunityPost(book, BUILD_DIR);
  } catch (e) {
    console.warn("Community post draft failed, continuing:", e.message);
  }

  console.log("Done.");
}

main()
  .catch((err) => {
    if (PUBLISHED.videoIds.length) {
      // The video is live. Report success and name what broke, so a post-publish cleanup failure
      // can never masquerade as "the run produced nothing".
      console.error(
        `POST-PUBLISH FAILURE - the video is already live (${PUBLISHED.videoIds.join(", ")}), ` +
          `so this run reports SUCCESS. What broke after the publish: ${err && err.message ? err.message : err}`
      );
      console.error(err);
      return;
    }
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await recordNeuronSpend();
    // exiftool-vendored keeps its own child process running (that's how it's fast across
    // multiple calls) — without this the Node process never exits on its own and the GitHub
    // Actions step just hangs until the job timeout. Returned (not fire-and-forget) so the
    // process actually waits for the child to terminate before exiting.
    await exiftool.end();
  });
