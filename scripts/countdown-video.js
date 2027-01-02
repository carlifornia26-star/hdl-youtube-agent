import { MASTER_TARGET_SECONDS as TARGET_MIN_SECONDS, MASTER_BUDGET_SECONDS, KOKORO_BASELINE_WPS, masterWordBudget, effectiveVoiceWps, logUsableWordBudget, masterSecondsForWords, wordsForMasterSeconds, fittedVoiceFor } from "./runtime-budget.js";
// Series-countdown daily pipeline for channel 3 (owner instruction 2026-12-09, WhatsApp:
// "Lets do that for one of the YouTube channels also pay attention to the thumbnail and lets
// change the name...make those changes for channel 3 and it should always be up to date and
// do research"). Faceless "best series" countdown videos built from CURRENT public data
// (Wikipedia + TVMaze, see countdown-research.js) - no baked-in list.
//
// Content-rights stance (reported to main 2026-12-09): NO copyrighted series footage,
// posters or trailers anywhere. Visuals are Pexels/Unsplash stock matched to each show's
// genre/mood plus text overlays; series names, networks, ratings and premiere dates are
// factual metadata (facts are not copyrightable); all narration is original commentary
// written by the model from verified data. That keeps the channel clear of Content ID
// claims - there is no third-party audiovisual content in the cut to match against.
//
// Owner rules preserved from the main pipeline: >= 8 minutes (duration invariant fails
// loudly), English captions required before publish, translated caption debt still
// schedules but fails the run loudly (owner 2026-11-10), 1080p60 output via render.js.
import fs from "node:fs/promises";
import path from "node:path";
import { researchSeries } from "./countdown-research.js";
import {
  translateCaptionsLocal,
  translateMeta,
  VIDEO_LANGS,
  normalizeSpokenSentence,
  repairRepeatedSentences,
  repairScriptQuality,
  MIN_SCENE_WORDS,
  SCRIPT_REPAIR_MAX_SCENES,
  wordCount,
  logAiUsageSummary,
  runWorkersAi,
  isWorkersQuotaExhausted,
  estimateRunNeurons,
  flushSpendWrites,
  classifyQuota,
  openerRuleBreaches,
  openerOf,
  countScriptRepetition,
  OPENER_RULE,
  OPENER_LOOSE_CEILING,
  shortTitleFrom,
} from "./cf-ai.js";
import { fetchStockClip, fetchUnsplashPhoto, unsplashAttributionLine } from "./assets.js";
import { synthesizeVoice, pickTodaysVoice } from "./voice.js";
import { assertSaneAudioFile } from "./audio-guard.js";
import { ensurePiperVoiceForDay } from "./piper-setup.js";
import { rotationRequiresPrivate } from "./languages.js";
import {
  probeDuration,
  buildScene,
  concatScenes,
  extractQcStills,
  extractQcFrames,
  normalizeLoudness,
  mixBackgroundMusic,
  generateThumbnail,
  tagVideoMetadata,
  tagThumbnailMetadata,
  buildSrt,
  pickTodaysCaptionStyle,
  captionStyleForScene,
  extendMasterToSeconds,
  assertVideoQuality,
  getLastOutputQuality,
  CAPTION_STYLE_POOL,
} from "./render.js";
import { fetchBackgroundMusic, attributionLine } from "./music.js";
import { loadUsedMusicTitles, saveUsedMusicTitles } from "./music-history.js";
import { loadUsedClipIds, saveUsedClipIds } from "./scene-history.js";
import { exceedsVoicelessThreshold } from "./voiceless-gate.js";
import { speechDefects, outroVoiceProblem } from "./speech-gates.js";
import { toSpeechText } from "./voice.js";
import { assertVideoExistsForRecord } from "./publish-assertion.js";
import { requireLongFormMaster, uploadVideo, uploadThumbnail, uploadCaptionTrack, publishVideo, createPlaylist, addVideoToPlaylist } from "./youtube.js";
import { appendVideoEntry } from "./manifest.js";
import { makeVerticalCut } from "./make-vertical-cut.js";
import { assertPublishStuck } from "./publish-assertion.js";
import { readLedger } from "./neuron-budget.js";

const BUILD_DIR = path.resolve("build");
const STATE_PATH = path.resolve("countdown-state.json");
const CHANNEL_ID = process.env.CHANNEL_ID || "3";

// The job log is virtualised and unreadable from an agent session; the step summary is the durable,
// readable copy (main, 2026-12-25). Anything a decision is made from goes here as well as to stdout.
async function appendStepSummary(line) {
  const path = process.env.GITHUB_STEP_SUMMARY;
  if (!path) return;
  try { await fs.appendFile(path, `${line}\n`); } catch { /* a summary write must never fail a run */ }
}

// Owner rule (2026-11-25): 8 minutes minimum, fails loudly below it. Same invariant as the
// main pipeline's TARGET_MIN_SECONDS.

// --- Deriving the scene shape from the floor (main, 2026-12-14) -------------------------------
// Three numbers used to be kept in agreement by hand: the 480s floor, the word ceiling, and a
// hard-coded ten shows with two scenes each. They disagreed. Countdown run 49234591252 asked for 22
// scenes, the model returned 2,290 words, the per-role maxima cut that to 852, and the master came
// out at 318s against the 480s floor.
//
// The SHOW COUNT is the format and stays at ten (main, 2026-12-14): a countdown channel whose list
// length changes whenever the floor or the narration rate moves is not a format, it is whatever the
// arithmetic produced that week, and the description, tag, outro and thumbnails would all have to
// move with it. So what is derived here is the number of SCENES PER SHOW. Change the floor or the
// measured rate and that is the number that moves.
//
// Which per-scene number to divide by matters. Dividing the target words by the per-role MAXIMA
// gives 21 shows at two scenes each, which is today's failing configuration reached another way:
// the model treats a maximum as a suggestion and a minimum as a requirement. The minima are what a
// script can be relied on to reach, so the derivation uses them: the smallest number of scenes per
// show whose minimums still cover the floor. At 480s that is three scenes per show, 32 scenes in
// all, minimums summing to 1,270 words against the 1,268 the floor needs.
export const NARRATION_WORDS_PER_SECOND = KOKORO_BASELINE_WPS; // measured: teaser run 49191794620, 883 words / 334.3s

export const COUNTDOWN_SHOWS = 10;

// THE ROLE TABLE IS GONE (main, 2026-12-27). It was a second budget: 1,235 words of "minima" against
// a 1,068-word budget, and it drifted three times - once as a ceiling, once as a floor check, once as
// a per-scene instruction the writer was told to satisfy inside a band that could not hold it. The
// budget model decides the words now, and a scene's room is its call's share divided by the scenes
// in it. What is left here is the SHAPE: which scene plays which part, so the clamp and the expansion
// can still tell a rank reveal from a why scene without carrying a number nobody follows.
export function sceneBounds(scenes) {
  const total = scenes.reduce((a, sc) => a + wordCount(sc.line), 0);
  const avg = scenes.length ? total / scenes.length : 0;
  return { avg, min: Math.round(avg * 0.5), max: Math.round(avg * 1.6) };
}

// The scenes a single show carries, in order. Two is the old shape (reveal, why); the third is what
// the floor needs at ten shows. A fourth role would only be reached if the floor grew by half again,
// and the loop below would then pick it up.
export const COUNTDOWN_SHOW_SCENE_ROLES = ["reveal", "why", "detail"];

// THREE SCENES A SHOW, and the number is the shape, not a derivation (main, 2026-12-27). It used to
// be derived from the role minima against the floor; with the role table gone there are no minima to
// sum, and a scene count cannot be derived from a budget that is itself derived from the scene count.
// Three is the shape the format needs - a rank reveal, a why and a detail.
export const COUNTDOWN_SCENES_PER_SHOW = 3;

export function requiredScenesPerShow() {
  return COUNTDOWN_SCENES_PER_SHOW;
}

// CAN THIS VOICE CARRY THE FORMAT (main, 2026-12-27)? With the budget deriving the words, any scene
// count fits any budget by construction, so feasibility is arithmetic and not worth checking. What
// is worth guarding is quality: a slower voice shrinks the budget, the shows shrink with it, and at
// some point an entry stops being an entry. The test is whether a show's band still reaches 80 words
// - about the room a three-scene entry needs for a rank, a why and a detail. Eighty is a judgement,
// not a measurement: if a run shows entries at 85 reading thin it goes up, and that is a content call
// made in the open rather than a number absorbed by a quiet writer.
export const COUNTDOWN_MIN_SHOW_BAND_WORDS = 80;

export function showBandGuard(model) {
  const show = model.calls.find((c) => c.key === "show10") || model.calls[1];
  const reaches = show.band.min >= COUNTDOWN_MIN_SHOW_BAND_WORDS;
  return {
    ok: reaches,
    showShare: show.share,
    showBand: show.band,
    minimum: COUNTDOWN_MIN_SHOW_BAND_WORDS,
    shortfall: reaches ? 0 : COUNTDOWN_MIN_SHOW_BAND_WORDS - show.band.min,
  };
}

export function countdownFloorWords(floorSeconds = TARGET_MIN_SECONDS) {
  return Math.ceil(floorSeconds * NARRATION_WORDS_PER_SECOND);
}

// Smallest scenes-per-show whose minimums still cover the floor at the fixed show count.
// Whether the roles available can cover a given floor at the fixed show count. At ten shows and the
// three roles above, the minimums reach 1,270 words, about 481s: a substantially longer floor needs a
// fourth role with its own range, and the run says so instead of quietly publishing short.
// MEASURED WITH THE SCENE OVERHEAD, NOT AS IF EVERY SECOND WERE SPEECH (main, 2026-12-27). The old
// form compared the format's role minima to 480 x the words-per-second rate, which asks for words
// that also have to carry 2.73s of scene transitions each: at 32 scenes that is 87s of master, so
// the naive number demanded 1,268 words where the fitted model needs 1,016. It only passed before
// because the role minima cleared it by two words; lowering the single-scene roles by 35 words made
// a correct format look unreachable. The gate is the projection, so this measures the projection.
// --- Deriving the entry count from the budget (main, 2026-12-24) -------------------------------
// The countdown used to fix ten shows and then ask whether the format fitted the voice. It does not
// fit: run 51454108112 encoded 1,308 words to 556.0s, which is 2.35 words per second of encoded
// master against the 2.59 the word budget assumes, and the difference is per-scene overhead - about
// 2.4s a scene, measured over that run's 21 scenes. Size the speech to the budget without
// subtracting that and every script overruns by the overhead. Subtract it and ten shows no longer
// fit at all: 32 scenes leave 423s of speech, 1,096 words, against 1,270 words of role minimums.
// So the count is derived from the budget and the title follows it (main, 2026-12-24: a countdown
// of seven shows with real substance is a better video than ten at fifty seconds).
// The headroom rule is main's, in code rather than in a comment: the format's minimums must fit
// inside the speech time left with room to spare, not one second inside it. At af_heart's measured
// rate that is seven entries (910 words of minimums against 1,037 available); eight fails at 1,030
// against 1,020.
export const SCENE_OVERHEAD_SECONDS = 2.4;
export const ENTRY_FIT_HEADROOM = 0.1;

// THE DEFAULTS ARE THE FITTED MODEL, NOT THE OLD FALLBACKS (main, 2026-12-27). Called with no
// arguments this used to size a countdown at 2.4s a scene and the fallback rate, which derived a
// shape the pipeline has not produced since the fitted voice model landed - a test path that models
// production differently is worse than no test, because it passes and teaches the next reader the
// wrong shape. Every caller that omits these now gets af_heart's measured hold and rate.
// The floor in words for a script that carries its own scene overhead: 480s of master is 480s minus
// the overhead of the scenes it is made of, not 480 x the speech rate.
export function countdownFloorWordsWithOverhead(scenes, { wordsPerSecond = NARRATION_WORDS_PER_SECOND, overheadSeconds = SCENE_OVERHEAD_SECONDS, floorSeconds = TARGET_MIN_SECONDS } = {}) {
  return Math.ceil(Math.max(0, floorSeconds - scenes * overheadSeconds) * wordsPerSecond);
}

// The script-stage duration projection (main, 2026-12-25). This is the same arithmetic the encoded
// master is gated on, evaluated on the final script and before a clip is fetched: speech seconds from
// the words and the measured rate, plus per-scene overhead. Run 51678337681 needed 18 minutes of
// render to discover it was 28.4s short; the numbers were in the log at 22:33. A shortfall inside the
// tolerance is left to the encoded gate, so a borderline script is not refused twice.
export const COUNTDOWN_SCRIPT_FLOOR_TOLERANCE_SECONDS = 5;
// The fewest voiced scenes the countdown has plausibly returned, and the margin above the floor its
// budget is sized for (main, 2026-12-25). The only measured countdown is 26 scenes for 2,095 words;
// 18 is well below that, so a budget that clears 480s at 18 clears it at any count the workflow has
// actually produced, and the planned count stops deciding whether the run can pass.
export const COUNTDOWN_MIN_VOICED_SCENES = 18;
export const COUNTDOWN_FLOOR_MARGIN_SECONDS = 5;

export function countdownScriptSizingProjection(words, sceneCount, wordsPerSecond = NARRATION_WORDS_PER_SECOND, { floorSeconds = TARGET_MIN_SECONDS, overheadSeconds = SCENE_OVERHEAD_SECONDS, toleranceSeconds = COUNTDOWN_SCRIPT_FLOOR_TOLERANCE_SECONDS, fit = null } = {}) {
  // With a probe rate the projection is the same equation the encoded gate applies (main,
  // 2026-12-25): speech from the audio rate, plus one measured gap per voiced scene. The older
  // words/effective-rate form has no scene term and cannot say what a different scene count does.
  const projectedSpeechSeconds = fit ? words / fit.wps : words / wordsPerSecond;
  const overhead = sceneCount * (fit ? fit.countdownHoldSeconds : overheadSeconds);
  const projectedMasterSeconds = projectedSpeechSeconds + overhead;
  const floorWords = fit
    ? wordsForMasterSeconds(floorSeconds, sceneCount, fit)
    : countdownFloorWordsWithOverhead(sceneCount, { wordsPerSecond, overheadSeconds, floorSeconds });
  return {
    words,
    sceneCount,
    projectedSpeechSeconds,
    overheadSeconds: overhead,
    projectedMasterSeconds,
    floorWords,
    model: fit ? `fitted ${fit.wps} words/s + ${fit.countdownHoldSeconds}s a scene` : "unfitted voice",
    short: projectedMasterSeconds < floorSeconds - toleranceSeconds,
  };
}

// The Short is a delivered file like any other (main, 2026-12-25). makeVerticalCut asks ffmpeg for
// 1080x1920 at 60 fps, but an ask is not a measurement: a filter graph that silently came out at
// 30 fps, or a cut that produced a truncated or empty file, would otherwise upload a Short that
// breaks the owner's rule. Everything here is read from the export itself - dimensions, both
// encoded frame-rate fields, duration and bytes - and a file that fails is not uploaded at all.
export async function assertShortExport(filePath, { expectedSeconds, toleranceSeconds = 6, minBytes = 100_000 } = {}) {
  const stream = await assertVideoQuality(filePath, { orientation: "vertical" });
  const duration = await probeDuration(filePath);
  const { size: bytes } = await fs.stat(filePath);
  const maxSeconds = expectedSeconds + toleranceSeconds;
  if (!Number.isFinite(duration) || duration < 5) {
    throw new Error(`Short preflight: ${filePath} reports a ${duration}s duration, which cannot be a Short`);
  }
  if (duration > maxSeconds) {
    throw new Error(`Short preflight: ${filePath} is ${duration.toFixed(1)}s, over the ${maxSeconds}s ceiling for a ${expectedSeconds}s cut`);
  }
  if (!(bytes >= minBytes)) {
    throw new Error(`Short preflight: ${filePath} is ${bytes} bytes, under the ${minBytes}-byte floor`);
  }
  console.log(JSON.stringify({
    shortPreflight: true,
    runId: process.env.GITHUB_RUN_ID || null,
    filePath,
    width: stream.width,
    height: stream.height,
    fps: stream.avg_frame_rate,
    nominal: stream.r_frame_rate,
    duration: Math.round(duration * 10) / 10,
    bytes,
  }));
  return { duration, bytes, width: stream.width, height: stream.height };
}

export function countdownScenesForShows(showsCount = COUNTDOWN_SHOWS, perShow = requiredScenesPerShow()) {
  return showsCount * perShow + 2; // one intro, perShow scenes per show, one outro
}

// ONE MODEL, AND EVERY NUMBER READS OFF IT (main, 2026-12-27). Three tables had been disagreeing:
// the planning target (1,068 words for 500s), the role minima (1,235 words, which project 564s), and
// the per-call bands (which sum to 1,053 by midpoint). Only the first is a budget; the second was a
// second budget 16% larger, and it is the one the prompt stated per scene, so the writer was told to
// write 120 words a show inside a band of 90-110 and split the difference by undershooting the
// instruction. This function is the single source: the budget comes from the seconds and the fitted
// voice, a declared per-call distribution normalises onto that budget, and every band and floor is
// read off the distribution. The role words stay what main said they are - guidance for what a scene
// contains, read by the prompt, never summed into a ceiling.
// THE FLOOR IS 60% OF THE BAND'S LOWER VALUE (main, 2026-12-26), not a margin under it. Between the
// floor and the band a call PASSES and logs a warning with its number, because a ten-entry video
// where one entry is 55 words is a lesser version of the same disappointment this re-cut exists to
// fix, and it should be visible in the run rather than discovered on screen. Under the floor the
// call is a call that did not write a scene, and that still fails: letting it in because other calls
// overshot would trade one silent failure for another. The numbers this produces: show 54 (band
// 90-110), intro 24 (40-60), outro 18 (30-50). The total bounds and the encoded master stay hard.
export const COUNTDOWN_CALL_UNDERSHOOT_LIMIT = 0.4;

// The ceiling the encoded master is refused above, and the bound the word ceiling is derived from.
export const COUNTDOWN_CEILING_SECONDS = 620;

export const COUNTDOWN_CALL_WEIGHTS = { intro: 30, show: 100, outro: 20 };

// The end card's hold, in seconds (main, 2026-12-31: "a hold of at least three seconds after the last
// word"). Exported so the floor is asserted by a test rather than trusted to stay above three.
export const END_CARD_SECONDS = 4;
export const END_CARD_HOLD_FLOOR_SECONDS = 3;
// The card is drawn by the caption renderer, which shows the text in sliding chunks of
// style.wordsPerChunk (2, 3 or 4 in the pool), so only the LAST chunk is on screen when the video
// ends. A four-word card was built and the final frame read "NEXT COUNTDOWN" - the ask had scrolled
// off before the hold finished. Two words is the smallest window in the pool, so a two-word card is
// whole on the last frame whichever style the day picks.
export const END_CARD_MAX_WORDS = 2;
export const END_CARD_TEXT = "Subscribe now";

// THE CARD MUST FIT IN ONE CHUNK, NOT JUST BE SHORT (main, 2026-12-31). A five-word card at three
// words a chunk shipped as "SUBSCRIBE FOR THE NEXT" and then "COUNTDOWN", so the sentence was never
// on screen at once and the last word arrived with one second left. Capping the text at two words
// fixes that card; this assertion fixes the class of card, because the pool's smallest chunk is the
// only number that decides it and it can change with a style. If a style ever draws two words a
// chunk and the card is three, the run refuses before it renders rather than shipping a split card.
export const END_CARD_MIN_CHUNK_WORDS = Math.min(...CAPTION_STYLE_POOL.map((style) => style.wordsPerChunk));

export function assertEndCardFitsOneChunk(text = END_CARD_TEXT, minChunkWords = END_CARD_MIN_CHUNK_WORDS) {
  const words = String(text || "").trim().split(/\s+/).filter(Boolean).length;
  if (words === 0) throw new Error("The end card has no text; a silent card is not an ending.");
  if (words > minChunkWords) {
    throw new Error(
      `The end card "${text}" is ${words} words, but the caption renderer draws at most ` +
        `${minChunkWords} a chunk in some styles, so the card would split and its last word would ` +
        `arrive after the hold. Keep it to ${minChunkWords} words or fewer.`
    );
  }
  return words;
}

export function countdownBudgetModel({
  budgetSeconds = MASTER_BUDGET_SECONDS,
  shows = COUNTDOWN_SHOWS,
  perShow = requiredScenesPerShow(),
  fit = fittedVoiceFor("af_heart"),
  weights = COUNTDOWN_CALL_WEIGHTS,
} = {}) {
  const scenes = shows * perShow + 2;
  const speechSeconds = Math.max(0, budgetSeconds - scenes * fit.countdownHoldSeconds);
  const words = Math.floor(speechSeconds * fit.wps);
  const declared = weights.intro + shows * weights.show + weights.outro;
  const scale = declared > 0 ? words / declared : 1;
  const bandFor = (share) => ({ min: Math.round(share * 0.9), max: Math.round(share * 1.1) });
  const make = (key, label, shareWords, callScenes) => {
    const band = bandFor(shareWords);
    return {
      key,
      label,
      scenes: callScenes,
      share: Math.round(shareWords * 10) / 10,
      band,
      floor: Math.round(band.min * (1 - COUNTDOWN_CALL_UNDERSHOOT_LIMIT)),
    };
  };
  const calls = [
    make("intro", "intro", weights.intro * scale, 1),
    ...Array.from({ length: shows }, (_, i) => make(`show${shows - i}`, `#${shows - i}`, weights.show * scale, perShow)),
    make("outro", "outro", weights.outro * scale, 1),
  ];
  return {
    budgetSeconds,
    shows,
    perShow,
    scenes,
    speechSeconds,
    words,
    scale,
    calls,
    // The operative bound: the gate, measured on the projection at this scene count.
    gate: {
      minWords: wordsForMasterSeconds(TARGET_MIN_SECONDS, scenes, fit),
      maxWords: wordsForMasterSeconds(COUNTDOWN_CEILING_SECONDS, scenes, fit),
    },
    projectedSeconds: masterSecondsForWords(words, scenes, fit),
  };
}

// The expansion trigger, derived for the scene count actually in hand rather than a flat 900.
const MIN_SCENE_SECONDS = 4;
const MAX_SCENE_SECONDS = 45;
const PADDING_SECONDS = 0.3;

const SCRIPT_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const CHEAP_SCRIPT_MODEL = "@cf/meta/llama-3.1-8b-instruct-fast";

// Same mapping the main pipeline keeps in generate-video.js: YouTube rejects bare "zh".
const YT_LOCALE_MAP = { zh: "zh-Hans" };

// Countdown formats. Rotated by day so the channel doesn't post the identical listicle
// every day, and steered away from series already featured recently (state below).
const FORMATS = [
  {
    id: "top10-year",
    title: (month, year, genre, count = COUNTDOWN_SHOWS) => `Top ${count} Best Series of ${year} So Far (${month} Update)`,
    brief: "the 10 best series of the year so far, ranked - biggest critical and audience hits first",
    thumbKeyword: "dark living room television glow",
    number: (count = COUNTDOWN_SHOWS) => `TOP ${count}`,
  },
  {
    id: "genre-spotlight",
    // selectShows() returns genre: null whenever the genre pool is too thin to fill 10, and that
    // null used to reach the title verbatim: z31dUPuhiCk (20 Dec) went out as "Top 10 null Series
    // You Need to Watch in 2026". A title is the one thing a viewer sees before deciding, so the
    // fallback drops the genre rather than printing a JavaScript value.
    title: (month, year, genre, count = COUNTDOWN_SHOWS) =>
      genre ? `Top ${count} ${genre} Series You Need to Watch in ${year}` : `Top ${count} Series You Need to Watch in ${year}`,
    brief: "the 10 best series of ONE dominant genre this year - pick the genre with the strongest verified candidates in the pool",
    thumbKeyword: "cinema seats red dark",
    number: (count = COUNTDOWN_SHOWS) => `TOP ${count}`,
  },
  {
    id: "fresh-picks",
    title: (month, year, genre, count = COUNTDOWN_SHOWS) => `${count} New Series Everyone Will Be Talking About in ${month}`,
    brief: "the 10 most notable NEW premieres of the last few months - freshness first, then quality",
    thumbKeyword: "person holding remote tv night",
    number: () => "NEW",
  },
];

async function loadState() {
  try {
    return JSON.parse(await fs.readFile(STATE_PATH, "utf8"));
  } catch {
    return { usedSeries: [], lastFormatIds: [], videos: [], formatPin: null };
  }
}

export function pickFormat(state) {
  const dayOfYear = Math.floor((Date.now() - new Date(new Date().getUTCFullYear(), 0, 0)) / 86400000);
  // Avoid the format used yesterday (and the day before) when the pool allows it.
  for (let offset = 0; offset < FORMATS.length; offset++) {
    const f = FORMATS[(dayOfYear + offset) % FORMATS.length];
    if (!state.lastFormatIds.slice(-2).includes(f.id)) return f;
  }
  return FORMATS[dayOfYear % FORMATS.length];
}

// QUEUED (main, 2026-12-21), after the format test above: a TITLE-ONLY pair. Split the title
// template from the brief/thumbnailKeyword so a run can keep the rotation's content angle and vary
// only the wording. Do not build it before the format test has reported: if the format test shows
// nothing, title-only is the natural follow-up; if it shows something, the split says which part
// did the work. And when reporting either result, the claim is what was actually varied - "the list
// format did better", never "list titles did better", because this format carries the brief, the
// thumbnail and the number text as well as the title.
//
// main, 2026-12-21: a title-format test. Bruce's public read found one countdown at 5 views
// (5fdOkFm3hf8, format top10-year) and the rest at 1, which is not evidence of anything on its own,
// so the next two successful runs are pinned to that same list format and compared against the
// channel's recent baseline. The pin lives in countdown-state.json and is consumed by a PUBLISHED
// run, not by a failed one: a run that uploads nothing has not tested a title. It clears itself at
// zero, so this cannot quietly become the permanent format.
export function applyFormatPin(state, format) {
  const pin = state && state.formatPin;
  if (!pin || !(pin.remaining > 0)) return { format, pinned: false, remaining: 0 };
  const pinned = FORMATS.find((f) => f.id === pin.formatId);
  if (!pinned) return { format, pinned: false, remaining: pin.remaining };
  return { format: pinned, pinned: true, remaining: pin.remaining };
}

// A THIN SHOW IS NOT A SHOW CALL (main, 2026-12-26). #3 On Your Ground failed twice in opposite
// directions - 48 words in run 51951545147, 137 in run 51953376711 - because its verified summary
// gives the writer almost nothing beyond the field facts. Teaching the band to tolerate that would
// put an empty entry back in the video, so the answer is to pick a different show: this filter runs
// at selection time, while there is still a pool to choose from. The 200-character cut is what the
// prompt can use: it hands the writer the summary capped at 240, so a show under 200 is one the
// writer has to invent around. The dropped names go to the step summary, so the cut is visible and
// can be moved on evidence rather than guessed at again.
export const COUNTDOWN_MIN_SUMMARY_CHARS = 200;

export function isThinShow(show) {
  const text = String(show?.summary || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text.length < COUNTDOWN_MIN_SUMMARY_CHARS;
}

// Pick today's 10 shows out of the verified pool, honoring the format and the recent-use
// history (a show already featured in the last 20 videos is skipped while alternatives exist).
export function selectShows(format, pool, state, wanted = COUNTDOWN_SHOWS) {
  const recent = new Set(state.usedSeries.slice(-200).map((s) => s.toLowerCase()));
  let candidates = pool.filter((s) => !recent.has(s.name.toLowerCase()));
  if (candidates.length < wanted) candidates = pool; // relax: better a repeat than a short list
  const substantial = candidates.filter((s) => !isThinShow(s));
  if (substantial.length >= wanted) {
    const dropped = candidates.filter(isThinShow).map((s) => s.name);
    if (dropped.length) {
      console.log(
        `Dropped ${dropped.length} show(s) with too little verified summary to write from: ${dropped.slice(0, 12).join(" | ")}`
      );
    }
    candidates = substantial;
  } else if (substantial.length !== candidates.length) {
    console.warn(
      `Only ${substantial.length} show(s) have a usable verified summary against the ${wanted} this format needs; ` +
        `keeping ${candidates.length - substantial.length} thin show(s) rather than publishing a short list.`
    );
  }
  if (format.id === "genre-spotlight") {
    const counts = {};
    for (const s of candidates.slice(0, 25)) for (const g of s.genres) counts[g] = (counts[g] || 0) + 1;
    const genre = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0];
    const inGenre = candidates.filter((s) => s.genres.includes(genre));
    if (genre && inGenre.length >= wanted) return { shows: inGenre.slice(0, wanted), genre };
  }
  if (format.id === "fresh-picks") {
    const cutoff = Date.now() - 120 * 86400000;
    const fresh = candidates.filter((s) => s.premiered && new Date(s.premiered).getTime() >= cutoff);
    if (fresh.length >= wanted) return { shows: fresh.slice(0, wanted), genre: null };
  }
  // Fewer verified shows than the floor needs: take the whole pool and say so, so a short master is
  // explained by the pool size rather than blamed on the script.
  if (candidates.length < wanted) {
    console.warn(
      `Countdown pool has ${candidates.length} verified shows against the ${wanted} the format needs; the list will be short and the runtime with it.`
    );
  }
  return { shows: candidates.slice(0, wanted), genre: null };
}

// One JSON-schema call builds the whole script: intro, the derived number of scenes per show (rank
// reveal, why it earns the spot, the detail), outro. Rank counts DOWN from 10 to 1 - the
// verified pool order (rating-desc) is the ranking; the model writes the words, not the facts.
// The prompt the generator actually gets. Exported so the word-budget rules can be tested
// offline without a model call.
//
// Why the word rules are spelled out this way (2026-12-11, main): both scheduled runs produced
// 461-464 words over 22 scenes, about 21 words a scene, against a prompt that asked for 25-75.
// The teaser path in cf-ai.js hit the same thing in November (16-24 words/scene against 40-55
// instructed) and the fix there was to state sentence counts, a hard per-scene minimum and an
// explicit total, with "count your words" - the model does not honour a range alone. Same shape
// here. The total is 950 words (about 480s of narration at the measured ~2 words/s), so this
// targets the intended runtime rather than lengthening the video.
// Derived, not chosen: the minimum words a full countdown at the required show count needs. Kept
// exported because the prompt tests use it; the live path computes its own per-call band.
export const COUNTDOWN_SCRIPT_TARGET_WORDS = countdownBudgetModel().words;
// Three shows per call, not five. At five (11 scenes) the model's output varied between about
// 10k and 16k characters for the same ask and truncated at whatever cap was set - the cap was never
// what bounded it. Seven scenes is roughly half of the one response that did come back clean.
export const COUNTDOWN_SCRIPT_CHUNK_SHOWS = 3;

// The word band for one generation call, in one place (main, 2026-12-24). The prompt states it and
// the generation check enforces it; two copies of this arithmetic is exactly the seam that let the
// sizing gate and the prompt disagree about the scene count.
// THE BAND IS THE CEILING (main, 2026-12-27). Until today a call could come back at half again its
// band's upper value and still be called inside spec: run 52069353030 returned 220, 231, 197 and 278
// against a 92-112 band, the clamp trimmed every one of them to 168, and the script shipped at 1,361
// words and 612.8s - 18 words and 7.2s inside the gate, with four of ten shows having missed their
// band by half. A band a call can miss by 50% and pass is not a band.
// So the ceiling is the band's own upper value. An overshoot is clamped to it, and a clamp that
// cannot reach it is refused and retried exactly as an undershoot is. The alternative reading - that
// 168 words is a better entry than 112 and the budget is wrong - is a product question, not a
// multiplier: ten shows at 168 is 1,680 words, about 780s of master, over the 620s ceiling. If the
// format wants that, the scene count or the ceiling changes openly, not by a factor nobody states.
export function callOvershoot({ words, band }) {
  const ceiling = band.max;
  return { words, band, ceiling, over: words > ceiling };
}

// The same check at the other end (main, 2026-12-25). The band had a ceiling and no floor, so on run
// 51678337681 three calls came back 35%, 35% and 75% under their bands and every one passed: 675
// words against a 1,152-word budget, then an expansion to 1,007, then a render and a refusal at
// 451.6s. A call meaningfully under its band is the same kind of failed generation as one over, and
// gets the same one-retry-then-fail treatment.


// A REFUSED REPAIR HAS TO SAY WHY IT WAS REFUSED (main, 2026-12-29). Both countdown runs that died in
// the small hours reported "overshot its band: 189 words against a 92-112 band" - and the clamp had
// actually cut that call to 84 words, inside nothing, because the acceptance test of the day refused
// it. The number in the message was the number BEFORE the repair, so the failure described a fault
// the repair had already fixed and hid the one it had not. A refusal names every condition that
// failed, in words a reader can act on.
export function repairRefusalReason({
  scenesIntact,
  entriesIntact,
  atOrAboveFloor,
  missingReveals = 0,
  repairedWords,
  callFloor,
}) {
  const reasons = [];
  if (!scenesIntact) reasons.push("a scene was lost in the clamp");
  if (!entriesIntact) reasons.push(`${missingReveals} rank reveal(s) lost in the clamp`);
  if (!atOrAboveFloor) reasons.push(`clamped to ${repairedWords} words, under the ${callFloor}-word floor`);
  return reasons.length ? reasons.join("; ") : "the clamp could not bring it inside the band";
}

export function callUndershoot({ words, band, limit = COUNTDOWN_CALL_UNDERSHOOT_LIMIT }) {
  const floor = Math.round(band.min * (1 - limit));
  return { words, band, floor, under: words < floor };
}

// SCRIPT-ONLY WAS NEVER ACTUALLY SCRIPT-ONLY (main, 2026-12-26). The dispatch input is a choice whose
// values are "true" and "false", the workflow passed it straight through, and this check compared it
// to "1" - so every dry run that got past the script would have gone on to fetch clips, voice them
// and render, which is the encode the slot gate exists to hold. Nothing showed it because no dry run
// had reached this line: they all failed during the script calls. Run 51957088389 was cancelled on
// the spot for it. Accept the forms a dispatch input can actually take, and fix the workflow to send
// "1" as well, so either side alone is enough.
export function scriptOnlyRequested(env = process.env) {
  const raw = String(env?.SCRIPT_ONLY ?? "").trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}

// THE RANK REVEAL IS THE PRODUCT (main, 2026-12-27). The old test was
// `(^|[^0-9])#?<rank>([^0-9]|$)`: the hash was optional and a bare number anywhere in the call's text
// satisfied it, so it could not fail. Run 52128768046 shipped seven of ten reveals absent from the
// narration while every call logged "1/1 rank reveal(s) intact" - a countdown whose ranks are not
// stated is not a countdown, whatever the word count says. An entry now has to OPEN with
// "#<rank>. <title>", the title taken from the source record, matched case-insensitively.
const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export function missingRankReveals(scenes, shows, rankStart = (shows || []).length) {
  const lines = (scenes || []).map((scene) => String(scene?.line ?? "").trim());
  return (shows || []).filter((show, i) => {
    const rank = rankStart - i;
    const title = String(show?.name ?? "").trim();
    if (!title) return true;
    // A trailing word boundary is wrong for a title that ends in punctuation ("Belle Collective:
    // Birmingham"), so the boundary is "not another letter or digit".
    const pattern = new RegExp(`^#${rank}\\.\\s*${escapeRegex(title)}(?![\\p{L}\\p{N}])`, "iu");
    return !lines.some((line) => pattern.test(line));
  });
}

export function buildCountdownScriptPrompt({
  format,
  shows,
  genre,
  monthName,
  year,
  includeIntro = true,
  includeOutro = true,
  rankStart = shows.length,
  targetWords = 0,
  titleText = null,
  bandOverride = null,
}) {
  // Each show's verified summary is trimmed: TVMaze summaries run to a thousand characters and
  // ten of them pushed the request past the model's response timeout (two runs died on three
  // consecutive 408s on 2026-12-12 and 2026-12-13). The facts the script needs are the name,
  // network, premiere, rating, genres, status and the gist of the summary.
  // REVERTED (main, 2026-12-27): the writer was briefly handed the whole 600-character summary on the
  // theory that the 240-character cut hid the plot turns. Run 52063468365 tested it and the first
  // draws did not move - they still spanned 21 to 98, the two shortest had the shortest summaries
  // (295 and 309 characters) and the 48 and 50 came with full ones, so there was no correlation to
  // build on. A change that did not do what it claimed is removed rather than kept because it is
  // harmless; the floor is what carries a short draw.
  const SUMMARY_CHARS = 240;
  const showList = shows
    .map((s, i) => {
      const rank = rankStart - i;
      const summary = String(s.summary || "none").replace(/\s+/g, " ").slice(0, SUMMARY_CHARS);
      return `#${rank}: "${s.name}" (${s.network || "network unknown"}, premiered ${s.premiered || "unknown"}, ` +
        `TVMaze rating ${s.rating ?? "unrated"}, genres: ${s.genres.join("/") || "n/a"}, status: ${s.status || "?"})\n` +
        `  Verified summary: ${summary}`;
    })
    .join("\n");
  const sceneCount = (includeIntro ? 1 : 0) + shows.length * requiredScenesPerShow() + (includeOutro ? 1 : 0);
  // The band this call must land inside, from the same role table the clamp uses. Stated in the
  // prompt because the model wrote 2,290 words over 22 scenes against maxima totalling 852: the old
  // text only ever said "at least", so there was no upper bound to write to.
  // The band is the call's share of the floor, not the sum of the per-scene maxima: the maxima add up
  // to far more than the 1,300-word ceiling, so aiming at them is what made the clamp throw away 63
  // per cent of a script. Five per cent over the minimums is the room a scene needs to read naturally.
  const perShow = requiredScenesPerShow();
  const band = bandOverride || countdownBudgetModel({ shows: shows.length }).calls[1].band;
  // THE SHARE EACH SCENE GETS, DERIVED, NEVER STORED (main, 2026-12-27). The per-scene counts were
  // removed this morning because they were a second copy of the budget that could drift from it; the
  // right answer to a stored copy is a derived one. These two numbers are computed from this call's
  // own band and scene count at the moment the prompt is built, so there is still exactly one budget.
  // The writer needs them: with no length per scene, run 52069353030 drew 24, 46, 36, 54, 26, 29, 63,
  // 45, 33 and 39 against a 92-112 band - a model told what to say and not how long, defaulting to a
  // paragraph. With per-scene numbers the earlier run drew 28 to 98 on the same model and prompt.
  const wordsPerScene = Math.max(1, Math.round(band.min / sceneCount));
  const wordsPerSceneMax = Math.max(wordsPerScene, Math.round(band.max / sceneCount));
  const perShowWord = ["one", "two", "three", "four"][requiredScenesPerShow() - 1] || String(requiredScenesPerShow());
  const shape = [
    includeIntro ? "1 intro" : null,
    shows.length
      ? `${perShowWord.toUpperCase()} scenes per show (counting DOWN from #${rankStart} to #${rankStart - shows.length + 1})`
      : null,
    includeOutro ? "1 outro" : null,
  ]
    .filter(Boolean)
    .join(", then ");
  return (
    `You write the narration for a faceless YouTube countdown video. TODAY'S VIDEO: ${titleText || format.title(monthName, year, genre)}.\n` +
    `Angle: ${format.brief}.\n\n` +
    `VERIFIED SHOW DATA (this is the entire factual basis - never invent facts, dates, ratings, networks or plot claims beyond it):\n${showList}\n\n` +
    `RULES:\n` +
    `- Output exactly ${sceneCount} scene${sceneCount === 1 ? "" : "s"}: ${shape}.\n` +
    // ONE NUMBER, AND IT IS THE CALL'S OWN BAND (main, 2026-12-27). The per-scene word counts that
    // used to sit here were a third statement of the same budget: a why scene was described as 55-75
    // words inside a call that had about 100 words for three scenes, so the writer was told to write
    // 120 words a show where the band allowed 90-110 and it resolved the contradiction by
    // undershooting the instruction. Three tables of numbers in this pipeline had drifted apart
    // before; content guidance cannot drift from a budget it does not restate. The scenes are told
    // what they must contain, and the only number the writer sees is the band it must land inside.
    `- WORD BUDGET RULE: this call has ONE number, below, and it is the total for all its scenes. Anything outside it is rejected whole and the day's video is lost.\n` +
    `- THIS CALL'S SIZE, enforced after you answer: exactly ${sceneCount} scenes, between ${band.min} and ${band.max} words in total, ` +
    `which is ${wordsPerScene} to ${wordsPerSceneMax} words a scene. ` +
    `Count only words that will be spoken, and keep the scenes in proportion to each other - a scene that runs long is eating the words another scene needs. ` +
    `Do not pad, repeat an earlier point, or drop a scene.\n` +
    (includeIntro
      ? `- Scene 1 (intro): a sharp hook about this countdown and exactly what the viewer gets. No greeting, no channel name.\n`
      : "") +
    `- For each show, scene A (the rank reveal): "#N. Show Name." and then one sentence on why it is worth watching.\n` +
    `- For each show, scene B (why it earns the rank): what the show is about and what is at stake for the people in it - grounded ONLY in the verified summary above, in your own words.\n` +
    `- For each show, scene C (the detail that makes it concrete): one specific thing from the verified data - the network, the premiere date, the rating or the status - plus what kind of evening it is. No new facts, no plot invention.\n` +
    (includeOutro
      ? `- Final scene (outro): which of the ${shows.length} to start with tonight, then a natural subscribe-for-the-next-countdown line. This is the ONLY scene that may ask for anything.\n`
      : "") +
    `- Never repeat a sentence or a 6+ word phrase across scenes. Never start two scenes the same way. Never mention any rank except in its own reveal scene.\n` +
    `- Each scene's "visual": 2-4 words only, a literally-filmable stock-footage subject matching the show's genre and mood (for example "neon city night", "foggy forest path") - never the show's name, actors, or anything that would require copyrighted footage.\n` +
    `- Spoken-word English, present tense, no markdown, no stage directions.`
  );
}

// The intro and the outro are single-scene calls with their own prompt (main, 2026-12-26). They used
// to reuse the multi-show prompt with an empty show list, which handed the model a block of per-show
// scene rules that did not apply and one "1 intro" scene - and it answered with a hook line: 21, 43
// and 20 words against bands of 51-54, 51-77 and 40-77. These builders carry only what a single
// scene needs: the title, the angle, the names in rank order, one scene, its range, and the visual.
function buildCountdownSingleScenePrompt({ kind, format, shows, genre, monthName, year, titleText = null, targetWords = 0, bandOverride = null }) {
  const model = countdownBudgetModel({ shows: shows.length || COUNTDOWN_SHOWS });
  const band = bandOverride || (kind === "intro" ? model.calls[0].band : model.calls.at(-1).band);
  const names = shows.map((s, i) => `#${shows.length - i}: "${s.name}"`).join("\n");
  const isIntro = kind === "intro";
  return (
    `You write ONE scene of the narration for a faceless YouTube countdown video. TODAY'S VIDEO: ${titleText || format.title(monthName, year, genre)}.\n` +
    `Angle: ${format.brief}.\n\n` +
    `THE COUNTDOWN, in the order it plays (this is the entire factual basis - never invent a fact, date, rating, network or plot claim):\n${names}\n\n` +
    `RULES:\n` +
    `- Output exactly 1 scene, as JSON: {"scenes":[{"line":"...","visual":"..."}]}.\n` +
    `- THIS SCENE'S SIZE, and it is enforced after you answer: between ${band.min} and ${band.max} words. ` +
    `A response outside that range is rejected whole and the day's video is lost, so count the words before you answer.\n` +
    (isIntro
      ? `- The scene is the OPENING: 2-3 full sentences. Name the countdown and say what the viewer is about to get, and you may name two or three of the shows above by name to show what is coming. Do not greet, do not name the channel, do not ask for anything, and do not give away where any show ranks beyond naming it.\n`
      : `- The scene is the CLOSING: 2 full sentences. Say which one or two of the shows above to start with tonight, then ask the VIEWER to subscribe for the next countdown (for example "Subscribe for the next countdown"). This is the ONLY scene that may ask for anything.\n` +
        `- The ask is addressed to the viewer, never performed by the narrator. The narrator does not describe their own actions and never speaks about themselves: no "I am subscribing", no "we are subscribing", no "I will", no "my". Two runs in a row wrote "We are subscribing now for more countdowns" and "I am subscribing to this channel for more countdowns"; both are rejected by the check below, so an answer written that way is a lost scene.\n`) +
    `- Spoken-word English, present tense, no markdown, no stage directions, no hashtags.\n` +
    `- The scene's "visual": 2-4 words only, a literally-filmable stock-footage subject matching the countdown's mood (for example "neon city night", "foggy forest path") - never a show's name, an actor, or anything that would need copyrighted footage.`
  );
}

export function buildCountdownIntroPrompt(opts) {
  return buildCountdownSingleScenePrompt({ ...opts, kind: "intro" });
}

export function buildCountdownOutroPrompt(opts) {
  return buildCountdownSingleScenePrompt({ ...opts, kind: "outro" });
}

// The script is generated in two (or more) calls rather than one. A single call asking for 22
// scenes, ~1100 words and 22 visuals exceeded the model's response timeout: the 2026-12-12 and
// 2026-12-13 runs each failed with three consecutive 408s exactly two minutes apart, after
// research had already succeeded. Splitting keeps each request to about half the output, and each
// call logs its payload size and elapsed time so the next timeout is a number, not a surprise.
// 3200, not 2200: the first split run (2026-12-13 08:38Z) proved the timeout is no longer the
// binding constraint - call 1 returned 11 scenes in 31.5s against a 120s ceiling - but call 2 was
// cut off at the 2200-token cap with "Unterminated string in JSON at position 10306". The cap has
// to fit the chunk's words, not the other way round.
export const COUNTDOWN_SCRIPT_CALL_MAX_TOKENS = 3200;
// ONE PREDICATE, FIVE PLACES (main, 2026-12-31). The reveal used to be tested here by a regex that
// stood in for the gate - any "#N." prefix - while the gate asks for the exact "#N. <Title>". A proxy
// drifts: a rewrite that kept "#2." and lost the title passed this and failed the gate. Every place
// that asks about a rank now asks missingRankReveals, the same function the final gate asks: the
// clamp's acceptance, the per-call check, the deterministic prepend, this restore, and the gate.
//
// THE REVEAL IS RESTORED, NOT JUST PROTECTED (main, 2026-12-30). Run 52808274167 got through all
// twelve calls with the clamp holding, then lost #7 "Ransom Canyon" and #2 "Unaccustomed Earth" when
// the quality repair rewrote 16 of 24 scenes. A scene whose leading rank reveal the repair dropped
// goes back to its pre-repair line: a missing rank is worse than an unimproved sentence, and the
// gate that follows refuses the whole run for it.
export function restoreDroppedReveals(scenes, before, shows, rankStart = (shows || []).length) {
  const list = shows || [];
  const after = scenes || [];
  // Scene-by-scene pairing only holds when the repair kept the scene count. Both the clamp and the
  // repair promise that, so a mismatch means something else moved and no pairing is safe.
  if (!list.length || !Array.isArray(before) || before.length !== after.length) {
    return { scenes: after, restored: 0 };
  }
  let restored = 0;
  const out = after.map((scene, i) => {
    const originalLine = String(before[i]?.line ?? "").trim();
    if (!originalLine) return scene;
    for (let k = 0; k < list.length; k++) {
      const rank = rankStart - k;
      const statedBefore = missingRankReveals([{ line: originalLine }], [list[k]], rank).length === 0;
      if (!statedBefore) continue;
      const statedNow = missingRankReveals([scene], [list[k]], rank).length === 0;
      if (statedNow) continue;
      restored++;
      return { ...scene, line: before[i].line };
    }
    return scene;
  });
  return { scenes: out, restored };
}

// THE RANK IS CHECKED ON EVERY ANSWER, NOT ONLY ON A CLAMPED ONE (main, 2026-12-31). Run 52861850359
// lost #2 "Unaccustomed Earth" from an answer that was in band - 80 words over three scenes - and so
// was never clamped, and the only reveal check on the call path, inside the overshoot repair, never
// saw it. This runs once on whatever answer a call finally accepts, which is every path: in band, a
// short entry kept, clamped in place, or the best available after two attempts.
//
// The repair is deterministic on purpose. The reveal is a known string, so there is nothing to ask
// the model for and no call to spend, and an ask that comes back out of band is a call the clamp may
// refuse, which is how runs die. A countdown that states its rank a little stiffly is still a
// countdown; a run that dies before a single clip is fetched is not. The final gate stays the backstop.
export function ensureRankReveals(scenes, shows, rankStart = (shows || []).length) {
  const list = shows || [];
  const out = (scenes || []).map((scene) => ({ ...scene }));
  const restated = [];
  const capitalize = (value) => (value ? value.charAt(0).toUpperCase() + value.slice(1) : value);
  if (!out.length) return { scenes: out, restated };
  for (let k = 0; k < list.length; k++) {
    const rank = rankStart - k;
    const title = String(list[k]?.name ?? "").trim();
    if (!title) continue;
    if (missingRankReveals(out, [list[k]], rank).length === 0) continue;
    const at = Math.min(k, out.length - 1);
    const line = String(out[at]?.line ?? "").trim();
    const titleAt = line.toLowerCase().indexOf(title.toLowerCase());
    // THE REVEAL IS WRITTEN IN, NOT BOLTED ON (main, 2026-12-31). Run 52900108275 produced
    // "Number 10, Off Campus. Diving into number 10, Off Campus, you notice ..." - the writer named
    // the show in its own words, this check did not recognise the form, and prepending stated it a
    // second time. The #5 entry was worse: the opener repair rewrote a sentence around a reveal that
    // had been inserted afterwards, leaving "With the network and premiere date at Number five,
    // Lynley, you find yourself drawn into ...". So when the opening already names the show, the
    // opening is REPAIRED to the strict form rather than preceded by a second statement; a prepend
    // is kept for the one case that needs it, an answer that never names the show at all.
    let next;
    if (titleAt === 0) {
      next = `#${rank}. ${line}`;
    } else if (titleAt > 0) {
      const rest = line.slice(titleAt + title.length).replace(/^[\s.,:;\-\u2013\u2014]+/, "");
      next = `#${rank}. ${title}. ${capitalize(rest)}`.trim();
    } else {
      next = `#${rank}. ${title}. ${line}`.trim();
    }
    out[at] = { ...out[at], line: next };
    restated.push(`#${rank} ${title}`);
  }
  return { scenes: out, restated };
}

export async function generateCountdownScript({ format, shows, genre, monthName, year, callModel = runWorkersAi, runtimeBudget = null, fit = null }) {
  // ONE CALL PER SHOW, with the intro and the outro as calls of their own (main, 2026-12-26).
  //
  // Three shows a call was the shape that failed four nights running, and the failure was never the
  // band. The writer overshot its stated band by 41% at a 541 ceiling (run 51865094649, 748 words),
  // 44% at 697 (run 51859608511, 1,002 words), and wrote 985 against 767 (51857330808) - so the
  // overshoot tracks the SIZE OF THE ASK, not the number in it, and a band that has to hold both is
  // no band at all. One show a call makes the ask small enough that the same proportional overshoot
  // is a few dozen words, which the in-place clamp can absorb, and it makes a bad answer cost one
  // show rather than the night.
  //
  // It also settles the plan-versus-build defect: the run planned 76 scenes and built 65 (run
  // 51883270101) because the repair pass re-derived the scene count after the plan. With one call
  // per show, each show's scenes and words are fixed by its own call before any voicing, so the plan
  // and the build describe the same video by construction.
  //
  // A show that fails twice FAILS THE RUN and names itself (main, 2026-12-26): a countdown published
  // with an entry missing or stubbed is the exact fault this pipeline exists to stop.
  // THE SHOWS FIRST, then the intro, then the outro (main, 2026-12-26). Three script-only runs died
  // at call 1 on the intro and none of them ever reached a show call, so the question the rewrite
  // exists to answer - does a single show land inside its band - went unanswered three times. With
  // the shows first, a red intro still leaves the per-show numbers in the log.
  const chunks = [];
  for (let i = 0; i < shows.length; i++) {
    chunks.push({
      shows: [shows[i]],
      includeIntro: false,
      includeOutro: false,
      rankStart: shows.length - i,
      label: `#${shows.length - i} ${shows[i].name}`,
    });
  }
  chunks.push({ shows: [], includeIntro: true, includeOutro: false, label: "intro" });
  chunks.push({ shows: [], includeIntro: false, includeOutro: true, rankStart: 1, label: "outro" });
  // EVERY CALL'S BAND COMES FROM THE ONE MODEL (main, 2026-12-27). It used to be a share of the
  // budget apportioned by the role minima, with the intro and the outro taking their role ranges -
  // three tables of numbers that had drifted apart, so a show was told 120 words of role minimums
  // inside a band of 90-110. countdownBudgetModel() derives the budget from the seconds and the
  // fitted voice, normalises a declared per-call distribution onto it, and hands back each call's
  // share, band and floor. Nothing here recomputes a number.
  const budgetModel = countdownBudgetModel({
    budgetSeconds: runtimeBudget?.targetSeconds ?? MASTER_BUDGET_SECONDS,
    shows: shows.length,
    perShow: requiredScenesPerShow(),
    // The voice this run actually narrates with, so a changed pin does not size the calls from
    // af_heart's numbers.
    fit: fit || fittedVoiceFor("af_heart"),
  });
  const callPlan = new Map(budgetModel.calls.map((c) => [c.key, c]));
  const planFor = (chunk, includeIntro, includeOutro) => {
    if (includeIntro) return callPlan.get("intro");
    if (includeOutro) return callPlan.get("outro");
    // One show a call, so a show chunk is a single entry of the distribution; its rank is the key.
    const rank = chunk.rankStart ?? shows.length;
    return callPlan.get(`show${rank}`) ?? budgetModel.calls[1];
  };
  const shareBand = (chunk, includeIntro, includeOutro) => {
    const plan = planFor(chunk, includeIntro, includeOutro);
    return plan ? plan.band : { min: 0, max: 0 };
  };
  const showScenes = [];
  const introScenes = [];
  const outroScenes = [];
  // The title carries the derived entry count, so the model is told the same number the run will
  // actually publish (main, 2026-12-24).
  const titleText = format.title(monthName, year, genre, shows.length);
  for (const [index, chunk] of chunks.entries()) {
    const includeIntro = chunk.includeIntro === true;
    const includeOutro = chunk.includeOutro === true;
    const callTargetWords = Math.round(planFor(chunk, includeIntro, includeOutro)?.share ?? 0);
    // The intro and the outro get their own prompts. Reusing the multi-show prompt with an EMPTY show
    // list gave them a block of per-show scene rules that did not apply and a single "1 intro" scene,
    // and the model answered with a hook line: 21, 43 and 20 words against bands of 51-54, 51-77 and
    // 40-77 (runs 51934668658, 51941414316, 51942344031). The band was never the fault.
    const callShareBand = shareBand(chunk, includeIntro, includeOutro);
    let prompt = includeIntro
      ? buildCountdownIntroPrompt({ format, shows, genre, monthName, year, titleText, targetWords: callTargetWords, bandOverride: callShareBand })
      : includeOutro
        ? buildCountdownOutroPrompt({ format, shows, genre, monthName, year, titleText, targetWords: callTargetWords, bandOverride: callShareBand })
        : buildCountdownScriptPrompt({
      format,
      shows: chunk.shows,
      genre,
      monthName,
      year,
      includeIntro,
      includeOutro,
      rankStart: chunk.rankStart ?? shows.length,
      titleText,
      targetWords: callTargetWords,
      bandOverride: callShareBand,
    });
    // The same band the prompt was given (main, 2026-12-24): the call's share of the fitted budget.
    const callBand = callShareBand;
    const sceneCount = (includeIntro ? 1 : 0) + chunk.shows.length * requiredScenesPerShow() + (includeOutro ? 1 : 0);
    // THE MIDDLE OF THE BAND IS WHAT A RETRY ASKS FOR (main, 2026-12-29). Asking for the band
    // MINIMUM is what turned a 41-word answer into a 189-word one: the writer treats "at least N"
    // as a fresh target and overshoots it by the same proportion it always does. A midpoint plus a
    // stated delta is a bounded ask, and it is the only change to the retry wording here.
    const bandTarget = Math.round((callBand.min + callBand.max) / 2);
    const schema = {
      type: "object",
      properties: {
        scenes: {
          type: "array",
          minItems: sceneCount,
          maxItems: sceneCount,
          items: {
            type: "object",
            properties: { line: { type: "string" }, visual: { type: "string" } },
            required: ["line", "visual"],
          },
        },
      },
      required: ["scenes"],
    };
    // One retry per chunk, and only for a truncated or malformed response: the model's output
    // length varies run to run, so a cut-off response is worth one more ask at the same budget.
    // Timeouts and quota errors are not retried here - the caller's error path owns those.
    let parsed = null;
    // THE BEST AVAILABLE ENTRY, KEPT WHEN NO ATTEMPT LANDS INSIDE THE BAND (main, 2026-12-29).
    // A call used to end the whole run when two attempts both missed a 20-word window, and that is
    // what cost three scheduled slots. This holds the closest parseable answer so a missed band
    // costs words, not the night; the finished script is judged once, further down.
    let best = null;
    const considerBest = (scenes, words, why) => {
      const distance = Math.abs(words - bandTarget);
      if (!best || distance < best.distance) best = { scenes, words, distance, why };
    };
    for (let attempt = 1; attempt <= 2 && !parsed; attempt++) {
      const startedAt = Date.now();
      // A one-scene call cannot legitimately need the multi-scene cap, and a three-scene call that
      // over-produces must still PARSE so the band can judge it (main, 2026-12-26). Run 51947859918
      // died on "Unterminated string in JSON at position 13154" - a truncated answer, which hides
      // the word count entirely and tells us nothing about what the model actually wrote.
      const callMaxTokens = includeIntro || includeOutro ? 1600 : 4800;
      const result = await callModel(SCRIPT_MODEL, {
        messages: [{ role: "user", content: prompt }],
        max_tokens: callMaxTokens,
        response_format: { type: "json_schema", json_schema: schema },
      });
      const elapsedMs = Date.now() - startedAt;
      let scenes = result?.response;
      let parseError = null;
      try {
        if (typeof scenes === "string") scenes = JSON.parse(scenes);
        if (scenes?.scenes) scenes = scenes.scenes;
        if (!Array.isArray(scenes)) throw new Error("no scenes array in model output");
        parsed = scenes.map((s) => ({ line: String(s.line || "").trim(), visual: String(s.visual || "").trim() })).filter((s) => s.line);
      } catch (err) {
        parseError = err;
        parsed = null;
        // An unparseable answer is logged with its size and its edges (main, 2026-12-26). Two runs
        // died on "Unterminated string in JSON at position 13154" and neither could say whether the
        // model wrote one enormous scene or repeated itself, because a response that does not parse
        // has no word count. The edges are enough to tell those apart; the body is not logged.
        const raw = typeof scenes === "string" ? scenes : JSON.stringify(scenes ?? "");
        const head = raw.slice(0, 200).replace(/\s+/g, " ");
        const tail = raw.slice(-200).replace(/\s+/g, " ");
        const detail =
          `Countdown script call ${index + 1}/${chunks.length} (${chunk.label}) attempt ${attempt}: UNPARSEABLE ` +
          `raw_chars=${raw.length} max_tokens_used=${callMaxTokens} elapsed_ms=${elapsedMs} ` +
          `head=${JSON.stringify(head)} tail=${JSON.stringify(tail)}`;
        console.log(detail);
        await appendStepSummary(`- ${detail}`);
      }
      // Words per scene is a checked input, not a diagnostic (main, 2026-12-24). A call that comes
      // back meaningfully over its band is a failed generation and is asked again, because the
      // alternative is what happened on 23 Dec: 65 words a scene against maxima totalling about 41,
      // a 44% clamp, five dropped scenes and a rank reveal among them.
      const callWords = parsed ? parsed.reduce((a, sc) => a + wordCount(sc.line), 0) : 0;
      const perScene = parsed && parsed.length ? Math.round((callWords / parsed.length) * 10) / 10 : 0;
      const overshoot = parsed ? callOvershoot({ words: callWords, band: callBand }) : null;
      const undershoot = parsed ? callUndershoot({ words: callWords, band: callBand }) : null;
      console.log(
        `Countdown script call ${index + 1}/${chunks.length} attempt ${attempt}: prompt_chars=${prompt.length} ` +
          `max_tokens=${COUNTDOWN_SCRIPT_CALL_MAX_TOKENS} scenes_requested=${sceneCount} ` +
          `scenes_returned=${parsed ? parsed.length : 0} words=${callWords} words_per_scene=${perScene} ` +
          `band=${callBand.min}-${callBand.max} max_tokens_used=${callMaxTokens} ` +
          `summary_chars=${chunk.shows[0] ? String(chunk.shows[0].summary || "").length : 0} overshoot=${overshoot ? overshoot.over : "n/a"} ` +
          `undershoot=${undershoot ? undershoot.under : "n/a"} elapsed_ms=${elapsedMs}` +
          (parseError ? ` parse_error=${JSON.stringify(parseError.message).slice(0, 120)}` : "")
      );
      if (overshoot && overshoot.over) {
        // Bounded repair before a discard (main, 2026-12-26). On 25 Dec the model returned 985 words
        // against a 664-697 band whose prompt stated that band in the same sentence as the total, so
        // telling it the number was already done and did not work: the model overshoots this format by
        // about 40%. Throwing the call away costs the night; clamping it to the ceiling at role
        // boundaries costs some words. The repair is bounded: it only ever shortens lines, never drops
        // a scene, and it is accepted only if every show's rank reveal and the intro/outro are still
        // there and the total is inside the ceiling - a script missing an entry is the exact fault this
        // countdown exists to fix, so that case is still a discard.
        const repaired = clampScenesToRoleMax(parsed, overshoot.ceiling);
        const repairedWords = repaired.scenes.reduce((a, sc) => a + wordCount(sc.line), 0);
        // Entry integrity by rank, not by punctuation: the model writes "#10.", "#10" and "10." on
        // different days, and a check that only accepts one of them refuses good scripts.
        // The clamp's own acceptance reads the strict test too (main, 2026-12-27): the old regex made
        // the hash optional and accepted a bare number anywhere in the call, so a repair that dropped a
        // reveal still passed here. This is a draft check - the score that counts is taken on the final
        // script after every transformation - but a repair that loses a reveal should be refused now
        // rather than discovered later.
        const missingAfterRepair = missingRankReveals(repaired.scenes, chunk.shows, chunk.rankStart);
        const ranksPresent = chunk.shows.length - missingAfterRepair.length;
        const scenesIntact = repaired.scenes.length === parsed.length;
        const entriesIntact = missingAfterRepair.length === 0;
        // THE CEILING IS A TARGET, THE FLOOR IS THE GATE (main, 2026-12-29). A sentence-boundary
        // trim that still lands above the ceiling is accepted as it is: cutting mid-sentence to hit
        // a word count puts a fragment in front of a viewer, and failing the run over the arithmetic
        // has cost three scheduled slots and protected nobody. A clamp result at or above the
        // published floor is accepted whatever the ceiling says. What still refuses is a repair that
        // loses a scene or a rank reveal - that is about what the video says, not how long it is.
        const callFloor = Math.round(callBand.min * (1 - COUNTDOWN_CALL_UNDERSHOOT_LIMIT));
        const atOrAboveFloor = repairedWords >= callFloor;
        if (scenesIntact && entriesIntact && atOrAboveFloor) {
          console.log(
            `Countdown script call ${index + 1}/${chunks.length} attempt ${attempt}: repaired in place - ` +
              `${callWords} words clamped to ${repairedWords}, ${repaired.scenes.length} scenes kept, ` +
              `${ranksPresent}/${chunk.shows.length} rank reveal(s) intact, ceiling ${overshoot.ceiling} (a target), ` +
              `floor ${callFloor}${repairedWords > overshoot.ceiling ? " - still above the ceiling, accepted as it is" : ""}.`
          );
          parsed = repaired.scenes;
          continue;
        }
        if (scenesIntact && entriesIntact) considerBest(repaired.scenes, repairedWords, `clamped from ${callWords} words`);
        const refusal = repairRefusalReason({
          scenesIntact,
          entriesIntact,
          atOrAboveFloor,
          missingReveals: missingAfterRepair.length,
          repairedWords,
          callFloor,
        });
        await appendStepSummary(
          `- script call ${index + 1}/${chunks.length} attempt ${attempt}: REPAIR REFUSED - ${callWords} words, ` +
            `clamped ${repairedWords}, scenes_intact=${scenesIntact}, ranks ${ranksPresent}/${chunk.shows.length}, ` +
            `ceiling ${overshoot.ceiling}, floor ${callFloor}. Why: ${refusal}.`
        );
        console.log(
          `Countdown script call ${index + 1}/${chunks.length} attempt ${attempt}: repair refused - ` +
            `scenes_intact=${scenesIntact} ranks_present=${ranksPresent}/${chunk.shows.length} ` +
            `words_after_clamp=${repairedWords} ceiling=${overshoot.ceiling} floor=${callFloor}.`
        );
        parsed = null;
        parseError = new Error(
          `overshot its band: ${callWords} words against a ${callBand.min}-${callBand.max} band ` +
            `(limit ${overshoot.ceiling}); repair refused: ${refusal}`
        );
        if (attempt === 1) {
          prompt += `\n\nHARD LIMIT: your previous answer came back at ${callWords} words over ${sceneCount} scenes, about ${perScene} a scene. ` +
            `This call needs about ${bandTarget} words in total. Cut, do not pad: take about ${Math.max(1, callWords - bandTarget)} words out, ` +
            `write fewer words per scene, keep every scene.`;
        }
      }
      if (undershoot && undershoot.under) {
        considerBest(parsed, callWords, "under the floor");
        parsed = null;
        parseError = new Error(
          `undershot its band: ${callWords} words against a ${callBand.min}-${callBand.max} band (floor ${undershoot.floor})`
        );
        if (attempt === 1) {
          // A thin answer is usually a thin INPUT (main, 2026-12-26): run 51951545147 passed seven show
          // calls at 100-102 words and then returned 48 twice for #3 On Your Ground, which is what a
          // show with a short verified summary looks like. So the retry hands the model the facts it
          // already has and tells it to use them, rather than only telling it to write more.
          const facts = chunk.shows[0]
            ? ` The verified facts for #${chunk.rankStart} "${chunk.shows[0].name}": network ${chunk.shows[0].network || "unknown"}, ` +
              `premiered ${chunk.shows[0].premiered || "unknown"}, TVMaze rating ${chunk.shows[0].rating ?? "unrated"}, ` +
              `genres ${(chunk.shows[0].genres || []).join("/") || "n/a"}, status ${chunk.shows[0].status || "?"}.`
            : "";
          prompt += `\n\nHARD LIMIT: your previous answer came back at ${callWords} words over ${sceneCount} scenes, about ${perScene} a scene, ` +
            `under the ${callBand.min}-word minimum for this call. This call needs about ${bandTarget} words in total, which is about ` +
            `${Math.max(1, Math.round(bandTarget / sceneCount))} words in every scene: add roughly ${Math.max(1, bandTarget - callWords)} words to what you just wrote, ` +
            `do not double it. Add substance, not filler: more of what the show is about.` +
            facts +
            ` Use every one of those facts in the why and detail scenes - the network, the premiere date, the rating, the status and the genre are all ` +
            `things you already know and can say in your own words. A thin answer when the facts are on the page is a rejected answer.`;
        }
      }
      if (parsed && callWords < callBand.min && !(undershoot && undershoot.under)) {
        // Above the floor, below the band: kept, and said out loud (main, 2026-12-26). #3 On Your
        // Ground writes 69 words on its first draw every time (runs 51957683518 and 51958919140) and
        // 109 on the retry, so the entry is short sometimes and fine other times; a run should not die
        // over that, and a reader should still see it.
        const floorHere = Math.round(callBand.min * (1 - COUNTDOWN_CALL_UNDERSHOOT_LIMIT));
        await appendStepSummary(
          `- script call ${index + 1}/${chunks.length} (${chunk.label}): SHORT ENTRY - ${callWords} words against a ` +
            `${callBand.min}-${callBand.max} band, above the ${floorHere}-word floor; kept.`
        );
        console.log(
          `Countdown script call ${index + 1}/${chunks.length} attempt ${attempt}: short entry kept - ${callWords} words ` +
            `against a ${callBand.min}-${callBand.max} band, floor ${floorHere}.`
        );
      }
      if (!parsed && attempt === 2) {
        if (best) {
          // KEEP WHAT WE HAVE AND JUDGE THE FINISHED SCRIPT ONCE (main, 2026-12-29). Two attempts
          // that both miss a 20-word window used to end the night. The entry is kept at the closest
          // parseable answer, and the rank gate, the sizing projection and the encoded master below
          // decide whether the video is good enough - once, on the whole script, not twelve times.
          await appendStepSummary(
            `- script call ${index + 1}/${chunks.length} (${chunk.label}): KEPT BEST AVAILABLE - ${best.words} words ` +
              `against a ${callBand.min}-${callBand.max} band (${best.why}); the finished script is judged as a whole.`
          );
          console.log(
            `Countdown script call ${index + 1}/${chunks.length} attempt 2: kept best available - ${best.words} words against a ` +
              `${callBand.min}-${callBand.max} band (${best.why}), ${best.scenes.length} scenes. Continuing; the finished script is judged as a whole.`
          );
          parsed = best.scenes;
        } else {
          await appendStepSummary(
            `- script call ${index + 1}/${chunks.length} (${chunk.label}): FAILED after two attempts - ${parseError.message}`
          );
          throw new Error(
            `Countdown script call ${index + 1}/${chunks.length} for ${chunk.label} returned unusable JSON twice: ` +
              `${parseError.message}. Nothing parseable came back, so there is no entry to keep; failing rather than publishing a countdown with an entry missing.`
          );
        }
      }
    }
    // The answer this call finally accepted is checked here, once, whichever path it took to get
    // here. A missing rank is repaired now, by name, rather than discovered by the final gate after
    // every call has been spent.
    {
      const ensured = ensureRankReveals(parsed, chunk.shows, chunk.rankStart);
      if (ensured.restated.length) {
        const detail =
          `Countdown script call ${index + 1}/${chunks.length} accepted: ${ensured.restated.length} rank reveal(s) ` +
          `not in the strict form - the opening now states it: ${ensured.restated.join(", ")}.`;
        console.log(detail);
        await appendStepSummary(`- ${detail}`);
        parsed = ensured.scenes;
      }
    }
    if (includeIntro) introScenes.push(...parsed);
    else if (includeOutro) outroScenes.push(...parsed);
    else showScenes.push(...parsed);
  }
  // Script order, not generation order: intro, the shows from #N down, outro.
  return [...introScenes, ...showScenes, ...outroScenes];
}

// --- Opener repair (main, 2026-12-29) ------------------------------------------------------
// The exact-repeat counters cannot see what makes these read as machine-made. On this lane's own
// shipped script, 31 of 32 scenes had a distinct first four words and there was one exact repeat,
// while 18 of 32 scenes opened on "You'll", "As the" or "With its". So the trigger is opener
// concentration, and the repair is deliberately narrow: rewrite the OPENING SENTENCE of only the
// scenes that are over the limit, leave every other word of every scene alone, and never touch a
// rank reveal.
//
// It is a repair, not a gate (main, 2026-12-29): the run accepts anything under the loose ceiling,
// and only a repair that moves the number not at all is treated as a failure, because that means the
// writer ignored a direct instruction rather than that the arithmetic missed a window.
export const COUNTDOWN_REPEAT_GATE = 30;

function splitOpening(line) {
  const text = String(line || "").trim();
  const reveal = text.match(/^#?\d+[.)]?\s+[^.!?]+[.!?]\s*/);
  const prefix = reveal ? reveal[0] : "";
  const rest = text.slice(prefix.length);
  const first = rest.match(/^[^.!?]+[.!?]+["')\]]?\s*/);
  if (!first) return { prefix, opening: rest, remainder: "" };
  return { prefix, opening: first[0].trim(), remainder: rest.slice(first[0].length) };
}

export function scenesOverOpenerLimit(scenes, rule = OPENER_RULE) {
  const firstSeen = new Map();
  const twoSeen = new Map();
  const flagged = [];
  let previousFirst = null;
  scenes.forEach((scene, index) => {
    const { first, firstTwo } = openerOf(scene.line);
    if (!first) return;
    const firstCount = (firstSeen.get(first) || 0) + 1;
    const twoCount = (twoSeen.get(firstTwo) || 0) + 1;
    firstSeen.set(first, firstCount);
    twoSeen.set(firstTwo, twoCount);
    const repeatsPrevious = previousFirst !== null && first === previousFirst;
    if (firstCount > rule.maxFirst || twoCount > rule.maxFirstTwo || (repeatsPrevious && rule.consecutive === 0)) {
      flagged.push({ index, first, firstTwo, reason: repeatsPrevious && first === previousFirst ? "consecutive" : firstCount > rule.maxFirst ? "first-word" : "first-two" });
    }
    previousFirst = first;
  });
  return flagged;
}

export async function repairOpenerConcentration(scenes, { callModel = runWorkersAi, rule = OPENER_RULE, looseCeiling = OPENER_LOOSE_CEILING } = {}) {
  const before = openerRuleBreaches(scenes, rule);
  if (!before.breaches.length) return { scenes, before, after: before, changed: 0, failed: null };
  const flagged = scenesOverOpenerLimit(scenes, rule).slice(0, 12);
  if (!flagged.length) return { scenes, before, after: before, changed: 0, failed: null };
  const bannedFirst = [...new Set(flagged.map((f) => f.first))];
  const bannedTwo = [...new Set(flagged.map((f) => f.firstTwo))];
  const listing = flagged
    .map((f) => {
      const { prefix, opening } = splitOpening(scenes[f.index].line);
      return `${f.index}: (${f.reason}) ${prefix ? `[reveal kept: ${prefix.trim()}] ` : ""}${opening}`;
    })
    .join("\n");
  const prompt = `You are rewriting the OPENING SENTENCE of ${flagged.length} scenes of a YouTube series-countdown narration. Nothing else about these scenes changes.

The problem: too many scenes open the same way. These first words are already over their limit and must not start any replacement: ${bannedFirst.join(", ")}. These opening pairs are over their limit too: ${bannedTwo.join(", ")}.

Scenes to rewrite, one opening sentence each:
${listing}

Rules, all of them load-bearing:
- Return ONE complete sentence per scene, the new opening, ending with a full stop.
- Do not start with any of the banned first words or opening pairs listed above.
- Do not start two of your answers with the same word.
- Keep the scene's own subject and facts; you are changing the phrasing of the opening only.
- Do not use the words "delve", "dive", "unlock", "journey" or "world of".
- Be no longer than the sentence you are replacing.
- Where a reveal is marked as kept, do not repeat or alter it; your sentence follows it.`;
  const schema = {
    type: "object",
    properties: {
      openings: {
        type: "array",
        minItems: flagged.length,
        maxItems: flagged.length,
        items: {
          type: "object",
          properties: { index: { type: "integer" }, opening: { type: "string" } },
          required: ["index", "opening"],
        },
      },
    },
    required: ["openings"],
  };
  let answer = null;
  try {
    const result = await callModel(SCRIPT_MODEL, {
      messages: [{ role: "user", content: prompt }],
      max_tokens: 1600,
      response_format: { type: "json_schema", json_schema: schema },
    });
    let parsed = result?.response;
    if (typeof parsed === "string") parsed = JSON.parse(parsed);
    answer = Array.isArray(parsed?.openings) ? parsed.openings : null;
  } catch (err) {
    // A repair that cannot run is a note, never a dead run (main, 2026-12-29).
    return { scenes, before, after: before, changed: 0, failed: `opener repair call failed: ${err.message}` };
  }
  if (!answer) return { scenes, before, after: before, changed: 0, failed: "opener repair returned no openings" };
  const next = [...scenes];
  let changed = 0;
  for (const item of answer) {
    const index = Number(item?.index);
    const opening = String(item?.opening || "").trim();
    if (!Number.isInteger(index) || !next[index] || !opening) continue;
    if (opening.split(/\s+/).length < 3) continue;
    const { prefix, opening: oldOpening, remainder } = splitOpening(next[index].line);
    if (opening === oldOpening) continue;
    next[index] = { ...next[index], line: `${prefix}${opening}${remainder ? ` ${remainder.trim()}` : ""}`.trim() };
    changed += 1;
  }
  const after = openerRuleBreaches(next, rule);
  return { scenes: next, before, after, changed, failed: null };
}

// --- Clamp to the role maximum (main, 2026-12-13) -------------------------------------------
// The model honours the minimums and ignores the maximums: run 49098375507 came back with 6494
// words over 22 scenes, about 295 a scene against an instruction of 25-75, which is roughly 54
// minutes of narration against a 480-second target. Tuning the prompt and the chunk size did not
// change that (it overshot a seven-scene ask by the same factor), so the ceiling is enforced here
// instead: every scene is cut back to its role maximum at a sentence boundary, and the whole script
// is refused before a single clip is fetched if it still exceeds COUNTDOWN_MAX_TOTAL_WORDS.
// Derived, not chosen (main, 2026-12-14). The measured narration rate on this pipeline is 2.64
// words/second (teaser run 49191794620: 883 words over 334.3s of voice, same Kokoro engine), so the
// 480s floor needs 480 x 2.64 = 1,267 words. A 1,100-word cap could never reach that floor, so the
// clamp and the duration invariant contradicted each other and refused every run by construction.
// 1,300 words = 1,267 rounded up to the next 50, about 2.6% margin (492s at the measured rate). The
// floor stays at 480s because the owner's 8-minute rule is the product; the cap moves to it.
// Runtime, in the one unit a viewer experiences (main, 2026-12-22). Words estimate length; seconds
// is the gate. The budget and both ceilings live here so the floor and the ceiling cannot drift apart.
export const COUNTDOWN_BUDGET_SECONDS = 500;
export const COUNTDOWN_CEILING_WARN_SECONDS = 540;

// Words per second of encoded master, measured over seven countdown runs (14-22 Dec 2026): 2.67,
// 2.76, 2.70, 2.09, 2.44, 1.65 -> median 2.56. The old constant was the 2.64 Kokoro baseline, which
// sits almost on the median, so the budget barely moves; what changes is that it is now stated as a
// measurement with its sample, not inherited from another path. The 1.65 outlier (run 50930706040,
// 812s from 1,342 words) is deliberately NOT what the budget is sized to - sizing every run for the
// worst case would put normal runs under the floor. The outlier is what the seconds ceiling is for.
// 2.56 is the MEDIAN across those runs, and it is no longer used to size a script: each voice is
// sized from its own measured rate and an unmeasured voice from the pessimistic end. 1,280 is the
// target a median-rate voice gets, kept as the documented reference point and the test's anchor.
export const COUNTDOWN_WORDS_PER_SECOND = 2.56;
export const COUNTDOWN_TARGET_WORDS = Math.ceil(COUNTDOWN_BUDGET_SECONDS * COUNTDOWN_WORDS_PER_SECOND); // 1,280
// The clamp's ceiling, derived from the same figure: the target plus 2.5% of room, never a separate
// constant that can contradict it. At the measured 2.56 words/s the 480s floor needs 480 * 2.56 =
// 1,229 words, so a 1,312-word ceiling can always reach the floor - the old failure, where the cap
// sat below the floor and the clamp and the gate contradicted each other, cannot come back.
// The review hold switch (main, 2026-12-29): a file at the repo root. Present holds the first video
// private, absent is the normal scheduled path. No environment variable and no workflow input, so the
// gate cannot be flipped by a dispatch by accident and its removal is visible in the history.
export async function firstVideoReviewHold(rootDir = process.cwd()) {
  try {
    await fs.access(path.join(rootDir, "hold-private.flag"));
    return true;
  } catch {
    return false;
  }
}

export const COUNTDOWN_MAX_TOTAL_WORDS = Math.ceil(COUNTDOWN_TARGET_WORDS * 1.025); // 1,312

// The sizing gate that replaced the clamp (main, 2026-12-24). Two things are checked and both are
// refusals, because a script that has to be corrected after the fact was never written to the
// budget: the scene count must be the one asked for (run 51454108112 returned 26 of 32, which also
// scrambles the role mapping the minima are read from), and the total must sit at or under the
// ceiling. The error carries the numbers so the log says what the model did.
export function assertCountdownScriptSizing(scenes, { requestedScenes = 0, maxTotalWords = COUNTDOWN_MAX_TOTAL_WORDS } = {}) {
  const total = scenes.reduce((a, s) => a + wordCount(s.line), 0);
  const problems = [];
  if (requestedScenes && scenes.length !== requestedScenes) {
    problems.push(`${scenes.length} scene(s) returned against ${requestedScenes} requested`);
  }
  if (maxTotalWords && total > maxTotalWords) {
    problems.push(
      `${total} words against the ${maxTotalWords}-word ceiling, ${Math.max(1, Math.round((total / maxTotalWords - 1) * 100))}% over (${total - maxTotalWords} words over)`
    );
  }
  if (problems.length) {
    throw new Error(
      `Countdown script sizing failed: ${problems.join("; ")} - refusing at script stage before any clip is fetched, ` +
        `rather than trimming a script that was written for a different length (main, 2026-12-24).`
    );
  }
  return total;
}
export function clampLineToWords(line, maxWords) {
  const text = String(line || "").trim();
  if (wordCount(text) <= maxWords) return text;
  const sentences = text.match(/[^.!?]+[.!?]+["')\]]?|[^.!?]+$/g) || [text];
  const kept = [];
  let used = 0;
  for (const sentence of sentences) {
    const w = wordCount(sentence);
    if (used + w > maxWords) break;
    kept.push(sentence.trim());
    used += w;
  }
  if (kept.length) return kept.join(" ").trim();
  // NEVER CUT MID-SENTENCE (main, 2026-12-27). The old fallback here sliced at a word count and glued a
  // full stop on the end, which is how "with its intricate plot and memorable." and "forcing her to
  // navigate." reached the narration of run 52128768046: a narrator reading that sounds broken, and a
  // viewer who hears one broken sentence stops trusting the rest. An empty return means "this line
  // cannot be trimmed without becoming a fragment" and the clamp leaves the scene alone, so the call
  // stays over its ceiling, the repair is refused and the call retries.
  return "";
}

// The total ceiling decides whether trimming is warranted (main, 2026-12-13, reshaped 2026-12-27). A
// locally long line is left alone unless the full script is over budget. With the role table gone the
// per-scene target is the ceiling divided by the scene count: the longest scenes are trimmed toward
// it, in order, until the total fits. Nothing is dropped here - a missing entry is the fault this
// countdown exists to fix - and a script already inside its ceiling is returned untouched.
export function clampScenesToRoleMax(scenes, maxTotalWords = COUNTDOWN_MAX_TOTAL_WORDS) {
  const lengths = scenes.map((scene) => wordCount(scene.line));
  const before = lengths.reduce((total, count) => total + count, 0);
  if (before <= maxTotalWords) return { scenes, before, after: before, changed: 0 };

  // Each scene's room is the ceiling divided by the scene count. The longest scenes are trimmed toward
  // that room, in order, until the total fits (main, 2026-12-27).
  const room = Math.max(1, Math.floor(maxTotalWords / Math.max(1, scenes.length)));
  // THE REVEAL SURVIVES THE CLAMP (main, 2026-12-27). A scene that opens with "#<rank>. <Title>." keeps
  // that first sentence whatever the room is: the reveal is the one part of the entry the format exists
  // for, and a clamp that trims the head of a line deletes it. If honouring that leaves the call unable
  // to reach its ceiling, the caller's repair is refused and the call retries - a missing rank is worse
  // than a long entry.
  const protectedWords = (line) => {
    const text = String(line ?? "").trim();
    const match = text.match(/^#\d+\.\s+[^.!?]+[.!?]/);
    return match ? match[0].trim().split(/\s+/).filter(Boolean).length : 0;
  };
  const candidates = lengths.map((count, index) => ({ count, index, max: Math.max(room, protectedWords(scenes[index].line)) }))
    .filter(({ count, max }) => count > max)
    .sort((a, b) => b.count - a.count || a.index - b.index);
  const clamped = [...scenes];
  let remaining = before - maxTotalWords;
  let changed = 0;
  for (const { count, index, max } of candidates) {
    if (remaining === 0) break;
    const trim = Math.min(remaining, count - max);
    const keep = count - trim;
    const line = clampLineToWords(scenes[index].line, keep);
    // A trim that cannot stop at a sentence boundary leaves this scene alone: a fragment is worse than
    // an over-long entry, and leaving it keeps the call over its ceiling so the caller refuses and
    // retries (main, 2026-12-27).
    if (!line) continue;
    clamped[index] = { ...scenes[index], line };
    remaining -= count - wordCount(line);
    changed++;
  }
  // Nothing above a role maximum means nothing to clamp - and a call that is a few words over its
  // band's ceiling was then refused outright (main, 2026-12-26: run 51953376741 returned 124 words
  // against a 122 ceiling with every scene inside its role range, and the repair had no eligible
  // overage to cut). The second pass trims the longest scenes toward their role MINIMUMS, never
  // below them, so a small overshoot is repaired in place instead of costing the night. It only ever
  // shortens, and it never drops a scene.
  // Only a ROUNDING overage is repaired this way - at most one sentence (main's rule that a
  // residual global overage is left to the refusal still holds for a script that is genuinely long).
  // Run 51953376711 missed a 122-word ceiling by two words with every scene inside its role range;
  // that is a rounding fault, not a long script, and the alternative was losing the night over it.
  // ONE SENTENCE, NOT 5% (main, 2026-12-29). At a 112-word ceiling the old window was 5.6 words,
  // narrower than a single sentence, so a 9-word overage was unrepairable by construction while a
  // 5-word one was repaired - an accident of arithmetic, not a rule. A sentence runs 8-15 words, so
  // the window is now one sentence at minimum.
  const withinRounding = before - maxTotalWords <= Math.max(12, Math.round(maxTotalWords * 0.12));
  if (remaining > 0 && withinRounding) {
    const trimmable = lengths
      // The role table this pass was written against is gone from this function (see the note at the
      // top: the per-scene maximum is a fair share, not a role). Trimming toward a role minimum that
      // no longer exists threw ReferenceError: derivedRoles is not defined on every run that reached
      // this branch - runs 52635378961 and 52645727531 on 2026-12-30 both died here. The floor that
      // does exist is a scene's own protected reveal plus the shared scene minimum.
      .map((count, index) => ({ count, index, min: Math.max(MIN_SCENE_WORDS, protectedWords(scenes[index].line)) }))
      .filter(({ count, min }) => count > min)
      .sort((a, b) => b.count - a.count || a.index - b.index);
    for (const { count, index, min } of trimmable) {
      if (remaining === 0) break;
      const current = wordCount(clamped[index].line);
      const room = Math.max(0, current - min);
      if (room === 0) continue;
      const trim = Math.min(remaining, room);
      const keep = current - trim;
      const line = clampLineToWords(clamped[index].line, keep);
      if (!line) continue;
      clamped[index] = { ...clamped[index], line };
      remaining -= current - wordCount(line);
      changed++;
    }
  }
  return { scenes: clamped, before, after: maxTotalWords + remaining, changed };
}

// --- Scene drop: the lever that can still reach the ceiling (main, 2026-12-19) ---------------
// Role-max clamping can only recover words that sit ABOVE a role maximum. Run 50392902430
// expanded to 1,392 words, the clamp found 8 words of eligible overage, and the run refused at
// 1,384 against the 1,300 ceiling: a countdown that could have shipped did not. This drops whole
// scenes instead - one per show, the shorter of its "why"/"detail" lines, since the shortest line
// carries the least information - and never the intro, the outro or a show's reveal. It will not
// drop below the word floor the duration gate needs, so it cannot trade an over-long script for a
// short one, and it spends no model call. If the ceiling is still out of reach the caller refuses
// before a single clip is fetched, which leaves the slot free for a retry.
export function dropScenesToCeiling(
  scenes,
  maxTotalWords = COUNTDOWN_MAX_TOTAL_WORDS,
  floorWords = countdownFloorWords()
) {
  const total = scenes.reduce((sum, scene) => sum + wordCount(scene.line), 0);
  if (total <= maxTotalWords || scenes.length <= 3) {
    return { scenes, before: total, after: total, dropped: [] };
  }
  const perShow = Math.max(1, Math.round((scenes.length - 2) / COUNTDOWN_SHOWS));
  const drop = new Set();
  const dropped = [];
  let remaining = total;
  const candidatesFor = (show) => {
    const out = [];
    for (let slot = 1; slot < perShow; slot++) {
      const index = 1 + show * perShow + slot; // slot 0 is the show's reveal, never dropped
      if (index >= scenes.length - 1 || drop.has(index)) continue;
      out.push(index);
    }
    return out.sort((a, b) => wordCount(scenes[a].line) - wordCount(scenes[b].line) || a - b);
  };
  for (let show = 0; show < COUNTDOWN_SHOWS && remaining > maxTotalWords; show++) {
    const [victim] = candidatesFor(show);
    if (victim === undefined) continue;
    const size = wordCount(scenes[victim].line);
    if (remaining - size < floorWords) continue; // never trade over-length for under-length
    drop.add(victim);
    remaining -= size;
    dropped.push({
      kind: "scene",
      index: victim,
      role: assignSceneRoles(scenes).roles[victim].role,
      words: size,
      line: String(scenes[victim].line || "").slice(0, 80),
    });
  }
  let trimmedScenes = scenes.filter((_, index) => !drop.has(index));
  // The ceiling and the floor sit about 32 words apart, and a whole scene is usually wider than
  // that, so the last step is a word trim on the next least-content scene rather than a drop that
  // would fall through the floor into a short master.
  if (remaining > maxTotalWords) {
    const pool = [];
    for (let show = 0; show < COUNTDOWN_SHOWS; show++) pool.push(...candidatesFor(show));
    const victim = pool.sort((a, b) => wordCount(scenes[a].line) - wordCount(scenes[b].line) || a - b)[0];
    if (victim !== undefined) {
      const overage = remaining - maxTotalWords;
      const size = wordCount(scenes[victim].line);
      const keep = Math.max(1, size - overage);
      let line = clampLineToWords(scenes[victim].line, keep);
      if (wordCount(line) !== keep) {
        line = scenes[victim].line.trim().split(/\s+/).slice(0, keep).join(" ").replace(/[,;:]$/, "");
        if (!/[.!?]["')\]]?$/.test(line)) line += ".";
      }
      trimmedScenes = trimmedScenes.map((scene, index) =>
        scenes.indexOf(scene) === victim ? { ...scene, line } : scene
      );
      remaining = trimmedScenes.reduce((sum, scene) => sum + wordCount(scene.line), 0);
      dropped.push({
        kind: "trim",
        index: victim,
        role: assignSceneRoles(scenes).roles[victim].role,
        words: size - wordCount(line),
        line: String(line).slice(0, 80),
      });
    }
  }
  if (!dropped.length) return { scenes, before: total, after: total, dropped: [] };
  return { scenes: trimmedScenes, before: total, after: remaining, dropped };
}

// --- Word floor + one expansion call (main approved 2026-12-10) -------------------------------
// The first scheduled run (48422020127) got a 464-word script (about 21 words/scene) against a
// prompt asking for 25-75, which is only 233s of narration against the 480s invariant. The
// duration invariant only fires after every clip and voice line is built, so check words first.
// A trigger for the one expansion call, NOT a refusal (main, 2026-12-14): a script below this gets
// one chance to grow, then the run continues and the runtime is reported. At the measured 2.64
// words/s the 480s floor needs about 1,267 words, so 900 is deliberately well under it - it marks a
// script that is short enough to be worth one expansion call, not a script that cannot publish.
export const COUNTDOWN_MIN_TOTAL_WORDS = 900;
// Per-scene minimum words by role: 0 intro, last outro, then reveal (odd) / "why" (even) per show.
export function sceneRole(index, count) {
  if (index === 0) return { role: "intro" };
  if (index === count - 1) return { role: "outro" };
  // Which scene of its show this is. For a whole script the show count is fixed, so the scenes per
  // show fall out of the length; a per-call chunk is judged the same way.
  const perShow = Math.max(1, Math.round((count - 2) / COUNTDOWN_SHOWS));
  const within = (index - 1) % perShow;
  const role = COUNTDOWN_SHOW_SCENE_ROLES[Math.min(within, COUNTDOWN_SHOW_SCENE_ROLES.length - 1)];
  return { role };
}
// --- Roles from the scenes actually present (main, 2026-12-24) --------------------------------
// sceneRole() below assigns roles by position against a requested count, and that is what produced
// the broken countdown oVPdhHwxwQ4: the script returned 26 scenes against 32 requested, so every
// role after the shortfall was mapped against the wrong total, the guard protected lines that were
// never reveals, and the ceiling dropped the one scene that carried a real rank reveal. The video
// went out with eight entries and three numbers in it.
// A rank marker at the start of a line is the only evidence in the script itself of where an entry
// begins, so roles are read from that: everything before the first marker is the intro, each marker
// opens an entry, and within an entry the first scene is the reveal, the second the why, the rest
// detail. A script with no markers at all falls back to the positional mapping and says so, because
// guessing from position is what the fallback is for.
const RANK_MARKER = /^\s*(?:#\s*)?(\d{1,2})\s*[.):\-]|^\s*(?:at\s+|coming\s+in\s+at\s+)?number\s+(\d{1,2})\b|^\s*(\d{1,2})\s+[a-z]/i;

export function hasRankMarker(line) {
  return RANK_MARKER.test(String(line || ""));
}

export function assignSceneRoles(scenes) {
  const starts = [];
  scenes.forEach((s, i) => { if (hasRankMarker(s.line)) starts.push(i); });
  if (!starts.length) {
    return { roles: scenes.map((_, i) => sceneRole(i, scenes.length)), derived: false, entries: 0 };
  }
  const roles = new Array(scenes.length).fill(null);
  for (let i = 0; i < starts[0]; i++) roles[i] = { role: "intro" };
  starts.forEach((start, k) => {
    const end = k + 1 < starts.length ? starts[k + 1] : scenes.length;
    for (let i = start; i < end; i++) {
      const role = COUNTDOWN_SHOW_SCENE_ROLES[Math.min(i - start, COUNTDOWN_SHOW_SCENE_ROLES.length - 1)];
      roles[i] = { role };
    }
  });
  return { roles, derived: true, entries: starts.length };
}

export function findShortScenes(scenes) {
  const short = [];
  const { roles } = assignSceneRoles(scenes);
  const bounds = sceneBounds(scenes);
  scenes.forEach((s, i) => {
    const words = wordCount(s.line);
    if (words < bounds.min) short.push({ index: i, role: roles[i].role, words, min: bounds.min, max: bounds.max });
  });
  return short;
}
export function countdownNeedsExpansion(scenes, targetWords = 0) {
  const total = scenes.reduce((a, s) => a + wordCount(s.line), 0);
  // THE TRIGGER READS AGAINST THE TOTAL, NOT THE ROLE FLOORS (main, 2026-12-26). At a 1,068-word
  // target the ten-show role minima cannot all be met, so "some scene is under its role minimum" is
  // true on every run: run 52010444052 reported 28 of 32 scenes under minimum on a script that was
  // already publishable at 483.5s, and the expansion it triggered turned 1,026 words into 1,800.
  // A short scene only matters when the whole script sits under the number it is aiming at and
  // something has to grow to reach it. Threshold derived from this script's own scene count, so a
  // longer countdown is not judged against the old 22-scene number.
  const target = Number(targetWords) > 0
    ? Number(targetWords)
    : wordsForMasterSeconds(TARGET_MIN_SECONDS, scenes.length, fittedVoiceFor("af_heart"));
  return total < target;
}
export async function expandShortCountdownScenes({ scenes, shows, format, genre, monthName, year, maxTotalWords = 0 }) {
  const short = findShortScenes(scenes);
  // AN EXPANSION HAS A CEILING AT THE NUMBER IT IS EXPANDING TOWARD (main, 2026-12-26). Run
  // 52010444052 had a publishable 1,026-word script against a 1,068-word target, and this call added
  // 774 words in one go: 1,800 words, 31% over the ceiling, refused. An expansion that overshoots
  // what it is expanding toward is a rewrite with a different failure mode. The allowance is the
  // headroom to the target and nothing more; scenes that cannot grow inside it stay as they are.
  const beforeTotal = scenes.reduce((a, s) => a + wordCount(s.line), 0);
  const allowance = Number(maxTotalWords) > 0 ? Math.max(0, Number(maxTotalWords) - beforeTotal) : Infinity;
  const allowanceLine = Number.isFinite(allowance)
    ? `ALLOWANCE: the script is already ${beforeTotal} words and must not pass ${maxTotalWords}. You may add at most ${allowance} words in total ` +
      `across the scenes you rewrite - that is the whole budget, not a target to spend. A scene that cannot grow inside it stays as it is.\n\n`
    : "";
  const shortList = short.map((s) => `- Scene ${s.index + 1} (${s.role}): currently ${s.words} words, must be ${s.min}-${s.max} words`).join("\n");
  const showList = shows.map((s, i) => `#${shows.length - i}: "${s.name}" - verified summary: ${s.summary || "none"}`).join("\n");
  // Delta, not a full restatement. The first form asked for the COMPLETE script back and needed
  // more than the 3200-token ceiling: run 48681342544 returned completion_tokens=3200 and died on
  // "Unterminated string in JSON at position 15269", so the expansion never landed. Only the
  // rewritten scenes come back now, which is roughly half the output for the same result.
  const prompt =
    allowanceLine +
    `You are lengthening the narration of a faceless YouTube countdown video (${format.title(monthName, year, genre, shows.length)}). ` +
    `Return ONLY the scenes listed below, rewritten to their required length, as JSON {"updates":[{"index":<1-based scene number>,"line":"<narration>"}]}. ` +
    `Do not return scenes that are not listed, and return no other field: every other scene is kept exactly as it is.\n\n` +
    `SCENES TO LENGTHEN:\n${shortList || "(none individually, but the whole script is too short: lengthen the reveal and why scenes toward their upper range)"}\n\n` +
    `Facts must come ONLY from this verified data; never invent facts, dates, ratings, networks or plot claims:\n${showList}\n\n` +
    `Rules: never repeat a sentence or a 6+ word phrase across scenes; no markdown, no stage directions, no scene numbers inside the line; keep each scene about the show it already names; only the final scene may ask the viewer for anything.\n\n` +
    `CURRENT SCRIPT (context only - rewrite only the listed scenes):\n${JSON.stringify({ scenes: scenes.map((s, i) => ({ index: i + 1, role: assignSceneRoles(scenes).roles[i].role, line: s.line })) })}`;
  const schema = {
    type: "object",
    properties: { updates: { type: "array", minItems: 1, maxItems: scenes.length,
      items: { type: "object", properties: { index: { type: "integer" }, line: { type: "string" } }, required: ["index", "line"] } } },
    required: ["updates"],
  };
  const result = await runWorkersAi(SCRIPT_MODEL, { messages: [{ role: "user", content: prompt }], max_tokens: 4500, response_format: { type: "json_schema", json_schema: schema } });
  let out = result?.response;
  if (typeof out === "string") out = JSON.parse(out);
  const updates = Array.isArray(out?.updates) ? out.updates : Array.isArray(out) ? out : null;
  if (!updates || !updates.length) throw new Error("Countdown expansion returned no rewritten scenes");
  const merged = scenes.map((s) => ({ ...s }));
  let spent = 0;
  let applied = 0;
  let skippedForAllowance = 0;
  for (const update of updates) {
    const index = Number(update?.index) - 1;
    if (!Number.isInteger(index) || index < 0 || index >= merged.length) continue;
    const line = String(update.line || "").trim();
    if (!line) continue;
    const delta = wordCount(line) - wordCount(merged[index].line);
    // A rewrite that would take the script past its allowance is not applied. Keeping the original
    // line is the honest outcome: the script was inside its gate before the call.
    if (delta > 0 && spent + delta > allowance) { skippedForAllowance++; continue; }
    merged[index] = { ...merged[index], line };
    spent += delta;
    applied++;
  }
  if (Number.isFinite(allowance)) {
    console.log(
      `Countdown expansion merge: ${applied} scene(s) rewritten (+${spent} words), ${skippedForAllowance} skipped for the ${allowance}-word allowance.`
    );
  }
  if (!applied) {
    // Nothing could grow inside the allowance. That is not a failure: the script is what it was,
    // and the floor gate still judges it.
    console.warn(`Countdown expansion returned ${updates.length} rewrite(s) and none fitted the ${allowance}-word allowance; the script is unchanged.`);
    return scenes;
  }
  return merged;
}

// Subject-relevant stock queries from the show genres (relevance beats motion): tried by
// fetchStockClip (same native 1080p60 gate) before any generic scenery.
const GENRE_STOCK_QUERIES = {
  crime: ["detective investigation", "police car night", "city street at night"],
  drama: ["people talking in a living room", "city street at night", "window rain"],
  comedy: ["friends laughing", "people laughing at a party", "friends talking in a cafe"],
  thriller: ["dark corridor", "city street at night", "man walking in the rain"],
  "science-fiction": ["futuristic city", "space stars", "neon lights city"],
  fantasy: ["misty forest", "castle landscape", "mountain mist"],
  horror: ["dark corridor", "foggy forest night", "old house at night"],
  romance: ["couple walking", "sunset couple", "people at a cafe"],
  action: ["car chase", "city skyline", "helicopter city"],
  adventure: ["mountain hiking", "drone landscape", "ocean boat"],
  history: ["old library books", "historic building", "old city street"],
  war: ["soldiers silhouette", "smoke battlefield", "historic building"],
  mystery: ["foggy street night", "dark corridor", "detective investigation"],
  family: ["family at home", "children playing", "family dinner"],
};
export function genreStockQueries(shows, genre = null) {
  const names = [genre, ...shows.flatMap((s) => s.genres || [])].filter(Boolean).map((g) => String(g).toLowerCase());
  const counts = new Map();
  for (const n of names) if (GENRE_STOCK_QUERIES[n]) counts.set(n, (counts.get(n) || 0) + 1);
  const ordered = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([g]) => g);
  return [...new Set(ordered.flatMap((g) => GENRE_STOCK_QUERIES[g]).concat(["television screen", "living room evening"]))];
}

// Verbatim-repeat gate, same semantics as the main pipeline (repeatedSpokenSentences):
// later exact repeats (>= 12 words normalized) refuse the upload. The pre-build repair
// (repairRepeatedSentences) strips them first; this is the hard backstop.
export function repeatedSpokenSentences(scenes, { minWords = 12 } = {}) {
  const seen = new Map(), flags = [];
  for (const [sceneIndex, scene] of scenes.entries()) {
    for (const raw of String(scene.line || "").split(/(?<=[.!?])\s+/)) {
      const text = normalizeSpokenSentence(raw);
      if (text.split(" ").filter(Boolean).length < minWords) continue;
      if (seen.has(text)) flags.push({ sceneIndex, firstSceneIndex: seen.get(text) });
      else seen.set(text, sceneIndex);
    }
  }
  return flags;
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
  //
  // A MISSED SLOT STAGES TO THE NEXT FIXED SLOT (main, 2026-12-31). For part of one day this
  // published a missed countdown at now + 11 minutes instead, so a late run went out the same
  // evening. That override is deleted. The hour is moving to a morning slot, and with the override
  // in place every evening run would see a morning target that had already passed and fire it,
  // publishing at midnight on the night it ran - the opposite of what the morning slot is for.
  // A late run stages to the next slot; under a morning hour that is the next morning, which is what
  // "a few hours late, not a day late" means once the slot itself is in the morning.
  if (target.getTime() < now.getTime()) {
    const lateMin = Math.round((now.getTime() - target.getTime()) / 60000);
    const missed = target;
    target = new Date(target.getTime() + 24 * 60 * 60 * 1000);
    const msg = `PUBLISH SLOT MISSED: today's target ${missed.toISOString()} passed ${lateMin} min before upload finished (now ${now.toISOString()}, event ${process.env.GITHUB_EVENT_NAME || "unknown"}, workflow run started ${process.env.GITHUB_RUN_STARTED_AT || "unknown"}). Staging for ${target.toISOString()} instead of publishing off-slot.`;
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



async function main() {
  const now = new Date();
  // English every day (main, 2026-12-24). This lane never translated its script - voice.js still
  // writes source scripts in English - so following the day rotation meant a Spanish, Arabic or
  // Hindi piper voice reading English text, and those runs were held private for exactly that
  // reason. The rotation stays for lanes that do translate their scripts; this one stops pretending.
  // KOKORO_VOICE still pins the narrator, so a manual check or a repair run can hold a voice fixed.
  const rotationRun = Object.freeze({
    utcDate: now.toISOString().slice(0, 10),
    language: "en",
    voice: pickTodaysVoice(now, Number(CHANNEL_ID) - 1),
    narrationLanguage: "en",
    metadataLanguage: "en",
  });
  if (!rotationRun.voice) throw new Error(`No narration voice for ${rotationRun.language}; no upload.`);
  // A pinned voice is an explicit override of the daily rotation, not a rotation failure: say so in
  // the log so the next person reading it does not go looking for a broken picker (main, 2026-12-22).
  if (process.env.KOKORO_VOICE) {
    console.log(
      `Narrator PINNED to ${rotationRun.voice} by KOKORO_VOICE - the daily rotation is overridden for this run. ` +
        `The pin is a deliberate one-run override, not a rotation failure.`
    );
  }
  console.log(`Rotation run: ${rotationRun.utcDate} UTC, day language ${rotationRun.language}, narrator ${rotationRun.voice}, private hold ${rotationRequiresPrivate(rotationRun)}`);
  // Only a piper voice needs a model download; the countdown's narrator is Kokoro, so this is a
  // no-op guard rather than a step that always runs.
  if (String(rotationRun.voice || "").startsWith("piper:")) await ensurePiperVoiceForDay({ language: rotationRun.language });
  // Sized from the measured rate for THIS voice, not from a family baseline: af_nicole speaks at
  // 1.67 words/s and a 1,280-word script in that voice runs to 13 minutes (run 50930706040). An
  // unmeasured voice is sized at the lowest observed rate (runtime-budget.js), so the unknown case
  // lands short rather than long.
  let runtimeBudget = masterWordBudget(rotationRun.voice);
  // The entry count comes from the budget, before research and before any AI call (main,
  // 2026-12-24). This replaces the fixed ten-show format fit: a voice that cannot carry ten shows
  // can still carry six, and refusing the voice outright was the old answer.
  // The entry fit only decides how many shows the format can carry; the words come from the master
  // model below. It must therefore not subtract per-scene overhead from a rate that already contains
  // it (main, 2026-12-26): af_heart's stored 2.59 is the timeline average of run 50252179769 (1,686
  // words over 651.7s), which is 3.861 of speech plus 63 scenes x 3.42s of gap. Reading 2.59 as a
  // speech rate and taking 2.4s a scene off the budget again picked 7 shows, whose role maxima then
  // capped the script at 1,510 words - 469.8s at 23 scenes, under the 480 floor, on a voice whose real
  // rate would have carried 1,634. With overhead 0 the fit picks 9 shows and the cap stops biting.
  // The entry fit's number is the budget (main, 2026-12-26). Its 1,152 words over 23 scenes encodes
  // to 507.6s on the fitted model - inside the 1,080-to-1,443 band - and 24 Dec did not fail because
  // this number was wrong, it failed because the writer delivered 1,007 against it. Sizing stays here;
  // what changes is the writer, one call per show with its own band.
  // No entry-count derivation (main, 2026-12-27): ten shows is the format, the budget comes from the
  // seconds and the fitted voice, and the guard below asks the only question left - can a show band
  // still reach 80 words at this voice's rate.
  // A stored row is a measurement of a real run, so it wins outright; deriving over it would replace
  // am_liam's production 2.71 with an estimate and size the script long (main, 2026-12-25). Only a
  // voice with no row is derived, and the scene count and the rate are solved together over up to
  // three passes, because the rate depends on the scene count and the scene count depends on the rate.
  // The derived rate already carries the measured per-call overhead, so the fit is asked not to
  // subtract its own per-scene overhead as well - doing both counted the same cost twice and sized
  // every derived voice under the floor (am_fenrir came out at 423s against a 480s floor).
  const voiceFit = fittedVoiceFor(rotationRun.voice);
  // SAY IT AT THE START, NOT AT THE END (main, 2026-12-27). A dry run used to prove itself only after
  // every generation call, so watching a dry run meant watching six minutes of model calls to learn
  // whether the flag had been read at all. The gate is now visible in the first seconds of the log,
  // and a run that was asked to be dry and does not print this is a run to cancel on the spot.
  if (scriptOnlyRequested()) {
    console.log(
      "SCRIPT_ONLY: dry run - generation only. This run stops after the script, before any clip fetch, voice call, render or upload."
    );
  }

  if (!voiceFit) {
    throw new Error(
      `No fitted encode for narrator ${rotationRun.voice}: its rate and per-scene hold have never been ` +
        `measured against a finished master, so it cannot size a script. Fit it from a production encode first.`
    );
  }
  // TEN SHOWS, and it is the number the title already promises (main, 2026-12-26). The published cut
  // says ten series and contains eight, because entries #6 and #5 were never written - that is the
  // defect this re-cut exists to fix. Seven shows was never the target: it is a format that cannot
  // satisfy the title. Eleven would satisfy a 480s floor by breaking the promise the other way.
  //
  // At the writer's measured length - 100 words a show, from run 51949340920's 100 words over three
  // scenes - ten shows plus an intro and an outro is about 1,070 words over 32 scenes, which on the
  // fitted model is 1,070/2.59 + 32 x 2.73 = 500.5s: inside the 480-to-620 band without inflating
  // anything. The budget is therefore DERIVED from the fitted model at the format's scene count
  // rather than from a walked-down entry count, so the format decides the shape and the voice
  // decides the words.
  const formatScenes = COUNTDOWN_SHOWS * requiredScenesPerShow() + 2;
  const fittedWords = wordsForMasterSeconds(runtimeBudget.targetSeconds, formatScenes, voiceFit);
  // THE GUARD, AND IT IS ABOUT QUALITY (main, 2026-12-27). Feasibility is arithmetic now - the budget
  // derives the words, so any scene count fits any budget. What still matters is whether an entry is
  // still an entry at this voice's rate, and the test is whether a show's band reaches 80 words.
  let budgetModel = countdownBudgetModel({
    budgetSeconds: runtimeBudget.targetSeconds,
    shows: COUNTDOWN_SHOWS,
    perShow: requiredScenesPerShow(),
    fit: voiceFit,
  });
  const guard = showBandGuard(budgetModel);
  if (!guard.ok) {
    throw new Error(
      `Narrator ${rotationRun.voice} cannot carry the format: its ${voiceFit.wps} words/s gives a show a ` +
        `${guard.showBand.min}-${guard.showBand.max} word band (share ${guard.showShare}), ${guard.shortfall} words short of the ` +
        `${guard.minimum}-word floor for a three-scene entry. Refusing before research, clips or any AI call.`
    );
  }
  const fit = {
    entries: COUNTDOWN_SHOWS,
    scenes: formatScenes,
    speechWords: fittedWords,
    speechSeconds: runtimeBudget.targetSeconds - formatScenes * voiceFit.countdownHoldSeconds,
    fitted: true,
  };
  const scriptBudget = { ...runtimeBudget, targetWords: fit.speechWords };
  console.log(
    `Format: ${COUNTDOWN_SHOWS} shows x ${requiredScenesPerShow()} scenes + intro and outro = ${formatScenes} scenes; ` +
      `the fitted model wants ${fittedWords} words for a ${runtimeBudget.targetSeconds}s master.`
  );
  console.log(
    `Script budget ${scriptBudget.targetWords} words over ${fit.scenes} scenes at the fitted ${voiceFit.wps} words/s ` +
      `+ ${voiceFit.countdownHoldSeconds}s a scene projects ` +
      `${masterSecondsForWords(scriptBudget.targetWords, fit.scenes, voiceFit).toFixed(1)}s of master ` +
      `(floor ${TARGET_MIN_SECONDS}s, ceiling 620s).`
  );
  // THE WORD BOUNDS COME FROM THE GATE, NOT FROM THE TARGET (main, 2026-12-26). The ceiling used to
  // be 2.5% over the planning target - 1,095 words for a 1,068-word budget - and the ten-show format's
  // role minimums sum to 1,270, so the log printed two ceilings that could not both be satisfied
  // (run 51953376711). But 1,270 words at 32 scenes is 577s on the fitted model: inside the 480-620
  // gate. The script was never too long for the video; the word ceiling was too short for the script,
  // because it was derived from the 500s target rather than from the 620s maximum. Computed here from
  // the scene count, so a change of shape cannot leave a stale number behind.
  // Before the pool is drawn the format's own entry count is the show count; selectShows() may return
  // fewer when the pool is short, so the count is refreshed the moment the list exists. Reading
  // `shows` here directly threw "Cannot access 'shows' before initialization" on run 51955724289,
  // three minutes into the run.
  let gateShowCount = fit.entries;
  const gateScenes = () => countdownScenesForShows(gateShowCount);
  const wordCeilingForGate = () => wordsForMasterSeconds(COUNTDOWN_CEILING_SECONDS, gateScenes(), voiceFit);
  const wordFloorForGate = () => wordsForMasterSeconds(TARGET_MIN_SECONDS, gateScenes(), voiceFit);
  let maxTotalWords = wordCeilingForGate();
  const monthName = now.toLocaleString("en-US", { month: "long", timeZone: "UTC" });
  const year = now.getUTCFullYear();
  await fs.mkdir(BUILD_DIR, { recursive: true });

  const state = await loadState();
  const pinned = applyFormatPin(state, pickFormat(state));
  const format = pinned.format;
  console.log(
    pinned.pinned
      ? `Countdown format today: ${format.id} (PINNED for the title-format test, ${pinned.remaining} of ${state.formatPin.total ?? "?"} left)`
      : `Countdown format today: ${format.id}`
  );

  // 1) Research: verified current series data. No verified pool, no video - fail loudly.
  const pool = await researchSeries({ year });
  // The refusal boundary stays at 10, the count that was always considered too thin to build on.
  // The derived show count is larger than that, so a pool between the two builds a shorter countdown
  // and says so rather than turning a working run into a hard failure; selectShows logs the gap.
  if (pool.length < 10) {
    throw new Error(
      `Research returned only ${pool.length} verified series against the ${COUNTDOWN_SHOWS} the format needs - ` +
        `refusing to build a countdown on thin data.`
    );
  }
  console.log(
    `Format: ${fit.entries} shows, ${fit.scenes} scenes, ${fit.speechWords} words at ${voiceFit.wps} words/s ` +
      `+ ${voiceFit.countdownHoldSeconds}s a scene = ${masterSecondsForWords(fit.speechWords, fit.scenes, voiceFit).toFixed(1)}s of master ` +
      `(planning target ${runtimeBudget.targetSeconds}s); show band ${guard.showBand.min}-${guard.showBand.max} (share ${guard.showShare}); ` +
      `word bounds ${wordFloorForGate()}-${wordCeilingForGate()} from the ${TARGET_MIN_SECONDS}-${COUNTDOWN_CEILING_SECONDS}s gate.`
  );
  const { shows, genre } = selectShows(format, pool, state, fit.entries);
  gateShowCount = shows.length;
  console.log(`Selected shows: ${shows.map((s) => s.name).join(" | ")}`);
  // THE BUDGET AND EVERY BAND COME FROM THE ONE MODEL (main, 2026-12-27). The role minima are no
  // longer summed into a second budget here - that sum (1,235 words, 564s) is guidance for what a
  // scene contains and is not the number the writer is given. What this prints is the model: the
  // budget, each call's share and band, and the gate the finished script has to land inside.
  budgetModel = countdownBudgetModel({
    budgetSeconds: runtimeBudget.targetSeconds,
    shows: shows.length,
    perShow: requiredScenesPerShow(),
    fit: voiceFit,
  });
  console.log(
    `Scene budget: ${budgetModel.words} words over ${budgetModel.scenes} scenes at ${voiceFit.wps} words/s ` +
      `+ ${voiceFit.countdownHoldSeconds}s a scene = ${budgetModel.projectedSeconds.toFixed(1)}s of master ` +
      `(planning target ${runtimeBudget.targetSeconds}s); shares ${budgetModel.calls.map((c) => `${c.label} ${c.share}`).slice(0, 3).join(", ")} ... ` +
      `${budgetModel.calls.at(-1).label} ${budgetModel.calls.at(-1).share}; ` +
      `gate ${budgetModel.gate.minWords}-${budgetModel.gate.maxWords} words (${TARGET_MIN_SECONDS}-${COUNTDOWN_CEILING_SECONDS}s).`
  );
  const floorWordsHere = wordFloorForGate();
  if (scriptBudget.targetWords < floorWordsHere) {
    console.warn(
      `The ${TARGET_MIN_SECONDS}s floor needs ${floorWordsHere} words at this scene count, above the ${scriptBudget.targetWords}-word budget: ` +
        `the script has to land near its target, not at its minimums. The encoded-master gate still applies.`
    );
  }

  // 2) Script (Workers AI, JSON schema, quota fallback to the 8B model).
  let scenes = await generateCountdownScript({ format, shows, genre, monthName, year, runtimeBudget: scriptBudget, fit: voiceFit });
  // 2026-12-21 (main): the expansion call is NO LONGER gated on the run being public. Evidence:
  // four of the six runs that produced no video were localized runs whose masters came in short
  // (es 340.8s, ar 342.1s and 393.3s, fr 470.1s), and every one of them skipped this expansion
  // because it was held. The localized path was thin by construction, not by model behaviour, and
  // it is the path the rotation depends on. The script quality repair below stays gated for now so
  // the two can still be told apart.
  if (countdownNeedsExpansion(scenes, scriptBudget.targetWords)) {
    const before = scenes.reduce((a, s) => a + wordCount(s.line), 0);
    const shortScenes = findShortScenes(scenes);
    const headroom = Math.max(0, scriptBudget.targetWords - before);
    console.warn(
      `Countdown script is short (${before} words against the ${scriptBudget.targetWords}-word target, ${headroom} words of headroom, ` +
        `${shortScenes.length} scene(s) under their role minimum); one expansion call.`
    );
    try {
      scenes = await expandShortCountdownScenes({ scenes, shows, format, genre, monthName, year, maxTotalWords: scriptBudget.targetWords });
    } catch (err) {
      if (err?.quotaExhausted) throw err;
      throw new Error(`Countdown script too short (${before} words) and the one expansion call failed: ${err.message}`);
    }
    const after = scenes.reduce((a, s) => a + wordCount(s.line), 0);
    console.log(
      `Countdown expansion: ${before} -> ${after} words against a ${scriptBudget.targetWords}-word target ` +
        `(allowance ${headroom}); scenes still under minimum: ${findShortScenes(scenes).length}.`
    );
    const floorWordsHere = wordsForMasterSeconds(TARGET_MIN_SECONDS, scenes.length, fittedVoiceFor("af_heart"));
    if (after < floorWordsHere) {
      // Not fatal (main, 2026-12-14): a short script builds and publishes with the shortfall
      // logged, rather than failing before a single clip is fetched.
      console.warn(
        `Countdown script still short after one expansion: ${after} words against ~${floorWordsHere} needed for ` +
          `${TARGET_MIN_SECONDS}s at the measured rate (about ${Math.round(after / NARRATION_WORDS_PER_SECOND)}s of narration). Continuing to build.`
      );
    }
  }
  // Script quality repair (main, 2026-12-20): the same one bounded call the teaser path uses,
  // enforcing the per-scene word minimum on the countdown too. It runs only on a public (non-held)
  // run, the same cost rule the expansion call above follows - a localized private run is a test
  // and does not spend an extra call - and it runs BEFORE the ceiling clamp, so anything it adds
  // past the ceiling is trimmed by the unchanged clamp/drop logic below rather than by a new one.
  // STANDING CONDITION (main, 2026-12-20): this gate and the expansion call's gate exist only
  // because a held run is a private test that must not spend an extra AI call. The day the rotation
  // starts publishing for real instead of holding private, BOTH gates come off - otherwise the
  // translated channels would get systematically thinner scripts than the English ones and nobody
  // would notice for months. Remove both conditions together, never just one.
  let scriptRepairFailure = null;
  const scenesBeforeQualityRepair = scenes.map((scene) => ({ ...scene }));
  if (!rotationRequiresPrivate(rotationRun)) {
    try {
      const quality = await repairScriptQuality(scenes, {
        minWords: MIN_SCENE_WORDS,
        maxScenes: SCRIPT_REPAIR_MAX_SCENES,
        topic: `${monthName} ${year} series countdown`,
      });
      if (quality.failed) {
        // A repair that could not run at all is a run-reported failure (main, 2026-12-22), not a note:
        // the script ships un-repaired and the manifest entry says so.
        scriptRepairFailure = quality.failed;
        console.error(`SCRIPT REPAIR FAILED (countdown script unchanged): ${quality.failed}`);
      } else if (quality.accepted) {
        scenes = quality.scenes;
        console.log(
          `Script quality repair: rewrote ${quality.accepted}/${quality.offenders.length} offending scene(s); ` +
            `words ${quality.before.totalWords} -> ${quality.after.totalWords}, mean ${quality.before.mean.toFixed(1)} -> ${quality.after.mean.toFixed(1)}, ` +
            `min ${quality.before.min} -> ${quality.after.min}; repeats ${quality.repeatsBefore} -> ${quality.repeatsAfter}`
        );
      } else if (quality.offenders.length) {
        console.warn(`Script quality repair: ${quality.offenders.length} offending scene(s) found, none improved (${quality.rejected} refused) - keeping the script as it was.`);
      }
    } catch (err) {
      console.warn("Script quality repair failed (non-fatal, countdown script unchanged):", err.message);
    }
  }

  {
    const kept = restoreDroppedReveals(scenes, scenesBeforeQualityRepair, shows, shows.length);
    if (kept.restored) {
      console.warn(
        `Quality repair dropped ${kept.restored} leading rank reveal(s) - those scenes restored to their pre-repair line.`
      );
      scenes = kept.scenes;
    }
  }

  const repair = repairRepeatedSentences(scenes);
  if (repair.removedSentences || repair.removedScenes) {
    console.warn(`Repeat repair: removed ${repair.removedSentences} duplicate sentence(s), dropped ${repair.removedScenes} empty scene(s) before build.`);
    scenes = repair.scenes;
  }

  // THE SCRIPT ITSELF GOES INTO THE RUN ARTIFACT (main, 2026-12-30). Run 52808274167 was refused on
  // two dropped rank reveals and left no copy of the script it refused: the artifact carried build/qc/
  // and captions-status.json, the log carried per-call lines and repair summaries, and the prose
  // existed only in memory. Without it, one failure cannot be compared against the next. Written
  // before the rank check on purpose, so the script survives the very failure it explains, and
  // wrapped so a write problem can never become a new way for the run to fail.
  try {
    await fs.mkdir("build/qc", { recursive: true });
    await fs.writeFile(
      "build/qc/countdown-script.json",
      JSON.stringify(
        {
          writtenAt: new Date().toISOString(),
          runId: process.env.GITHUB_RUN_ID || null,
          shows: shows.map((show, index) => ({ rank: shows.length - index, name: show.name })),
          sceneCount: scenes.length,
          scenes,
        },
        null,
        2
      ) + "\n"
    );
    console.log("Final script written to build/qc/countdown-script.json for the run artifact.");
  } catch (err) {
    console.warn(`Could not write the final script to the run artifact: ${err.message}`);
  }

  // THE RANK CHECK RUNS ON THE FINAL SCRIPT, NOT ON A DRAFT (main, 2026-12-27). Every check upstream
  // scored an earlier version of the thing: the per-call check ran before the clamp repair, and the
  // clamp and the quality repair both rewrite scene one afterwards - the repair alone rewrote 15 of 29
  // scenes on run 52128768046. That run logged "1/1 rank reveal(s) intact" for all twelve calls and
  // shipped seven entries with no rank anywhere in the narration. So the score that counts is taken
  // here, on the exact scenes that become the voice, and a missing reveal fails the run before a clip
  // is fetched or a word is narrated.
  {
    const missing = missingRankReveals(scenes, shows, shows.length);
    const present = shows.length - missing.length;
    if (missing.length) {
      const names = missing
        .map((show) => `#${shows.length - shows.indexOf(show)} "${show.name}"`)
        .join(", ");
      console.error(`RANK REVEALS MISSING from the final script (${present}/${shows.length} present): ${names}`);
      await appendStepSummary(
        `- RANK REVEALS MISSING from the final script: ${present}/${shows.length} present. Missing: ${names}`
      );
      throw new Error(
        `the final script is missing ${missing.length} rank reveal(s): ${names}. ` +
          `A countdown whose ranks are not stated is not a countdown; failing before any clip is fetched.`
      );
    }
    console.log(`Rank reveals: ${present}/${shows.length} present in the final script (strict: "#<rank>. <title>").`);
    // OPENER CONCENTRATION, measured on the final script (main, 2026-12-29). The exact-repeat
    // counters cannot see the thing that makes these read as machine-made: on this lane's own
    // published script, 31 of 32 scenes had a distinct first four words and one exact repeat, while
    // 18 of 32 opened on "You'll", "As the" or "With its". This is a REPAIR TRIGGER, not a gate -
    // it logs the numbers and names the scenes' shared openers; nothing here can fail the run.
    const opener = openerRuleBreaches(scenes);
    const openerTop = opener.topFirst.map(([w, c]) => `"${w}" ${c}`).join(", ");
    const openerTopTwo = opener.topFirstTwo.map(([w, c]) => `"${w}" ${c}`).join(", ");
    console.log(
      `Opener concentration: max first word ${opener.maxFirst} (${openerTop}); max first two ${opener.maxFirstTwo} (${openerTopTwo}); ` +
        `consecutive same-first ${opener.consecutive}; rule ${OPENER_RULE.maxFirst}/${OPENER_RULE.maxFirstTwo}/${OPENER_RULE.consecutive}, ` +
        `loose ceiling ${OPENER_LOOSE_CEILING} -> ${opener.breaches.length ? `REPAIR WANTED (${opener.breaches.join("; ")})` : "within the rule"}.`
    );
    await appendStepSummary(
      `- Opener concentration: max first ${opener.maxFirst}, max first two ${opener.maxFirstTwo}, consecutive ${opener.consecutive}` +
        (opener.breaches.length ? ` - REPAIR WANTED (${opener.breaches.join("; ")})` : " - within the rule")
    );
    // THE REPAIR RUNS ONLY WHEN THE RULE IS BREACHED (main, 2026-12-29). One bounded call, opening
    // sentences only, rank reveals untouched. Anything under the loose ceiling is accepted as it is;
    // the run only fails when the repair moved the number not at all.
    if (opener.breaches.length) {
      const repaired = await repairOpenerConcentration(scenes);
      if (repaired.failed) {
        console.warn(`Opener repair skipped (non-fatal, script unchanged): ${repaired.failed}`);
        await appendStepSummary(`- Opener repair skipped: ${repaired.failed}`);
      } else {
        scenes = repaired.scenes;
        console.log(
          `Opener repair: rewrote ${repaired.changed} opening sentence(s); max first word ${repaired.before.maxFirst} -> ${repaired.after.maxFirst}, ` +
            `max first two ${repaired.before.maxFirstTwo} -> ${repaired.after.maxFirstTwo}, consecutive ${repaired.before.consecutive} -> ${repaired.after.consecutive} ` +
            `(loose ceiling ${OPENER_LOOSE_CEILING}).`
        );
        await appendStepSummary(
          `- Opener repair: ${repaired.changed} opening(s) rewritten; max first ${repaired.before.maxFirst} -> ${repaired.after.maxFirst}, ` +
            `max first two ${repaired.before.maxFirstTwo} -> ${repaired.after.maxFirstTwo}, consecutive ${repaired.before.consecutive} -> ${repaired.after.consecutive}`
        );
        if (repaired.changed === 0 || (repaired.after.maxFirst === repaired.before.maxFirst && repaired.after.maxFirstTwo === repaired.before.maxFirstTwo && repaired.after.consecutive === repaired.before.consecutive)) {
          throw new Error(
            `Opener concentration did not move at all: max first word ${repaired.before.maxFirst}, max first two ${repaired.before.maxFirstTwo}, ` +
              `consecutive ${repaired.before.consecutive} before and after the repair (${repaired.changed} opening(s) rewritten). ` +
              `The writer ignored a direct instruction, which is a different fault from a missed word count.`
          );
        }
      }
    }
    // THE REPEAT GATE (main, 2026-12-29): 30 on the new counter, which counts repeated PASSAGES.
    // The teaser's shipped script measures 18 and reads repetitive to the eye, so 30 is set to catch
    // only what a viewer would flinch at. Counted on the final script, after every repair.
    const repeatTotal = countScriptRepetition(scenes);
    console.log(`Repeats on the final script (passages + openings, new counter): ${repeatTotal} against a gate of ${COUNTDOWN_REPEAT_GATE}.`);
    if (repeatTotal > COUNTDOWN_REPEAT_GATE) {
      throw new Error(
        `The final script repeats itself ${repeatTotal} times against a gate of ${COUNTDOWN_REPEAT_GATE} ` +
          `(repeated passages of 6+ words plus repeated 4-word openings). Failing before any clip is fetched.`
      );
    }
  }
  // Sizing gate, not a clamp (main, 2026-12-24). Run 51454108112 was asked for 1,295 words, wrote
  // 2,095, was expanded to 2,701, repaired to 2,737, had 44% cut off by the clamp to 1,544 and then
  // lost five whole scenes to the ceiling - and published at 556s. What aired was not a script
  // written for its length; it was a script written at twice its length with the surplus removed by
  // a ceiling, and nobody chose which scenes went. The clamp is the symptom of a script that was
  // never sized, so the surplus is now a refusal: the run fails at script stage, before a clip is
  // fetched, and the slot stays free. A run that fails is a data point; a run that clamps is a video
  // with scenes missing that nobody will notice until a viewer does.
  // clampScenesToRoleMax and dropScenesToCeiling stay exported and unit-tested as the record of the
  // old build path, but the build path no longer calls either of them.
  // A REPAIR THAT CAN ONLY ADD IS THE BUG (main, 2027-01-02). The quality repair took a 1,269-word
  // script to 1,438 on run 53270391861, and the sizing gate then refused it at 1,383 against a 1,379
  // ceiling: four words, after a full generation and every repair had already been paid for. The
  // repairs exist to fix scenes, not to move the quantity the ceiling measures. So if the repaired
  // script is over the ceiling and the pre-repair script was inside it, the repairs are dropped and
  // the pre-repair script goes to the gate, with both counts named. The gate still refuses a script
  // the writer sized wrong; what it no longer sees is a script the repairs pushed over.
  {
    const wordsNow = scenes.reduce((a, s) => a + wordCount(s.line), 0);
    const wordsBeforeRepairs = scenesBeforeQualityRepair.reduce((a, s) => a + wordCount(s.line), 0);
    if (wordsNow > maxTotalWords && wordsBeforeRepairs <= maxTotalWords) {
      console.warn(
        `Repair overshoot: the repairs took the script from ${wordsBeforeRepairs} to ${wordsNow} words against the ` +
          `${maxTotalWords}-word ceiling (${wordsNow - maxTotalWords} over) - dropping the repairs and sending the ` +
          `pre-repair script to the sizing gate instead.`
      );
      await appendStepSummary(
        `- Repair overshoot dropped: ${wordsBeforeRepairs} -> ${wordsNow} words against a ${maxTotalWords} ceiling`
      );
      scenes = scenesBeforeQualityRepair.map((scene) => ({ ...scene }));
    } else if (wordsNow > maxTotalWords) {
      console.warn(
        `Repair overshoot with no room to drop: ${wordsBeforeRepairs} words before the repairs, ${wordsNow} after, ` +
          `both over the ${maxTotalWords}-word ceiling - the sizing gate refuses this script as written.`
      );
    }
  }
  const requestedScenes = countdownScenesForShows(shows.length);
  const totalWords = assertCountdownScriptSizing(scenes, { requestedScenes, maxTotalWords });
  logUsableWordBudget(totalWords, scriptBudget);
  // An under-sized script is refused HERE, on the same projection, rather than at the encoded master
  // (main, 2026-12-25). Run 51678337681 logged "projected voice 388.8s vs 500s" at this point and
  // then spent eighteen more minutes fetching clips, narrating, normalising and rendering before
  // refusing at 451.6s. Same evidence, eighteen minutes earlier, and the slot stays free for a retry.
  const scriptSizing = countdownScriptSizingProjection(totalWords, scenes.length, scriptBudget.wordsPerSecond, { fit: voiceFit });
  console.log(
    `Script sizing before build: ${totalWords} words over ${scenes.length} scenes projects ${scriptSizing.projectedMasterSeconds.toFixed(1)}s of master ` +
      `(${scriptSizing.projectedSpeechSeconds.toFixed(1)}s speech + ${scriptSizing.overheadSeconds.toFixed(1)}s scene overhead) against the ` +
      `${TARGET_MIN_SECONDS}s floor, which needs ${scriptSizing.floorWords} words here.`
  );
  if (scriptSizing.short) {
    throw new Error(
      `Countdown script too short at script stage: ${totalWords} words over ${scenes.length} scenes projects ` +
        `${scriptSizing.projectedMasterSeconds.toFixed(1)}s of master against the ${TARGET_MIN_SECONDS}s floor (${scriptSizing.floorWords} words needed ` +
        `at this scene count). Refusing before any clip is fetched instead of rendering and refusing at the encoded master. Nothing is uploaded.`
    );
  }

  console.log(`Script: ${scenes.length} scenes, ${totalWords} words.`);
  // Script-only dispatch (main, 2026-12-26): the cheapest honest measurement of the writer is one
  // generation, not a render. It stops here and prints the three numbers the budget is sized on -
  // counted words, voiced scene count, projected master - so a prompt or band change can be checked
  // in minutes instead of a night.
  if (scriptOnlyRequested()) {
    await appendStepSummary(
      `SCRIPT_ONLY: words=${totalWords} scenes=${scenes.length} projected_master=${scriptSizing.projectedMasterSeconds.toFixed(1)}s ` +
        `floor_words=${scriptSizing.floorWords} voice=${rotationRun.voice}`
    );
    console.log(
      `SCRIPT_ONLY: words=${totalWords} scenes=${scenes.length} fitted_rate=${voiceFit.wps} hold=${voiceFit.countdownHoldSeconds}s ` +
        `projected_master=${scriptSizing.projectedMasterSeconds.toFixed(1)}s floor_words=${scriptSizing.floorWords} ` +
        `band_scenes=${fit.scenes} voice=${rotationRun.voice}`
    );
    return;
  }

  // 3) Build scenes: stock clip + narration + burned captions, same render path as the
  // main pipeline (1080p60 output is enforced inside render.js).
  const narratorVoice = rotationRun.voice;
  // THE OUTRO'S VOICE, named rather than noticed (main, 2026-12-31). Run 50 said "We are subscribing
  // now for more countdowns" and run 51 said "I am subscribing to this channel for more countdowns" -
  // the same fault in two wordings, so it is the prompt that was wrong and it is now explicit. This
  // does NOT block: a faintly odd last sentence is not worth losing the day's video over, and main
  // ruled on exactly that trade. It prints and it lands in the run summary so the next prompt change
  // has a number behind it.
  {
    const outro = scenes[scenes.length - 1];
    const problem = outro ? outroVoiceProblem(outro.line) : null;
    if (problem) {
      const line = `OUTRO VOICE: ${problem}. Line: "${outro.line}"`;
      console.warn(line);
      await appendStepSummary(`- ${line}`);
    }
  }

  // THE FOUR DEFECTS AS A GATE (main, 2026-12-31). Applied to the text that will be SPOKEN, after the
  // one shaping path has run, so this fires only if that path breaks - which is the only way "hash
  // ten" or "2026 to 05 to13" can come back. It runs before any voice is synthesized: failing here
  // costs a script, not a 40-minute encode.
  {
    const defects = [];
    for (const [index, scene] of scenes.entries()) {
      for (const reason of speechDefects(toSpeechText(scene.line))) {
        defects.push(`scene ${index + 1}: ${reason}`);
      }
    }
    if (defects.length) {
      throw new Error(
        `Spoken text still carries a defect after the speech form: ${defects.slice(0, 6).join("; ")}. ` +
          `Refusing to voice it: the shaping path is broken, not the script.`
      );
    }
    console.log(`SPEECH GATE: ${scenes.length} scenes clean - no ISO date, no timecode, no hash in the spoken text.`);
  }

  const captionStyle = pickTodaysCaptionStyle(now, Number(CHANNEL_ID) - 1);
  const recentlyUsedIds = await loadUsedClipIds();
  const avoidIds = new Set(recentlyUsedIds);
  const newlyUsedIds = [];
  const built = [];
  const stockSubjectQueries = genreStockQueries(shows, genre);
  for (const [index, scene] of scenes.entries()) {
    const clipPath = path.join(BUILD_DIR, `clip_${index}.mp4`);
    const voicePath = path.join(BUILD_DIR, `voice_${index}.mp3`);
    const outPath = path.join(BUILD_DIR, `scene_${index}.mp4`);
    const keyword = scene.visual || "television screen dark room";
    const { id: clipId } = await fetchStockClip(keyword, clipPath, { index, avoidIds, subjectKeywords: stockSubjectQueries, fallbackKeywords: ["watching tv", "television"] });
    avoidIds.add(clipId);
    newlyUsedIds.push(clipId);
    let usableVoicePath = null;
    let duration = MIN_SCENE_SECONDS;
    let voiceSeconds = 0;
    try {
      await synthesizeVoice(scene.line, voicePath, narratorVoice);
      const voiceDuration = await probeDuration(voicePath);
      voiceSeconds = voiceDuration;
      duration = Math.min(MAX_SCENE_SECONDS, Math.max(MIN_SCENE_SECONDS, voiceDuration + PADDING_SECONDS));
      usableVoicePath = voicePath;
    } catch (e) {
      console.warn(`Voice synthesis failed for scene ${index}, falling back to captions-only:`, e.message);
      const words = wordCount(scene.line);
      duration = Math.min(MAX_SCENE_SECONDS, Math.max(MIN_SCENE_SECONDS, words / 2.3 + PADDING_SECONDS));
    }
    // Refuse degenerate narration before it reaches a rendered scene (main, 2026-12-22). Deliberately
    // OUTSIDE the try above: the catch there is the captions-only fallback for a synthesis failure,
    // and a guard failure must fail the run rather than quietly become a silent scene.
    if (usableVoicePath) {
      await assertSaneAudioFile(usableVoicePath, { label: "scene narration", voice: narratorVoice, scene: index });
    }
    const sceneCaptionStyle = captionStyleForScene(captionStyle, index);
    const builtScene = await buildScene({ clipPath, duration, text: scene.line, outPath, voicePath: usableVoicePath, captionStyle: sceneCaptionStyle });
    built.push({ ...scene, duration, voiceSeconds, outPath: builtScene.outPath, clipPath, voicePath: usableVoicePath });
  }

  // A MEASURED NARRATION LINE (main, 2026-12-26): run 51883270101 published without one, so the log
  // could not say whether the rate or the hold had moved. Words over voiced seconds is the rate the
  // encode actually used, and it is what the fitted model is checked against.
  {
    const voicedScenes = built.filter((b) => b.voicePath).length;
    const voicedSeconds = built.reduce((a, b) => a + (Number(b.voiceSeconds) || 0), 0);
    const measuredRate = voicedSeconds > 0 ? totalWords / voicedSeconds : 0;
    console.log(
      `MEASURED NARRATION: words=${totalWords} voiced_scenes=${voicedScenes} voiced_seconds=${voicedSeconds.toFixed(1)} ` +
        `measured_rate=${measuredRate.toFixed(3)} words/s voice=${narratorVoice} fitted_rate=${voiceFit.wps} ` +
        `hold=${voiceFit.countdownHoldSeconds}s`
    );
  }

  // 4) Hard gates before assembly: verbatim repeats refuse the upload; duration invariant.
  const repeats = repeatedSpokenSentences(built);
  if (repeats.length) {
    throw new Error(`Countdown narration repeats ${repeats.length} verbatim sentence(s); refusing upload. Pairs: ${JSON.stringify(repeats.slice(0, 8))}`);
  }
  let totalSeconds = built.reduce((a, b) => a + b.duration, 0);
  if (totalSeconds < TARGET_MIN_SECONDS) {
    console.warn(`DURATION SHORTFALL (scene estimate): ${Math.round(totalSeconds)}s against ${TARGET_MIN_SECONDS}s. The encoded master decides.`);
  } else {
    console.log(`Duration floor met: ${Math.round(totalSeconds)}s against ${TARGET_MIN_SECONDS}s.`);
  }
  const voicelessCount = built.filter((b) => !b.voicePath).length;
  if (exceedsVoicelessThreshold(voicelessCount, built.length)) {
    throw new Error(`Voice synthesis failed for ${voicelessCount}/${built.length} scenes - holding the video PRIVATE.`);
  }
  console.log(`Total runtime ~${Math.round(totalSeconds / 60)} min (${built.length} scenes).`);

  // THE END CARD AND ITS HOLD (main, 2026-12-31). The held countdown ran out of entry #1 into silence
  // and stopped: no card, no hold, nothing to tell a viewer the video had ended rather than broken.
  // The outro was already its own script call and its own scenes; what was missing was a segment after
  // the last word. This is that segment - the last shot held with a card on it for END_CARD_SECONDS,
  // which is above the three seconds main asked for and cheap enough (4s) not to threaten the ceiling.
  //
  // It is built OUTSIDE `built` on purpose. `built` is the narration accounting: the voiceless gate
  // counts it, the repeat check reads it, and the six-numbers line measures the fitted model against
  // it. A deliberately silent card belongs to none of those, and putting it in would make the model
  // line blame the voice for a segment that never had a voice.
  const endCardPath = path.join(BUILD_DIR, "scene_end_card.mp4");
  const endCardClip = built[built.length - 1]?.clipPath;
  if (!endCardClip) {
    throw new Error("No built scene to hold for the end card - refusing to assemble a countdown with no ending.");
  }
  assertEndCardFitsOneChunk();
  const endCard = await buildScene({
    clipPath: endCardClip,
    duration: END_CARD_SECONDS,
    text: END_CARD_TEXT,
    outPath: endCardPath,
    voicePath: null,
    captionStyle,
  });
  console.log(`END CARD: ${END_CARD_SECONDS}s hold after the last word, card "${END_CARD_TEXT}".`);

  // 5) Assemble: concat, QC stills, loudness, music bed, final master (main pipeline order).
  const listFile = path.join(BUILD_DIR, "concat.txt");
  const finalPath = path.join(BUILD_DIR, "final.mp4");
  await concatScenes([...built.map((b) => b.outPath), endCard.outPath], listFile, finalPath);
  try {
    await extractQcStills({ videoPath: finalPath, outDir: path.join(BUILD_DIR, "qc"), count: 5 });
  } catch (e) {
    console.warn("QC still extraction failed (non-fatal):", e.message);
  }
  let uploadPath = finalPath;
  try {
    const normalizedPath = path.join(BUILD_DIR, "final_normalized.mp4");
    await normalizeLoudness({ videoPath: uploadPath, outPath: normalizedPath });
    uploadPath = normalizedPath;
  } catch (e) {
    console.warn("Loudness normalization failed, uploading un-normalized audio:", e.message);
  }
  let musicTrack = null;
  const recentMusicTitles = await loadUsedMusicTitles();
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
  const finalMasterPath = path.join(BUILD_DIR, "final_mastered.mp4");
  await normalizeLoudness({ videoPath: uploadPath, outPath: finalMasterPath });
  uploadPath = finalMasterPath;

  // The duration invariant, asserted on the assembled master itself rather than only on the sum of
  // the per-scene estimates, and before the upload call. A video that fails here is never uploaded.
  // Same rule as the teaser path (main, 2026-12-20): a master that encoded a few seconds short is
  // extended by holding the last shot, then the unchanged floor gate decides.
  let masterSeconds = await probeDuration(finalMasterPath);
  // Same cap as the teaser path (main, 2026-12-22): a held last shot may close a small gap, never
  // manufacture a third of the runtime. Run 51013129000 added 154.07s of frozen frame to clear the
  // floor; a shortfall that size is a script that is too short, and the run should fail and say so.
  const MAX_EXTENSION_SECONDS = Math.min(15, TARGET_MIN_SECONDS * 0.05);
  if (masterSeconds < TARGET_MIN_SECONDS) {
    const deficit = TARGET_MIN_SECONDS - masterSeconds;
    if (deficit > MAX_EXTENSION_SECONDS) {
      throw new Error(
        `Encoded countdown master is ${masterSeconds.toFixed(1)}s, ${deficit.toFixed(1)}s under the ${TARGET_MIN_SECONDS}s floor - ` +
          `more than the ${MAX_EXTENSION_SECONDS.toFixed(1)}s a held last shot may cover. Refusing to publish: a shortfall this ` +
          `large is a script that is too short, and holding a still frame for ${deficit.toFixed(0)}s would meet the floor without ` +
          `making a video.`
      );
    }
    console.warn(
      `Encoded countdown master is ${masterSeconds.toFixed(1)}s, ${deficit.toFixed(3)}s under the ${TARGET_MIN_SECONDS}s floor - ` +
        `holding the last shot for ${deficit.toFixed(1)}s (cap ${MAX_EXTENSION_SECONDS.toFixed(1)}s) and re-encoding.`
    );
    try {
      const extendedPath = path.join(BUILD_DIR, "final_mastered_extended.mp4");
      const extension = await extendMasterToSeconds({ videoPath: finalMasterPath, outPath: extendedPath, targetSeconds: TARGET_MIN_SECONDS });
      if (extension.extended) {
        uploadPath = extendedPath;
        masterSeconds = extension.seconds;
        console.log(`Extended countdown master: ${masterSeconds.toFixed(1)}s after adding ${extension.added.toFixed(2)}s.`);
      }
    } catch (e) {
      console.warn(`Countdown master extension failed; the unchanged floor gate decides: ${e.message}`);
    }
  }
  masterSeconds = await requireLongFormMaster(uploadPath, "upload");
  console.log(`Assembled master: ${masterSeconds.toFixed(1)}s against the ${TARGET_MIN_SECONDS}s floor.`);
  // The runtime actually being published, on the encoded file rather than the scene sum (main,
  // 2026-12-14, asked for this number on every run).
  console.log(
    `ENCODED MASTER RUNTIME: ${masterSeconds.toFixed(1)}s (${(masterSeconds / 60).toFixed(2)} min) against the ${TARGET_MIN_SECONDS}s floor`
  );

  // The frames are taken HERE, while build/ still holds the master (main, 2027-01-02): the run clears
  // build/ after the upload, so a workflow step running later found no master on run 53253686178.
  try {
    const qc = await extractQcFrames({
      videoPath: uploadPath,
      seconds: masterSeconds,
      outRoot: path.join(BUILD_DIR, "qc", "frames"),
    });
    console.log(`QC frames: ${qc.opening} opening + ${qc.ending} ending in build/qc/frames/.`);
  } catch (e) {
    console.warn(`QC frame extraction failed (not a publish gate): ${e.message}`);
  }


  // SIX NUMBERS ON EVERY ENCODE (main, 2026-12-26). One line, the same shape on both workflows, so
  // the fitted model can be tested against a third, fourth and fifth encode instead of argued about:
  // words, voiced scenes, the summed voice-file seconds, the encoded master, the model's prediction
  // and the per-scene overhead the difference implies. It PRINTS AND WARNS, IT DOES NOT BLOCK: a
  // model that under-predicts goes long and long is safe under the 620s ceiling, so blocking on a 5%
  // model error would refuse runs that would have published fine. The only pass/fail on duration
  // stays the encoded master against the floor and the ceiling. It becomes blocking only when two
  // consecutive encodes of one shape land inside 5s, because then the constants are settled.
  {
    const voicedScenes = built.filter((b) => b.voicePath).length;
    const voiceSecondsSum = built.reduce((a, b) => a + (Number(b.voiceSeconds) || 0), 0);
    // The model is fitted on VOICED scenes (the 23 in run 51678337681 were the voiced ones), so the
    // prediction is evaluated at the count the encode actually contains, not the script's.
    const modelScenes = voicedScenes || scenes.length;
    const modelSeconds = masterSecondsForWords(totalWords, modelScenes, voiceFit);
    const impliedOverhead = modelScenes > 0
      ? (masterSeconds - totalWords / voiceFit.wps) / modelScenes
      : 0;
    const modelError = masterSeconds - modelSeconds;
    const within5s = Math.abs(modelError) <= 5;
    const line =
      `ENCODE SIX NUMBERS: words=${totalWords} voiced_scenes=${voicedScenes} ` +
      `voice_seconds=${voiceSecondsSum.toFixed(1)} encoded_master=${masterSeconds.toFixed(1)}s ` +
      `model_seconds=${modelSeconds.toFixed(1)}s implied_overhead_per_scene=${impliedOverhead.toFixed(2)}s ` +
      `model_error=${modelError.toFixed(1)}s within_5s=${within5s} voice=${voiceFit.wps}wps hold=${voiceFit.countdownHoldSeconds}s`;
    console.log(line);
    await appendStepSummary(`- ${line}`);
    if (!within5s) {
      const warning = `MODEL WARNING (not a failure): the encode is ${modelError.toFixed(1)}s from the fitted model. ` +
        `A model that under-predicts goes long, and long is safe under the ceiling - this line is a measurement for the next fit, not a verdict.`;
      console.warn(warning);
      await appendStepSummary(`- ${warning}`);
    }
  }
  // Seconds ceiling (main, 2026-12-22). Words were always a proxy for runtime and run 50930706040
  // proved the proxy can miss by 60%: 1,342 words, a 508s projection, an 812s master, published.
  // Seconds are the only unit the viewer experiences, so the ceiling is seconds: warn above 540s and
  // REFUSE the publish above 620s, whatever the word count said. This runs on the encoded master,
  // after the floor logic, so nothing can be too short AND nothing can be far too long.
  if (masterSeconds > COUNTDOWN_CEILING_WARN_SECONDS) {
    const line =
      `COUNTDOWN RUNTIME ${masterSeconds > COUNTDOWN_CEILING_SECONDS ? "CEILING EXCEEDED" : "CEILING WARNING"}: ` +
      `encoded master is ${masterSeconds.toFixed(1)}s against a ${COUNTDOWN_BUDGET_SECONDS}s budget ` +
      `(warn ${COUNTDOWN_CEILING_WARN_SECONDS}s, hard stop ${COUNTDOWN_CEILING_SECONDS}s).`;
    if (masterSeconds > COUNTDOWN_CEILING_SECONDS) {
      throw new Error(
        `${line} Refusing to publish: the word-based budget said this was in range and the encoded ` +
          `master is ${(masterSeconds / COUNTDOWN_BUDGET_SECONDS).toFixed(2)}x the budget. ` +
          `Nothing is uploaded. Fix the script length or the budget, not this gate.`
      );
    }
    console.warn(line);
  }

  // 6) Title, description, tags, localizations.
  const enTitle = format.title(monthName, year, genre, shows.length);
  const rankedList = shows
    .map((s, i) => `#${shows.length - i} ${s.name} - ${s.network || "streaming"}${s.rating ? ` (rating ${s.rating})` : ""}`)
    .join("\n");
  const enDescription =
    `${format.title(monthName, year, genre, shows.length)} - a faceless countdown built from current public data.\n\n` +
    `${rankedList}\n\n` +
    `Rankings and metadata verified against Wikipedia and TVMaze on ${now.toISOString().slice(0, 10)}. ` +
    `No copyrighted clips or posters are used in this video - all footage is licensed stock.\n\n` +
    `#BestSeries #Top${shows.length} #WhatToWatch #${year}`;
  const tags = ["best series " + year, `top ${shows.length} series`, "what to watch", "countdown", "streaming", ...shows.map((s) => s.name)];
  const localizations = {};
  for (const lang of VIDEO_LANGS) {
    const ytLang = YT_LOCALE_MAP[lang] ?? lang;
    try {
      const t = await translateMeta(enTitle, enDescription.slice(0, 2000), lang);
      localizations[ytLang] = { title: t.title, description: t.description };
    } catch (e) {
      console.warn(`Translation failed for ${lang}, skipping:`, e.message);
    }
  }

  // 7) Thumbnail (owner: "pay attention to the thumbnail"): bold format title top, huge
  // yellow rank callout bottom, over a mood-matched Unsplash still. Falls back to a Pexels
  // frame grab if Unsplash fails; a thumbnail failure never blocks the run (YouTube auto-thumb).
  let thumbPath = null;
  let attributionSuffix = "";
  try {
    const photoPath = path.join(BUILD_DIR, "thumb_src.jpg");
    const photo = await fetchUnsplashPhoto(format.thumbKeyword, photoPath, 0);
    if (photo) attributionSuffix = `\n\n${unsplashAttributionLine(photo)}`;
    thumbPath = await generateThumbnail({
      imagePath: photoPath,
      outPath: path.join(BUILD_DIR, "thumbnail.jpg"),
      titleText: enTitle,
      numberText: format.number(shows.length),
    });
    console.log("Thumbnail generated:", thumbPath);
  } catch (e) {
    console.warn("Thumbnail generation failed, YouTube auto-thumbnail will be used:", e.message);
  }

  // 8) Upload PRIVATE, then thumbnail + playlist while private.
  try {
    await tagVideoMetadata({ videoPath: uploadPath, title: enTitle, comment: enDescription, keywords: tags.join(", ") });
  } catch (e) {
    console.warn("Video metadata tagging failed, uploading untagged:", e.message);
  }
  const uploaded = await uploadVideo({
    rotationRun,
    videoPath: uploadPath,
    title: enTitle,
    description: enDescription + attributionSuffix,
    tags,
    localizations,
    categoryId: "24", // Entertainment
    privacyStatus: "private",
  });
  console.log(`Uploaded (private, not yet public): https://youtube.com/watch?v=${uploaded.id}`);
  if (thumbPath) {
    try {
      await tagThumbnailMetadata({ imagePath: thumbPath, title: enTitle, keywords: tags });
      await uploadThumbnail({ videoId: uploaded.id, imagePath: thumbPath });
    } catch (e) {
      console.warn("Thumbnail upload failed, publishing with YouTube's auto-generated thumbnail instead:", e.message);
    }
  }
  try {
    const playlistsPath = path.resolve("playlists-3.json");
    let playlists = {};
    try { playlists = JSON.parse(await fs.readFile(playlistsPath, "utf8")); } catch { /* first run */ }
    if (!playlists.countdown) {
      const pl = await createPlaylist({ title: "Best Series Countdown", description: enDescription.slice(0, 300), localizations: {} });
      playlists.countdown = pl.id;
      await fs.writeFile(playlistsPath, JSON.stringify(playlists, null, 2) + "\n");
      console.log(`Created countdown playlist: https://youtube.com/playlist?list=${pl.id}`);
    }
    await addVideoToPlaylist({ playlistId: playlists.countdown, videoId: uploaded.id });
    console.log(`Added to playlist: https://youtube.com/playlist?list=${playlists.countdown}`);
  } catch (e) {
    console.warn("Playlist step failed, continuing:", e.message);
  }

  // 9) Captions. English is the publication gate (missing en = hold private, fail loudly).
  // Translated tracks go through translateCaptionsLocal (Argos + the mitigation ladder);
  // missing translations record caption debt: the video still schedules (owner 2026-11-10)
  // and the run fails loudly afterwards.
  const enLines = built.map((b) => b.line);
  let englishCaptionOk = false;
  const captionStatus = {};
  try {
    const enSrtPath = path.join(BUILD_DIR, "captions_en.srt");
    await fs.writeFile(enSrtPath, buildSrt(built, enLines));
    await uploadCaptionTrack({ videoId: uploaded.id, language: "en", srtPath: enSrtPath, name: "English" });
    englishCaptionOk = true;
    captionStatus.en = "ok";
  } catch (e) {
    captionStatus.en = `failed: ${e.message}`;
    console.error("English caption track failed:", e.message);
  }
  for (const lang of VIDEO_LANGS) {
    const ytLang = YT_LOCALE_MAP[lang] ?? lang;
    try {
      const translated = await translateCaptionsLocal(enLines, lang);
      const srtPath = path.join(BUILD_DIR, `captions_${lang}.srt`);
      await fs.writeFile(srtPath, buildSrt(built, translated));
      await uploadCaptionTrack({ videoId: uploaded.id, language: ytLang, srtPath, name: lang });
      captionStatus[lang] = "ok";
      console.log(`Caption track ${lang}: uploaded.`);
    } catch (e) {
      captionStatus[lang] = `failed: ${e.message}`;
      console.warn(`Caption track ${lang} failed (recorded as debt):`, e.message);
    }
  }
  try {
    await assertVideoExistsForRecord({ videoId: uploaded.id });
    await fs.writeFile("captions-status.json", JSON.stringify({
      videoId: uploaded.id,
      engine: "argos-local",
      generatedAt: new Date().toISOString(),
      expectedLanguages: VIDEO_LANGS,
      allLanguagesPresent: englishCaptionOk && VIDEO_LANGS.every((l) => captionStatus[l] === "ok"),
      englishCaptionOk,
      shortVideoId: null,
      shortCaptionStatus: {},
      status: captionStatus,
    }, null, 2) + "\n");
  } catch (e) {
    console.warn("Could not write captions-status.json:", e.message);
  }

  // 10) Publish gate + schedule (owner rules unchanged).
  if (!englishCaptionOk) {
    throw new Error("Caption publication gate: missing the English caption track. Held PRIVATE with no publishAt.");
  }
  const missingCaptions = VIDEO_LANGS.filter((l) => captionStatus[l] !== "ok");
  if (missingCaptions.length) {
    console.error(
      `Caption debt (recorded, non-blocking): main missing [${missingCaptions.join(", ")}]. ` +
      `Recorded in captions-status.json for separate repair; this run still fails loudly so the debt stays visible.`
    );
    process.exitCode = 1;
  }
  const claimedPublishSlots = (state.videos || []).map((v) => v.publishAt).filter(Boolean);
  const publishAt = computeScheduledPublishAt(Date.now(), claimedPublishSlots);
  // FIRST VIDEO FROM THIS LANE IS WATCHED BEFORE IT IS SCHEDULED (main, 2026-12-29). This lane has
  // never once produced a video end to end, so the first one that does publishes private with no
  // publishAt and is looked at before anyone else sees it. The switch is a file at the repo root:
  // present means hold, absent means normal. Deleting it is the whole of turning the gate off, and
  // that is deliberate - it takes an explicit commit to send this lane back to scheduling on its own.
  const reviewHold = await firstVideoReviewHold();
  if (rotationRequiresPrivate(rotationRun)) {
    console.log(`Rotation review hold: ${uploaded.id}; private, no publishAt. Not cleared for review.`);
    return;
  }
  // The review hold does NOT return here (main, 2026-12-29): the run carries on to the Short so both
  // outputs can be watched, because the Short is its own output with its own failure modes. What the
  // hold does is skip every scheduling step and every state write, so a held run cannot advance the
  // rotation, claim a publish slot, or leave a publishAt behind for the next run to collide with.
  if (reviewHold) {
    console.log(
      `FIRST-VIDEO REVIEW HOLD: ${uploaded.id} is private with no publishAt (main, 2026-12-29). ` +
        `This lane has never produced a video, so the first one is watched before it is scheduled. ` +
        `Link: https://youtu.be/${uploaded.id}`
    );
    await appendStepSummary(`- FIRST-VIDEO REVIEW HOLD: long video private, no publishAt, https://youtu.be/${uploaded.id}`);
  }
  let confirmedPublishAt = null;
  if (!reviewHold) {
    const publishResult = await publishVideo({
      rotationRun,
      videoPath: uploadPath,
      videoId: uploaded.id,
      publishAt,
      allowImmediate: !publishAt,
      claimedSlots: claimedPublishSlots,
    });
    // Record what YouTube actually confirmed, not the selector's original target: youtube.js may have
    // moved the write to a later slot, and a state file that disagrees with YouTube makes the next
    // run's collision check wrong.
    confirmedPublishAt = publishResult?.publishAt || null;
    if (!confirmedPublishAt) {
      throw new Error(`YouTube did not confirm a schedule for ${uploaded.id}; refusing to record an unconfirmed publish time.`);
    }
    // Read the state back from YouTube before anything is recorded (main, 2026-12-24). On 22 December
    // run 17 recorded published_at 16:00Z for a video that was private with no publishAt and never
    // went public; every gate had checked our own call rather than the result.
    await assertPublishStuck({ videoId: uploaded.id, expectPublishAt: confirmedPublishAt });
  }

  // 10b) The Short beside the long video (main, 2026-12-24). Channel 3 has published long videos
  // with no Short since 9 December, so this closes a product gap, not just test plumbing.
  //
  // Deliberately LAST and deliberately non-fatal: the long video is already uploaded, captioned and
  // scheduled by the time this runs, so a Short that fails (quota, ffmpeg, upload rejection) costs
  // a Short and never the day's video. It also spends the channel's remaining quota, which is why
  // it goes after the captions rather than before them.
  let shortVideoId = null;
  try {
    const shortPath = path.join(BUILD_DIR, "short_vertical.mp4");
    await makeVerticalCut({ input: uploadPath, output: shortPath, seconds: 55, timeoutMs: 8 * 60_000 });
    await assertShortExport(shortPath, { expectedSeconds: 55 });
    const shortUpload = await uploadVideo({
      rotationRun,
      videoKind: "short",
      videoPath: shortPath,
      title: shortTitleFrom(enTitle),
      description: `${enDescription.slice(0, 400)}\n\n#Shorts`,
      tags,
      categoryId: "24",
      privacyStatus: "private",
    });
    shortVideoId = shortUpload.id;
    console.log(`Short uploaded (private): https://youtube.com/watch?v=${shortVideoId}`);
    if (confirmedPublishAt) {
      await publishVideo({
        rotationRun,
        videoKind: "short",
        videoPath: shortPath,
        videoId: shortVideoId,
        publishAt: confirmedPublishAt,
        allowImmediate: false,
        lockPublishAt: true,
      });
      console.log(`Short scheduled with the long video at ${confirmedPublishAt}`);
    } else {
      console.log(`Short held private with the long video (review hold): https://youtube.com/watch?v=${shortVideoId}`);
    }
  } catch (e) {
    shortVideoId = null;
    console.warn(
      `SHORT_SKIPPED: no Short today (${e.message}). The long video is unaffected - ` +
        (reviewHold ? `it is private with no publishAt under the review hold.` : `it is already scheduled.`)
    );
  }

  if (reviewHold) {
    const shortLine = shortVideoId ? `https://youtube.com/watch?v=${shortVideoId}` : "none";
    await appendStepSummary(
      `- FIRST-VIDEO REVIEW HOLD: long https://youtu.be/${uploaded.id}, Short ${shortLine}; both private, nothing scheduled, state untouched.`
    );
    console.log(
      `FIRST-VIDEO REVIEW HOLD complete: long https://youtu.be/${uploaded.id}, Short ${shortLine}. ` +
        `Both private and unscheduled; countdown state untouched.`
    );
    return;
  }

  // 11) State + manifest (committed/pushed by the workflow).
  // Whether this master only passed because the encode was repaired, carried into the record
  // (main, 2026-12-26): a repair-dependent pass that looks identical to a clean one hides the signal
  // that the encoder is wrong at source. Recorded, not backfilled - an older entry says nothing.
  const outputQuality = getLastOutputQuality();
  await appendVideoEntry({
    video_id: uploaded.id,
    short_video_id: shortVideoId,
    book_slug: "series-countdown",
    repaired: outputQuality.repaired === true,
    repair_reason: outputQuality.repairReason || null,
    page_url: null,
    title: enTitle,
    description: enDescription.slice(0, 500),
    thumbnail_url: null,
    duration_seconds: Math.round(totalSeconds),
    published_at: confirmedPublishAt,
    // Which track the video actually carries, recorded at publish time (main, 2026-12-22). The music
    // history file only knows that a title was used recently, not which video used it, which made
    // "what music is in that video?" unanswerable after the fact.
    script_repair_failed: scriptRepairFailure,
    music_track: musicTrack?.title || null,
    music_attribution: musicTrack ? attributionLine(musicTrack) : null,
  });
  state.usedSeries.push(...shows.map((s) => s.name));
  state.lastFormatIds.push(format.id);
  state.videos.unshift({ videoId: uploaded.id, title: enTitle, format: format.id, publishAt: confirmedPublishAt, shows: shows.map((s) => s.name) });
  state.videos = state.videos.slice(0, 60);
  // The format pin is consumed by a published run only (see applyFormatPin).
  if (pinned.pinned && state.formatPin) {
    state.formatPin.remaining = Math.max(0, state.formatPin.remaining - 1);
    if (state.formatPin.remaining === 0) {
      console.log(`Title-format test: pin cleared after this run (${format.id} was the last pinned one).`);
      delete state.formatPin;
    } else {
      console.log(`Title-format test: ${state.formatPin.remaining} pinned run(s) left.`);
    }
  }
  await fs.writeFile(STATE_PATH, JSON.stringify(state, null, 2) + "\n");

  await saveUsedClipIds([...recentlyUsedIds, ...newlyUsedIds]);
  logAiUsageSummary();
  console.log("Done.");
}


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

// Guarded so unit tests can import the pure helpers without starting a build.
if (process.argv[1] && process.argv[1].endsWith("countdown-video.js")) {
  main().catch(async (err) => {
    console.error(err);
    // Make a failed day visible without reading logs: GitHub annotation + run summary page.
    // Reporting only - no pipeline behaviour changes, the run still fails with exit code 1.
    try {
      const msg = String(err?.message || err).split("\n")[0].slice(0, 300);
      // 4006 AND 3036 ARE DIFFERENT FAILURES (main, 2026-12-27). One message used to cover both and it
      // told the reader the allowance was spent and would reset at 00:00Z - false for 4006, which is
      // Cloudflare's carry-over defect and outlives midnight by about a day. The other lane read that
      // line this morning and planned around a reset that was not coming.
      const quotaKind = classifyQuota(429, String(err?.message || err));
      const reason =
        quotaKind === "carry_over"
          ? "Cloudflare's carry-over block (429/4006) is on the account. This is NOT the daily allocation and it does NOT reset at 00:00Z: it clears roughly 24 hours after the usage that caused it, and the hourly Workers AI probe dispatches the entry when it lifts. No video was uploaded."
          : quotaKind === "daily"
            ? "Cloudflare Workers AI daily allocation (3036) is spent; it resets at 00:00Z. Do not retry before then. No video was uploaded."
            : "The run failed before finishing. Check the step log for the full error.";
      console.log(`::error title=Series Countdown failed::${reason} (${msg})`);
      if (process.env.GITHUB_STEP_SUMMARY) {
        await fs.appendFile(
          process.env.GITHUB_STEP_SUMMARY,
          `## Series Countdown (channel 3) FAILED\n\n- Reason: ${reason}\n- First error line: \`${msg}\`\n- Failed at: ${new Date().toISOString()}\n`
        );
      }
    } catch { /* summary is best-effort */ }
    process.exitCode = 1;
  }).finally(recordNeuronSpend);
}
