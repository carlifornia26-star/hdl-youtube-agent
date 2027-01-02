import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import os from "node:os";
import fs from "node:fs/promises";
import { exiftool } from "exiftool-vendored";

const execFileAsync = promisify(execFile);
const MAX_BUFFER = 64 * 1024 * 1024; // 64MB

// Linux caps a single argv entry at 128KB (MAX_ARG_STRLEN); over that, exec fails with E2BIG and no
// useful message. Run 49098375507 died that way on 2026-12-13 after the countdown script came back
// seven times too long. Filter graphs are the only arguments that can grow with content, so they are
// moved into a script file when they get large, and anything else that large is refused by name.
export const MAX_SPAWN_ARG_CHARS = 100_000;

export async function prepareSpawnArgs(cmd, args, tmpDir = os.tmpdir()) {
  const out = [...args];
  for (let i = 0; i < out.length; i++) {
    const a = String(out[i]);
    if (a.length <= MAX_SPAWN_ARG_CHARS) continue;
    const flag = out[i - 1];
    if (flag === "-filter_complex" || flag === "-vf" || flag === "-filter_script") {
      const scriptFlag = flag === "-filter_complex" ? "-filter_complex_script" : "-filter_script:v";
      const file = path.join(tmpDir, `hdl-filter-${process.pid}-${i}.txt`);
      await fs.writeFile(file, a);
      out[i - 1] = scriptFlag;
      out[i] = file;
      console.warn(`spawn arg guard: ${a.length}-char filter graph written to ${scriptFlag} file instead of argv`);
      continue;
    }
    throw new Error(
      `spawn arg guard: argument ${i} to ${cmd} is ${a.length} chars, over the ${MAX_SPAWN_ARG_CHARS} cap - refusing to spawn rather than fail with E2BIG`
    );
  }
  return out;
}

async function run(cmd, args) {
  return execFileAsync(cmd, await prepareSpawnArgs(cmd, args), { maxBuffer: MAX_BUFFER });
}

export async function probeDuration(filePath) {
  const { stdout } = await run("ffprobe", [
    "-v", "error",
    "-show_entries", "format=duration",
    "-of", "default=noprint_wrappers=1:nokey=1",
    filePath,
  ]);
  return parseFloat(stdout.trim());
}

// Hold the last frame and pad the audio so a master that encoded a few seconds short still meets
// the floor, instead of losing the slot. Main's instruction, 2026-12-20: "extend rather than
// refuse... add a closing scene or hold the last shot, re-encode, and only refuse if it is still
// short after that". The gate itself is unchanged - this only runs when the encoded master is
// under it, and requireLongFormMaster still decides afterwards.
export async function extendMasterToSeconds({ videoPath, outPath, targetSeconds }) {
  const current = await probeDuration(videoPath);
  const deficit = targetSeconds - current;
  if (!Number.isFinite(deficit) || deficit <= 0) return { extended: false, seconds: current, deficit: 0, added: 0 };
  const hold = deficit + 0.25; // the re-encode can round against us by a frame
  await run("ffmpeg", [
    "-y", "-i", videoPath,
    "-vf", `tpad=stop_mode=clone:stop_duration=${hold.toFixed(3)}`,
    "-af", `apad=pad_dur=${hold.toFixed(3)}`,
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart",
    outPath,
  ]);
  const after = await probeDuration(outPath);
  return { extended: true, seconds: after, deficit, added: hold };
}

async function hasAudioStream(filePath) {
  try {
    const { stdout } = await run("ffprobe", [
      "-v", "error",
      "-select_streams", "a",
      "-show_entries", "stream=index",
      "-of", "csv=p=0",
      filePath,
    ]);
    return stdout.trim().length > 0;
  } catch {
    return false;
  }
}

const OUTPUT_FPS = 60;

// Owner minimum, 2026-11-25: measured streams, never a frame-rate label alone.
export async function assertVideoQuality(filePath, { source = false, orientation = null } = {}) {
  const { stdout } = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,r_frame_rate,avg_frame_rate", "-of", "json", filePath]);
  const v = JSON.parse(stdout).streams?.[0];
  const rate = (s) => { const [n,d=1] = String(s).split("/").map(Number); return d > 0 ? n/d : NaN; };
  const acceptedRate = (n) => Number.isFinite(n) && (n >= 60 || (source && Math.abs(n - 60000/1001) < 0.00001));
  const fps = rate(v?.avg_frame_rate);
  const nominal = rate(v?.r_frame_rate);
  if (!v || !acceptedRate(fps) || !acceptedRate(nominal)) throw new Error(`Video quality gate: ${filePath} requires measured >=60 fps (got avg_frame_rate=${v ? v.avg_frame_rate : "no-video-stream"} -> ${fps}, r_frame_rate=${v ? v.r_frame_rate : "n/a"} -> ${nominal}, source=${source})`);
  const w = orientation === "vertical" ? 1080 : orientation === "landscape" ? 1920 : null;
  const h = orientation === "vertical" ? 1920 : orientation === "landscape" ? 1080 : null;
  if (w ? (v.width < w || v.height < h) : (Math.min(v.width,v.height) < 1080 || Math.max(v.width,v.height) < 1920)) throw new Error(`Video quality gate: ${filePath} insufficient source/output dimensions (got ${v.width}x${v.height}, source=${source}, orientation=${orientation})`);
  // The evidence line (main, 2026-12-22): dimensions and BOTH frame-rate fields, tagged with the run
  // that produced it, so a gate claim can be checked against a specific run rather than remembered.
  console.log(JSON.stringify({qualityGate:"1080p60",runId:process.env.GITHUB_RUN_ID||null,filePath,source,width:v.width,height:v.height,fps,nominal,repaired:false}));
  return v;
}

// Output-side guarantee for the owner's 2026-11-25 minimum (measured 1080p60+ on upload).
// Scenes are already built CFR 60 and every later pass is stream-copy, so a final file that
// still measures under 60 fps is a mux/timebase artifact, not an editorial choice. Instead of
// failing the whole day's upload at the upload gate, re-encode the video stream once to exact
// CFR 60 (audio stream-copied) and re-probe. If the re-encode still does not measure >=60, the
// gate throws with the measured values, unchanged. Sources keep their separate native-60 /
// native-59.94-class rules in assertVideoQuality - this never touches source acceptance.
// The repair is part of the encode path, not a rescue (main, 2026-12-26). On 26 Dec the master failed
// its first probe at 59.9798 fps and only the repair pass made it compliant, which means the run
// published on a recovery that happened to fire. The sequence is now the normal one - measure, and
// if short repair once and re-measure, refusing only when the repaired file still measures short -
// and every outcome is recorded, because a repair-dependent pass that looks identical to a clean one
// in the manifest hides the signal that matters: if most masters need the repair, the encoder is
// wrong at source, and if one in ten does, the repair is doing its job. That question cannot be
// asked of a record that says nothing.
let LAST_OUTPUT_QUALITY = { repaired: false, repairReason: null, filePath: null, at: null };

export function getLastOutputQuality() {
  return { ...LAST_OUTPUT_QUALITY };
}

export async function ensureOutputQuality(filePath, { orientation = null } = {}) {
  try {
    await assertVideoQuality(filePath, { orientation });
    LAST_OUTPUT_QUALITY = { repaired: false, repairReason: null, filePath, at: new Date().toISOString() };
    console.log(JSON.stringify({qualityGate:"1080p60",runId:process.env.GITHUB_RUN_ID||null,filePath,repaired:false,repairReason:null}));
    return filePath;
  } catch (firstError) {
    LAST_OUTPUT_QUALITY = { repaired: true, repairReason: firstError.message, filePath, at: new Date().toISOString() };
    console.warn(JSON.stringify({finalOutputRepair:true,runId:process.env.GITHUB_RUN_ID||null,filePath,reason:firstError.message}));
    const tmpPath = filePath.replace(/(\.[^./]+)$/, "-fpsrepair$1");
    try {
      await run("ffmpeg", ["-y", "-i", filePath, "-map", "0:v", "-map", "0:a?", "-r", String(OUTPUT_FPS), "-fps_mode", "cfr", "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-c:a", "copy", tmpPath]);
      await fs.rename(tmpPath, filePath);
    } finally { await fs.rm(tmpPath, { force: true }); }
    await assertVideoQuality(filePath, { orientation });
    console.log(JSON.stringify({finalOutputRepair:"recovered",runId:process.env.GITHUB_RUN_ID||null,filePath,repaired:true,repairReason:LAST_OUTPUT_QUALITY.repairReason}));
    return filePath;
  }
}

const OUTPUT_SAMPLE_RATE = 44100;
const OUTPUT_CHANNELS = 2;

// MrBeast-style burned-in captions: the line is chopped into short word-chunks that pop up
// one after another in sync with reading pace, alternating white/yellow.
// fontfile points at DejaVu Bold, preinstalled on GitHub's ubuntu-latest runners
// (fonts-dejavu-core). If a runner is missing it: `apt-get install -y fonts-dejavu-core`
// in the workflow, or drop the `fontfile=` clause to fall back to ffmpeg's default font.
const CAPTION_FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf";
const POP_IN_SECONDS = 0.08;

// Rotates the burned-caption LOOK day to day — same reasoning as FORMAT_POOL in cf-ai.js:
// captions are the single most visually dominant, most-of-the-runtime element in every video,
// so a fixed caption style is one of the strongest "every video looks identical" signals a
// reviewer (human or automated) can spot at a glance, independent of the actual footage.
// Own independent day-of-year cycle (4 styles) so it drifts against the script-format pool
// (5) and voice pool (11) instead of always landing on the same combination.
// wordsPerChunk changes the pop-in rhythm/pacing; colors is the alternating chunk-color
// sequence; yFrac is the vertical caption position as a fraction of frame height.
// All styles now sit in the lower third of the frame (yFrac 0.80-0.90) instead of mid-screen —
// mid-screen captions were sitting right on top of the stock footage's main subject, blocking
// the exact visual the caption was supposed to reinforce. Kept 4 distinct yFrac values so the
// styles still look visually different from each other, just all low rather than 3 of the 4
// being centered.
export const CAPTION_STYLE_POOL = [
  { id: "classic-pop", label: "Classic Pop (low, white/yellow, 3-word)", wordsPerChunk: 3, colors: ["white", "yellow"], yFrac: 0.82 },
  { id: "punchy-duo", label: "Punchy Duo (low, white/cyan, 2-word)", wordsPerChunk: 2, colors: ["white", "cyan"], yFrac: 0.84 },
  { id: "lower-third", label: "Lower Third (lowest, white/yellow, 3-word)", wordsPerChunk: 3, colors: ["white", "yellow"], yFrac: 0.88 },
  { id: "wide-orange", label: "Wide Orange (low, white/orange, 4-word)", wordsPerChunk: 4, colors: ["white", "orange"], yFrac: 0.8 },
];

export function pickTodaysCaptionStyle(date = new Date(), channelOffset = 0) {
  const start = new Date(date.getFullYear(), 0, 0);
  const dayOfYear = Math.floor((date - start) / 86400000);
  return CAPTION_STYLE_POOL[(dayOfYear + channelOffset) % CAPTION_STYLE_POOL.length];
}

// Keep an editorial look for a short sequence of scenes, then shift the caption
// rhythm and position. Switching every scene feels as mechanical as never
// switching; these beats last four scenes and are reproducible across retries.
// A video's initial look remains the day's selected style. No extra API calls.
export function captionStyleForScene(baseStyle, sceneIndex) {
  if (!Number.isInteger(sceneIndex) || sceneIndex < 0) throw new Error("Invalid scene index");
  const baseIndex = CAPTION_STYLE_POOL.findIndex((style) => style.id === baseStyle?.id);
  if (baseIndex < 0) throw new Error("Unknown caption style");
  const beat = Math.floor(sceneIndex / 4);
  return CAPTION_STYLE_POOL[(baseIndex + beat) % CAPTION_STYLE_POOL.length];
}

function escapeDrawtext(str) {
  return str
    .replace(/\\/g, "\\\\")
    .replace(/:/g, "\\:")
    .replace(/,/g, "\\,")
    .replace(/'/g, "\u2019");
}

// Finds when speech actually starts and stops inside a narration file (leading/trailing silence
// trimmed) so burned-in words can be timed to the real voice instead of the whole scene length.
// Falls back to null (caller then uses the old whole-scene estimate) if ffmpeg can't tell.
export async function probeSpeechWindow(voicePath) {
  if (!voicePath) return null;
  try {
    const total = await probeDuration(voicePath);
    const r = await execFileAsync("ffmpeg", ["-hide_banner", "-nostats", "-i", voicePath, "-af", "silencedetect=noise=-38dB:d=0.08", "-f", "null", "-"], { maxBuffer: MAX_BUFFER });
    const log = String(r.stderr || "");
    let start = 0;
    let end = total;
    const first = log.match(/silence_start: (-?[\d.]+)[\s\S]*?silence_end: ([\d.]+)/);
    if (first && parseFloat(first[1]) <= 0.05) start = parseFloat(first[2]);
    const starts = [...log.matchAll(/silence_start: (-?[\d.]+)/g)].map((m) => parseFloat(m[1]));
    const ends = [...log.matchAll(/silence_end: ([\d.]+)/g)].map((m) => parseFloat(m[1]));
    if (starts.length > ends.length) end = Math.max(start + 0.2, starts[starts.length - 1]);
    if (!(end - start > 0.3) || !isFinite(start) || !isFinite(end)) return null;
    return { start: Math.max(0, start), end: Math.min(total, end) };
  } catch {
    return null;
  }
}

// Word weight ~ spoken length: letters/digits (a proxy for syllables), plus a pause allowance
// after commas, sentence ends and dashes. Real word timestamps would need forced alignment;
// this weighting tracks speech much more closely than giving every word the same time.
function wordWeight(word) {
  const letters = word.replace(/[^\p{L}\p{N}]/gu, "").length;
  let w = 1.5 + letters;
  if (/[.!?]["')\]]*$/.test(word)) w += 5;
  else if (/[,;:\u2014\u2013]["')\]]*$/.test(word) || /--$/.test(word)) w += 2.5;
  return w;
}

function buildCaptionChunks(text, duration, style, speech = null) {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const groups = [];
  for (let i = 0; i < words.length; i += style.wordsPerChunk) groups.push(words.slice(i, i + style.wordsPerChunk));
  const t0 = speech ? speech.start : 0;
  const t1 = speech ? Math.min(duration, speech.end) : duration;
  const weights = groups.map((g) => g.reduce((a, w) => a + wordWeight(w), 0));
  const totalW = weights.reduce((a, b) => a + b, 0);
  let t = t0;
  return groups.map((g, i) => {
    const isFirst = i === 0;
    const isLast = i === groups.length - 1;
    // First chunk shows from scene start (so the screen is never empty); last holds to scene end.
    const start = isFirst ? 0 : t;
    const next = isLast ? duration : t + (weights[i] / totalW) * (t1 - t0);
    const end = next;
    t = next;
    return { text: g.join(" ").toUpperCase(), start, end, color: style.colors[i % style.colors.length] };
  });
}

// Ambient bed level when a voice track is mixed in underneath it — low enough to not
// compete with narration, high enough that the stock clip doesn't feel muted.
const AMBIENT_DUCK_VOLUME = 0.12;

// Landscape (main video) vs vertical (Shorts, 9:16) output dimensions and caption sizing.
// Bumped from 720p to full 1080p (Ch. 25's recommended minimum) — fontsize scaled up 1.5x
// (720->1080 ratio) so burned captions keep the same visual proportion on the larger frame
// rather than looking small relative to it.
const DIMENSIONS = {
  landscape: { w: 1920, h: 1080, fontsize: 96 },
  vertical: { w: 1080, h: 1920, fontsize: 78 },
};

export function frameAlignedDuration(seconds, fps = OUTPUT_FPS) {
  const s = Number(seconds);
  if (!Number.isFinite(s) || s <= 0) return seconds;
  return Math.max(1, Math.ceil(s * fps - 1e-9)) / fps;
}

export async function buildScene({ clipPath, duration, text, outPath, voicePath, orientation = "landscape", captionStyle = CAPTION_STYLE_POOL[0] }) {
  duration = frameAlignedDuration(duration);
  await assertVideoQuality(clipPath, { source: true, orientation });
  const dim = DIMENSIONS[orientation] || DIMENSIONS.landscape;
  const captionY = `h*${captionStyle.yFrac}`;
  const clipHasAudio = await hasAudioStream(clipPath);
  const hasVoice = Boolean(voicePath);

  const inputs = ["-stream_loop", "-1", "-i", clipPath];
  if (hasVoice) {
    inputs.push("-i", voicePath);
  } else if (!clipHasAudio) {
    inputs.push("-f", "lavfi", "-i", `anullsrc=channel_layout=stereo:sample_rate=${OUTPUT_SAMPLE_RATE}`);
  }

  // Audio graph, built as part of the same -filter_complex as the caption drawtext chain below:
  //  - voice + clip audio: duck the clip's ambient sound and mix the narration on top
  //  - voice, silent clip: narration is the only audio
  //  - no voice, clip has audio: pass the clip's own audio through unchanged (old behavior)
  //  - no voice, silent clip: silence (old behavior)
  let audioFilter = null;
  let audioMap;
  if (hasVoice && clipHasAudio) {
    audioFilter = `[0:a]volume=${AMBIENT_DUCK_VOLUME}[amb];[1:a]volume=1.0[voice];[amb][voice]amix=inputs=2:duration=first:normalize=0[a]`;
    audioMap = ["-map", "[a]"];
  } else if (hasVoice) {
    // apad: the clip has no ambient bed, so once the voice clip ends there's nothing to fill
    // the padding buffer with — pad it with silence rather than let -shortest cut the scene
    // short right at the last word.
    audioFilter = `[1:a]volume=1.0,apad[a]`;
    audioMap = ["-map", "[a]"];
  } else if (clipHasAudio) {
    audioMap = ["-map", "0:a"];
  } else {
    audioMap = ["-map", "1:a"];
  }

  const chunks = buildCaptionChunks(text, duration, captionStyle, await probeSpeechWindow(voicePath));
  const captionFilters = chunks
    .map(({ text: chunkText, start, end, color }) => {
      const safe = escapeDrawtext(chunkText);
      const fittedFontsize = Math.min(dim.fontsize, Math.floor(dim.w * 0.88 / Math.max(1, chunkText.length * 0.68)));
      const s = start.toFixed(3);
      const fadeEnd = Math.min(start + POP_IN_SECONDS, end).toFixed(3);
      return (
        `drawtext=fontfile=${CAPTION_FONT}:text='${safe}':fontcolor=${color}:fontsize=${fittedFontsize}:` +
        `box=1:boxcolor=black@0.6:boxborderw=18:x=(w-text_w)/2:y=${captionY}-text_h/2:expansion=none:` +
        `alpha='if(lt(t,${s}),0,if(lt(t,${fadeEnd}),(t-${s})/${POP_IN_SECONDS},1))':` +
        `enable='between(t,${s},${end.toFixed(3)})'`
      );
    })
    .join(",");

  const filterComplex =
    `[0:v]scale=${dim.w}:${dim.h}:force_original_aspect_ratio=decrease,pad=${dim.w}:${dim.h}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,` +
    `eq=saturation=1.4` + // +40% color saturation — applied here to the actual video/Short
    // footage (buildScene renders both, via the orientation param) so it isn't visually flat.
    (captionFilters ? `,${captionFilters}` : "") +
    `[v]` +
    (audioFilter ? `;${audioFilter}` : "");

  await run("ffmpeg", [
    "-y",
    ...inputs,
    "-filter_complex",
    filterComplex,
    "-map", "[v]",
    ...audioMap,
    "-t", String(duration),
    "-r", String(OUTPUT_FPS),
    "-fps_mode", "cfr",
    "-ar", String(OUTPUT_SAMPLE_RATE),
    "-ac", String(OUTPUT_CHANNELS),
    "-c:v", "libx264",
    "-preset", "veryfast",
    "-crf", "18", // near-visually-lossless / "high-bitrate" export target (PDF's Resolution &
    // Visual Badges item). Left at 1080p rather than jumping to 4K: this content is a narrated
    // stock-clip slideshow, not native 4K footage (Unsplash/Pexels source clips top out around
    // 1080p-1440p anyway, so exporting at 4K would just be 1080p upscaled — no real quality gain,
    // just ~4x the render time and file size on runners that are already timeboxed). If you
    // later want the 4K badge specifically, the source clip pool needs to support it too.
    "-c:a", "aac",
    "-shortest",
    outPath,
  ]);
  return { outPath, duration };
}

// --- News headline card + animated scene -----------------------------------------------------
// The daily trending-topic beat (see daily-trend.js): a clean, self-drawn "news card" showing the
// top headline for today's trending word, slid over a darkened, blurred stock clip with motion.
// It is drawn from scratch with ffmpeg (text + boxes) rather than screenshotting a publisher's
// page: no browser to install, no cookie banners/paywalls/captchas to fail on, and no publisher
// page content reproduced — only the headline text and the outlet's name, credited on the card
// and in the description. Deliberately does NOT copy Google's or any outlet's logo/branding.
const NEWS_CARD_W = 1180;
const NEWS_CARD_H = 560;
const NEWS_CARD_PAD = 70; // transparent margin around the card, holds the drop shadow
const NEWS_CARD_FONT_REGULAR = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf";

function wrapForCard(text, maxCharsPerLine = 31, maxLines = 4) {
  const words = String(text || "").replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  const lines = [];
  let cur = "";
  let truncated = false;
  for (const w of words) {
    const candidate = cur ? `${cur} ${w}` : w;
    if (candidate.length > maxCharsPerLine && cur) {
      if (lines.length === maxLines - 1) {
        truncated = true; // this would need a line past the limit — stop and mark the cut
        break;
      }
      lines.push(cur);
      cur = w;
    } else {
      cur = candidate;
    }
  }
  if (cur) lines.push(cur);
  if (truncated && lines.length) lines[lines.length - 1] = lines[lines.length - 1].replace(/[.,;:!?\s]+$/, "") + "…";
  return lines.join("\n");
}

export async function renderNewsCard({ headline, source, dateText, outPath }) {
  const dir = path.dirname(outPath);
  const headlineFile = path.join(dir, "news_headline.txt");
  const sourceFile = path.join(dir, "news_source.txt");
  const dateFile = path.join(dir, "news_date.txt");
  await fs.writeFile(headlineFile, wrapForCard(headline));
  await fs.writeFile(sourceFile, String(source || "").slice(0, 40));
  await fs.writeFile(dateFile, String(dateText || ""));

  const F = escapeFilterPath;
  const card =
    `color=c=white:s=${NEWS_CARD_W}x${NEWS_CARD_H}:d=1,format=rgba,` +
    `drawbox=x=0:y=0:w=iw:h=16:color=0xD32F2F:t=fill,` +
    `drawtext=fontfile=${CAPTION_FONT}:text='IN THE NEWS':fontcolor=0xD32F2F:fontsize=32:x=64:y=54:expansion=none,` +
    `drawtext=fontfile=${CAPTION_FONT}:textfile='${F(headlineFile)}':fontcolor=0x141414:fontsize=54:line_spacing=16:x=64:y=120:expansion=none,` +
    `drawbox=x=64:y=h-118:w=iw-128:h=3:color=0xD9D9D9:t=fill,` +
    `drawtext=fontfile=${CAPTION_FONT}:textfile='${F(sourceFile)}':fontcolor=0x4A4A4A:fontsize=34:x=64:y=h-88:expansion=none,` +
    `drawtext=fontfile=${NEWS_CARD_FONT_REGULAR}:textfile='${F(dateFile)}':fontcolor=0x7A7A7A:fontsize=30:x=w-text_w-64:y=h-86:expansion=none`;

  const fullW = NEWS_CARD_W + NEWS_CARD_PAD * 2;
  const fullH = NEWS_CARD_H + NEWS_CARD_PAD * 2;
  const filterComplex =
    `${card}[card];` +
    `[card]split[c][s];` +
    `[s]colorchannelmixer=rr=0:gg=0:bb=0:aa=0.55,pad=w=${fullW}:h=${fullH}:x=${NEWS_CARD_PAD}:y=${NEWS_CARD_PAD + 14}:color=black@0,gblur=sigma=22[sh];` +
    `[c]pad=w=${fullW}:h=${fullH}:x=${NEWS_CARD_PAD}:y=${NEWS_CARD_PAD}:color=black@0[cp];` +
    `[sh][cp]overlay=format=auto[out]`;
  await run("ffmpeg", ["-y", "-filter_complex", filterComplex, "-map", "[out]", "-frames:v", "1", outPath]);
  return { outPath, width: fullW, height: fullH };
}

// Neutral last-resort scene (2026-12-10, main): when no footage about the video's own subject
// exists at native 1080p60, the scene must not borrow a specific image from an unrelated subject
// (that is how a Bitcoin video ended up on ocean waves). This renders a typographic card instead:
// a dark gradient, a small label, the scene's own phrase. Nothing here can contradict the topic,
// and it needs no network and no stock. Same output contract as a stock clip (1920x1080 or
// 1080x1920, CFR 60, silent) so buildScene loops and captions it like any other scene.
// One palette, not one per scene: a video that mixed four card colours looked like four different
// videos stitched together, and the landscape and vertical renders of the SAME scene came out in
// different colours. Both orientations now read these two constants, so a card is the same card
// wherever it is rendered.
const NEUTRAL_CARD_BG = "0x0B1E33";
const NEUTRAL_CARD_ACCENT = "0x6FA8DC";

export async function renderNeutralSceneClip({ text, outPath, variant = 0, durationSeconds = 10, orientation = "landscape", label = "HDL GROUP" }) {
  const [w, h] = orientation === "vertical" ? [1080, 1920] : [1920, 1080];
  const dir = path.dirname(outPath);
  const bodyFile = path.join(dir, `neutral_${variant}_body.txt`);
  const labelFile = path.join(dir, `neutral_${variant}_label.txt`);
  await fs.writeFile(bodyFile, wrapForCard(text, orientation === "vertical" ? 24 : 30, orientation === "vertical" ? 4 : 3));
  await fs.writeFile(labelFile, String(label || "").trim().toUpperCase().slice(0, 40));

  const pal = { bg: NEUTRAL_CARD_BG, accent: NEUTRAL_CARD_ACCENT };
  const F = escapeFilterPath;
  const fontSize = orientation === "vertical" ? 54 : 66;
  const left = Math.round(w * 0.12);
  const graph =
    `color=c=${pal.bg}:s=${w}x${h}:r=${OUTPUT_FPS}:d=${durationSeconds},` +
    `drawbox=x=0:y=0:w=iw:h=ih:color=${pal.accent}@0.10:t=fill,` +
    `vignette=PI/4.5,` +
    `drawbox=x=${left}:y=${Math.round(h * 0.30)}:w=${Math.round(w * 0.18)}:h=6:color=${pal.accent}:t=fill,` +
    `drawtext=fontfile=${CAPTION_FONT}:textfile='${F(labelFile)}':fontcolor=white@0.55:fontsize=${Math.round(fontSize * 0.45)}:x=${left}:y=${Math.round(h * 0.255)}:expansion=none,` +
    `drawtext=fontfile=${CAPTION_FONT}:textfile='${F(bodyFile)}':fontcolor=white:fontsize=${fontSize}:line_spacing=22:x=${left}:y=${Math.round(h * 0.35)}:expansion=none,` +
    `fade=t=in:st=0:d=0.6,fade=t=out:st=${Math.max(0, durationSeconds - 0.6)}:d=0.6,format=yuv420p`;
  await run("ffmpeg", ["-y", "-f", "lavfi", "-i", graph, "-t", String(durationSeconds), "-r", String(OUTPUT_FPS), "-fps_mode", "cfr", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", outPath]);
  await assertVideoQuality(outPath, { orientation });
  console.log(JSON.stringify({ neutralCard: true, outPath, variant, orientation }));
  return { outPath, width: w, height: h };
}

// drawtext/textfile paths sit inside single quotes in a filtergraph — escape the characters that
// would break out of that (the build dir path is normally plain, this is just a safety net).
function escapeFilterPath(p) {
  return String(p).replace(/\\/g, "/").replace(/'/g, "\\'").replace(/:/g, "\\:");
}

// Same output contract as buildScene (1920x1080, 60fps cfr, 44.1kHz stereo AAC, same x264 settings)
// so it concatenates with every other scene via `-c copy`. The stock clip becomes a dimmed, blurred
// backdrop; the card slides in from the right with an ease-out, then keeps drifting — a slow zoom
// plus a gentle float — for the rest of the scene so it never sits dead still. Captions use the
// same style as every other scene, positioned below the card.
export async function buildNewsScene({ clipPath, cardPath, duration, text, outPath, voicePath, captionStyle = CAPTION_STYLE_POOL[0] }) {
  await assertVideoQuality(clipPath, { source: true, orientation: "landscape" });
  const dim = DIMENSIONS.landscape;
  const clipHasAudio = await hasAudioStream(clipPath);
  const hasVoice = Boolean(voicePath);

  // Inputs: 0 = stock clip, 1 = card image, then voice (2) OR a silent track (2) if needed.
  const inputs = ["-stream_loop", "-1", "-i", clipPath, "-loop", "1", "-framerate", String(OUTPUT_FPS), "-i", cardPath];
  if (hasVoice) {
    inputs.push("-i", voicePath);
  } else if (!clipHasAudio) {
    inputs.push("-f", "lavfi", "-i", `anullsrc=channel_layout=stereo:sample_rate=${OUTPUT_SAMPLE_RATE}`);
  }

  let audioFilter = null;
  let audioMap;
  if (hasVoice && clipHasAudio) {
    audioFilter = `[0:a]volume=${AMBIENT_DUCK_VOLUME}[amb];[2:a]volume=1.0[voice];[amb][voice]amix=inputs=2:duration=first:normalize=0[a]`;
    audioMap = ["-map", "[a]"];
  } else if (hasVoice) {
    audioFilter = `[2:a]volume=1.0,apad[a]`;
    audioMap = ["-map", "[a]"];
  } else if (clipHasAudio) {
    audioMap = ["-map", "0:a"];
  } else {
    audioMap = ["-map", "2:a"];
  }

  const chunks = buildCaptionChunks(text, duration, captionStyle, await probeSpeechWindow(voicePath));
  const captionFilters = chunks
    .map(({ text: chunkText, start, end, color }) => {
      const safe = escapeDrawtext(chunkText);
      const s = start.toFixed(3);
      const fadeEnd = Math.min(start + POP_IN_SECONDS, end).toFixed(3);
      return (
        `drawtext=fontfile=${CAPTION_FONT}:text='${safe}':fontcolor=${color}:fontsize=${dim.fontsize}:` +
        `box=1:boxcolor=black@0.6:boxborderw=18:x=(w-text_w)/2:y=h*${captionStyle.yFrac}-text_h/2:expansion=none:` +
        `alpha='if(lt(t,${s}),0,if(lt(t,${fadeEnd}),(t-${s})/${POP_IN_SECONDS},1))':` +
        `enable='between(t,${s},${end.toFixed(3)})'`
      );
    })
    .join(",");

  const D = Math.max(duration, 1).toFixed(3);
  const cardW = NEWS_CARD_W + NEWS_CARD_PAD * 2;
  const SLIDE = 0.7; // seconds for the slide-in
  const filterComplex =
    `[0:v]scale=${dim.w}:${dim.h}:force_original_aspect_ratio=decrease,pad=${dim.w}:${dim.h}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,` +
    `eq=saturation=0.7:brightness=-0.12,boxblur=luma_radius=16:luma_power=2[bg];` +
    // Slow zoom-in on the card over the whole scene (0.92x -> 0.99x of its native size).
    `[1:v]format=rgba,scale=w='trunc(${cardW}*(0.92+0.07*t/${D})/2)*2':h=-2:eval=frame[card];` +
    // Ease-out slide from off-screen right, then a small vertical float. Card centre sits a bit
    // above the middle of the frame so the captions below it stay clear.
    `[bg][card]overlay=` +
    `x='(W-w)/2+pow(max(0,1-t/${SLIDE}),3)*W':` +
    `y='(H-h)/2-70+10*sin(2*PI*t/5)':eval=frame:format=auto,format=yuv420p` +
    (captionFilters ? `,${captionFilters}` : "") +
    `[v]` +
    (audioFilter ? `;${audioFilter}` : "");

  await run("ffmpeg", [
    "-y",
    ...inputs,
    "-filter_complex",
    filterComplex,
    "-map", "[v]",
    ...audioMap,
    "-t", String(duration),
    "-r", String(OUTPUT_FPS),
    "-fps_mode", "cfr",
    "-ar", String(OUTPUT_SAMPLE_RATE),
    "-ac", String(OUTPUT_CHANNELS),
    "-c:v", "libx264",
    "-preset", "veryfast",
    "-crf", "18",
    "-c:a", "aac",
    "-shortest",
    outPath,
  ]);
  return { outPath, duration };
}

// Mixes a looped background music track under a finished video's existing audio (narration +
// ambient, already mixed by buildScene). Runs as a separate pass AFTER concatScenes rather than
// per-scene, so the music plays continuously across scene cuts instead of restarting each scene.
const MUSIC_VOLUME = 0.35; // audible bed under the narration (~0.18 was ~-15dB, still too quiet to hear clearly)
export async function mixBackgroundMusic({ videoPath, musicPath, outPath }) {
  const duration = await probeDuration(videoPath);
  await run("ffmpeg", [
    "-y",
    "-i", videoPath,
    "-stream_loop", "-1", "-i", musicPath, // loop the track in case it's shorter than the video
    "-filter_complex",
    `[1:a]volume=${MUSIC_VOLUME}[music];[0:a][music]amix=inputs=2:duration=first:normalize=0[a]`,
    "-map", "0:v",
    "-map", "[a]",
    "-t", String(duration),
    "-c:v", "copy", // video stream is untouched, no need to re-encode it
    "-c:a", "aac",
    outPath,
  ]);
  return outPath;
}

// Pre-masters the finished mix to YouTube's own target (-14 LUFS integrated) instead of relying
// on YouTube's playback-time normalization, which only ever turns audio DOWN to match -14 —
// anything already quieter than that stays quiet. Two-pass analysis keeps the same targets;
// the actual AAC output is measured again because encoding can add true-peak overshoot.
// Called on narration before music and again on the actual final mix after music.
// Only the final verified mix may proceed toward upload.
const LOUDNESS_TARGET_LUFS = -14;
const LOUDNESS_TRUE_PEAK = -1.5; // dBTP ceiling, keeps normalization from clipping on peaks
const LOUDNESS_RANGE = 11; // LRA target — ffmpeg's own loudnorm default, fine for narration+music
// Measures what the finished file really sounds like (EBU R128): integrated loudness, loudness
// range and true peak. Read-only; never changes audio. Logged so every run shows real numbers.
export async function measureLoudness(filePath, label = "") {
  try {
    const r = await execFileAsync("ffmpeg", ["-hide_banner", "-nostats", "-i", filePath, "-af", "ebur128=peak=true", "-vn", "-f", "null", "-"], { maxBuffer: MAX_BUFFER });
    const log = String(r.stderr || "");
    const summary = log.slice(log.lastIndexOf("Summary:"));
    const pick = (re) => { const m = summary.match(re); return m ? parseFloat(m[1]) : null; };
    const out = { integrated_lufs: pick(/I:\s+(-?[\d.]+) LUFS/), loudness_range_lu: pick(/LRA:\s+(-?[\d.]+) LU/), true_peak_dbtp: pick(/Peak:\s+(-?[\d.]+) dBFS/) };
    console.log(`Loudness${label ? " (" + label + ")" : ""}: ${out.integrated_lufs} LUFS integrated, LRA ${out.loudness_range_lu} LU, true peak ${out.true_peak_dbtp} dBTP (target -14 LUFS, ceiling -1.5 dBTP).`);
    return out;
  } catch (e) {
    console.warn("Loudness measurement skipped:", e.message);
    return null;
  }
}

export async function normalizeLoudness({ videoPath, outPath }) {
  await measureLoudness(videoPath, "before normalize");
  const analysis = await run("ffmpeg", ["-hide_banner", "-i", videoPath, "-af", `loudnorm=I=${LOUDNESS_TARGET_LUFS}:TP=${LOUDNESS_TRUE_PEAK}:LRA=${LOUDNESS_RANGE}:print_format=json`, "-f", "null", "-"]);
  const jsonText = String(analysis.stderr).match(/\{[^{}]*"input_i"[^{}]*\}/s)?.[0];
  if (!jsonText) throw new Error("Loudness analysis missing");
  const a = JSON.parse(jsonText);
  if (["input_i","input_tp","input_lra","input_thresh","target_offset"].some(k => !Number.isFinite(Number(a[k])))) throw new Error("Loudness analysis invalid");
  const filter = `loudnorm=I=${LOUDNESS_TARGET_LUFS}:TP=${LOUDNESS_TRUE_PEAK}:LRA=${LOUDNESS_RANGE}:measured_I=${a.input_i}:measured_TP=${a.input_tp}:measured_LRA=${a.input_lra}:measured_thresh=${a.input_thresh}:offset=${a.target_offset}:linear=true`;
  await run("ffmpeg", ["-y", "-i", videoPath, "-af", filter, "-c:v", "copy", "-ar", "44100", "-ac", "2", "-c:a", "aac", "-b:a", "192k", outPath]);
  let measured = await measureLoudness(outPath, "after normalize");
  const valid = (m) => m && Number.isFinite(m.integrated_lufs) && Number.isFinite(m.true_peak_dbtp);
  if (!valid(measured)) throw new Error("Final encoded loudness could not be verified");
  // AAC may add inter-sample overshoot after loudnorm's PCM limiter. Keep targets fixed,
  // correct only the measured overshoot, and re-measure the actual encoded output.
  // 2026-11-10 fix: the old loop applied broadband `volume` cuts. Each pass dragged the
  // WHOLE signal down (integrated slid -14.1 -> -15.9 LUFS on Nov 8 ch3) while every fresh
  // AAC encode re-added its own inter-sample overshoot, so the true peak hovered at
  // -1.1/-1.2 dBTP through all 3 passes and the run failed. Now shave peaks only with
  // alimiter (level=false: no makeup gain, short envelope). Limiting removes some
  // loudness energy - how much depends on the material - so this is a better-effort
  // repair, NOT a clearance: the unchanged -1.5 dBTP ceiling and -14 LUFS +/-0.5 checks
  // below remain the owning verification and still hard-fail.
  // 2026-12-06 fix: limit at 192kHz, not 44.1kHz. The 44.1kHz version capped SAMPLE peaks
  // while inter-sample true peaks escaped the ceiling - run 47661188248 measured
  // -1.4/-1.2/-1.2 dBTP against ceilings -2.1/-2.25/-2.4 dBFS and failed the unchanged
  // -1.5 dBTP gate. At 192kHz the limiter sees the inter-sample peaks directly; the final
  // 44.1kHz AAC encode adds back only ~0.2-0.4 dB of overshoot.
  for (let attempt = 0; measured.true_peak_dbtp > LOUDNESS_TRUE_PEAK && attempt < 3; attempt++) {
    // alimiter's `limit` is a SAMPLE-peak ceiling (linear), not a true-peak target:
    // inter-sample content plus the fresh AAC encode can push the encoded true peak
    // above it (~0.4-0.7 dB seen in offline checks). Only the encoded re-measurement
    // below proves true peak. The ceilings sit under the unchanged -1.5 dBTP gate to
    // leave room for that overshoot, tightening per pass.
    const samplePeakCeilingDb = LOUDNESS_TRUE_PEAK - 0.6 - 0.15 * attempt; // -2.1, -2.25, -2.4 dBFS sample peak
    const limit = Math.pow(10, samplePeakCeilingDb / 20).toFixed(4);
    const temp = outPath + `.peak-fix-${attempt}.mp4`;
    try {
      await run("ffmpeg", ["-y", "-i", outPath, "-af", `aresample=192000,alimiter=limit=${limit}:level=false:attack=1:release=20,aresample=44100`, "-c:v", "copy", "-ar", "44100", "-ac", "2", "-c:a", "aac", "-b:a", "192k", temp]);
      await fs.rename(temp, outPath);
    } finally { await fs.rm(temp, { force: true }); }
    measured = await measureLoudness(outPath, "encoded peak correction");
    if (!valid(measured)) throw new Error("Corrected encoded loudness could not be verified");
  }
  if (measured.true_peak_dbtp > LOUDNESS_TRUE_PEAK) throw new Error(`Final encoded true peak ${measured.true_peak_dbtp} dBTP exceeds unchanged ${LOUDNESS_TRUE_PEAK} dBTP ceiling after ${attempt} correction pass(es) (integrated ${measured.integrated_lufs} LUFS)`);
  if (Math.abs(measured.integrated_lufs - LOUDNESS_TARGET_LUFS) > 0.5) throw new Error(`Final encoded integrated loudness ${measured.integrated_lufs} LUFS misses unchanged ${LOUDNESS_TARGET_LUFS} LUFS target (true peak ${measured.true_peak_dbtp} dBTP)`);
  return outPath;
}

export async function concatScenes(sceneOutPaths, listFile, outPath) {
  const content = sceneOutPaths.map((p) => `file '${path.resolve(p)}'`).join("\n");
  await fs.writeFile(listFile, content);
  await run("ffmpeg", ["-y", "-f", "concat", "-safe", "0", "-i", listFile, "-c", "copy", outPath]);
  return outPath;
}

// Breaks a title into up to 2 lines of roughly maxCharsPerLine each, for the bold-text
// thumbnail variant below. Not true text-measurement (ffmpeg drawtext has no easy way to query
// glyph widths ahead of time from execFile), just a word-count heuristic — good enough for a
// thumbnail overlay where a slightly uneven wrap is harmless.
function wrapTitle(text, maxCharsPerLine = 18, maxLines = 2) {
  const words = text.split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = "";
  for (const w of words) {
    const candidate = cur ? `${cur} ${w}` : w;
    if (candidate.length > maxCharsPerLine && cur) {
      lines.push(cur);
      cur = w;
      if (lines.length === maxLines) break;
    } else {
      cur = candidate;
    }
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  return lines.join("\n");
}

// Thumbnail generation, with an optional bold title-text overlay for A/B style testing
// (see thumbnailVariant in generate-video.js). Without titleText: just the Unsplash photo (or
// fallback video frame), cropped to YouTube's 1280x720 thumbnail size — no overlay burned in.
// With titleText: same photo, plus a bold white-on-black-stroke title across the top, MrBeast-
// thumbnail style — this is "variant B", compared against the plain "variant A" over time.
// With numberText (variant B only, when today's channel has a number title — see
// generateNumberTitle in cf-ai.js): an additional big, bold, high-contrast yellow "price-tag"
// style callout lower on the frame, MrBeast-thumbnail convention for a big headline number —
// visually distinct from the white title text above it so it reads as the standout element.
const THUMBNAIL_MAX_BYTES = 2 * 1024 * 1024; // YouTube's hard cap on thumbnails.set
export async function generateThumbnail({ imagePath, outPath, titleText, numberText, grayscale = false }) {
  const vf = [
    `scale=1280:720:force_original_aspect_ratio=increase`,
    `crop=1280:720`,
    `eq=saturation=1.5`, // +50% color saturation — thumbnails were coming out visually flat/
    // washed out straight from the source photo; this punches up color richness without
    // touching brightness/contrast. Applied before the title overlay below so the white/
    // black-stroke text itself isn't affected (it has no chroma to boost either way).
  ];
  if (titleText) {
    const wrapped = escapeDrawtext(wrapTitle(titleText.toUpperCase()));
    vf.push(
      `drawtext=fontfile=${CAPTION_FONT}:text='${wrapped}':fontcolor=white:fontsize=84:` +
        `bordercolor=black:borderw=10:line_spacing=14:x=(w-text_w)/2:y=50`
    );
  }
  if (numberText) {
    const safeNumber = escapeDrawtext(numberText);
    // Bigger than the title text (110 vs 84), bright yellow fill, heavy black stroke, anchored
    // near the bottom of the frame so it never collides with the title block above when both
    // are present — the number is meant to be the loudest single element on the thumbnail.
    vf.push(
      `drawtext=fontfile=${CAPTION_FONT}:text='${safeNumber}':fontcolor=yellow:fontsize=110:` +
        `bordercolor=black:borderw=14:x=(w-text_w)/2:y=h-220`
    );
  }
  // Black-and-white day (see blackAndWhiteSlotForToday in generate-video.js): desaturate the
  // finished frame LAST, after any text is drawn, so the yellow number callout goes monochrome
  // too — the whole thumbnail is genuinely black and white, not black and white plus one yellow
  // accent. A small contrast lift keeps a desaturated photo from looking flat/grey.
  if (grayscale) {
    vf.push(`hue=s=0`, `eq=contrast=1.12`);
  }
  // qscale 2 = ffmpeg's near-max JPEG quality (scale is 2-31, lower is better). At 1280x720
  // this normally lands well under the 2MB cap on its own; the loop below is a safety net for
  // the rare source photo that doesn't (busy/high-entropy image), stepping quality down until
  // it fits rather than silently uploading a thumbnail YouTube would reject.
  for (const q of [2, 4, 8, 14]) {
    await run("ffmpeg", ["-y", "-i", imagePath, "-vf", vf.join(","), "-frames:v", "1", "-q:v", String(q), outPath]);
    const { size } = await fs.stat(outPath);
    if (size <= THUMBNAIL_MAX_BYTES) break;
    console.warn(`Thumbnail is ${(size / 1024 / 1024).toFixed(2)}MB at q=${q}, over the 2MB cap — trying lower quality.`);
  }
  return outPath;
}

// Embeds descriptive container metadata into the finished mp4 (PDF checklist item: "Container &
// File Metadata Optimization"). Re-muxes only (-c copy), no re-encode, so this costs a few
// seconds regardless of video length. Worth calibrating expectations on this one: YouTube
// strips essentially all embedded container metadata on ingest and ranks off the Data API
// fields this pipeline already sets on videos.insert (title/description/tags/defaultLanguage/
// defaultAudioLanguage — see youtube.js), not off file-level tags. This doesn't hurt and gives
// the raw file itself useful metadata for anywhere else it might end up, but it isn't a real
// YouTube ranking lever the way the Data API fields are.
export async function tagVideoMetadata({ videoPath, title, comment, keywords, language = "eng" }) {
  const tmpPath = videoPath.replace(/(\.[^./]+)$/, "-tagged$1");
  await run("ffmpeg", [
    "-y",
    "-i", videoPath,
    "-map", "0",
    "-map_metadata", "-1",
    "-c", "copy",
    "-metadata", `title=${title}`,
    "-metadata", `comment=${comment}`,
    "-metadata", `keywords=${keywords}`,
    "-metadata:s:v:0", `language=${language}`,
    "-metadata:s:a:0", `language=${language}`,
    tmpPath,
  ]);
  await fs.rename(tmpPath, videoPath);
  return videoPath;
}

// Same idea as tagVideoMetadata, applied to the thumbnail JPEG (IPTC/EXIF/XMP keywords + title —
// the other half of the PDF's "Container & File Metadata Optimization" item). Uses
// exiftool-vendored, which bundles its own exiftool binary via npm, so no apt-get step is
// needed in the workflow. Same caveat as above: thumbnails.set reads the pixels, not the file's
// embedded metadata, so this doesn't move YouTube ranking — it's for completeness/anywhere else
// the file gets reused (the website, social posts, etc).
export async function tagThumbnailMetadata({ imagePath, title, keywords }) {
  await exiftool.write(imagePath, {
    "IPTC:ObjectName": title.slice(0, 64), // IPTC ObjectName has a real 64-char field limit
    "IPTC:Keywords": keywords,
    "XMP:Title": title,
    "XMP:Subject": keywords,
  });
  return imagePath;
}

export function buildSrt(scenesWithDurations, translatedLines) {
  let t = 0;
  let out = "";
  scenesWithDurations.forEach((scene, i) => {
    const start = fmt(t);
    t += scene.duration;
    const end = fmt(t);
    out += `${i + 1}\n${start} --> ${end}\n${translatedLines[i] || scene.line}\n\n`;
  });
  return out;

  function fmt(sec) {
    const h = String(Math.floor(sec / 3600)).padStart(2, "0");
    const m = String(Math.floor((sec % 3600) / 60)).padStart(2, "0");
    const s = String(Math.floor(sec % 60)).padStart(2, "0");
    const ms = String(Math.floor((sec % 1) * 1000)).padStart(3, "0");
    return `${h}:${m}:${s},${ms}`;
  }
                                 }

// --- Evidence card + QC stills (stage-1 evidence upgrades, 2026-11-03) -----------------------

// Word-wrap with NO truncation: every input word lands on a line. Used by renderEvidenceCard,
// which must show the verified fact in full or fail loudly - a silently shortened "fact" is a
// misquote. (wrapForCard above truncates with an ellipsis, which is fine for a headline but
// never for a cited fact.)
function wrapToWidth(text, maxCharsPerLine) {
  const words = String(text || "").replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  const lines = [];
  let cur = "";
  for (const w of words) {
    const candidate = cur ? `${cur} ${w}` : w;
    if (candidate.length > maxCharsPerLine && cur) {
      lines.push(cur);
      cur = w;
    } else {
      cur = candidate;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

const EVIDENCE_CARD_ACCENT = "0x1A5276"; // dark blue — visually distinct from the red news card

// Same drawn-card approach as renderNewsCard (white card, accent bar, source + date row, drop
// shadow), generalized for the video's verified grounding fact. FIT-OR-FAIL: shrinks the body
// font until every wrapped line fits the card; throws instead of truncating, so the caller's
// fallback (a normal scene) keeps the fact intact rather than shipping a cut quote.
// `label` is the card header: "VERIFIED FACT", "THE OTHER SIDE" (counterevidence), "ESTIMATE".
export async function renderEvidenceCard({ label = "VERIFIED FACT", text, source, dateText = "", outPath, accent = EVIDENCE_CARD_ACCENT }) {
  const dir = path.dirname(outPath);
  const BODY_TOP = 120;
  const BODY_BOTTOM = NEWS_CARD_H - 150;
  let chosen = null;
  for (const fontSize of [54, 50, 46, 42, 38, 34, 30]) {
    // ~0.58em average glyph width for DejaVu Sans Bold — conservative so lines never overflow.
    const maxChars = Math.max(24, Math.floor((NEWS_CARD_W - 128) / (fontSize * 0.58)));
    const lines = wrapToWidth(text, maxChars);
    const lineH = fontSize + 16;
    if (BODY_TOP + lines.length * lineH <= BODY_BOTTOM) {
      chosen = { fontSize, lines };
      break;
    }
  }
  if (!chosen) {
    throw new Error(
      `Evidence card text too long to fit without truncation (${String(text || "").length} chars) — refusing to truncate a cited fact`
    );
  }
  const labelFile = path.join(dir, "evidence_label.txt");
  const textFile = path.join(dir, "evidence_text.txt");
  const sourceFile = path.join(dir, "evidence_source.txt");
  const dateFile = path.join(dir, "evidence_date.txt");
  await fs.writeFile(labelFile, String(label).slice(0, 30));
  await fs.writeFile(textFile, chosen.lines.join("\n"));
  // Source credit must not run into the right-aligned date (verified overlap at 52+ chars on
  // 2026-11-03): cap at 56 chars (~870px at fontsize 30, clears the date zone), cut on a word boundary.
  const sourceText = String(source || "");
  const credit = sourceText.length <= 56 ? sourceText : sourceText.slice(0, 56).replace(/\s+\S*$/, "");
  await fs.writeFile(sourceFile, credit);
  await fs.writeFile(dateFile, String(dateText || ""));

  const F = escapeFilterPath;
  const card =
    `color=c=white:s=${NEWS_CARD_W}x${NEWS_CARD_H}:d=1,format=rgba,` +
    `drawbox=x=0:y=0:w=iw:h=16:color=${accent}:t=fill,` +
    `drawtext=fontfile=${CAPTION_FONT}:textfile='${F(labelFile)}':fontcolor=${accent}:fontsize=32:x=64:y=54:expansion=none,` +
    `drawtext=fontfile=${CAPTION_FONT}:textfile='${F(textFile)}':fontcolor=0x141414:fontsize=${chosen.fontSize}:line_spacing=16:x=64:y=${BODY_TOP}:expansion=none,` +
    `drawbox=x=64:y=h-118:w=iw-128:h=3:color=0xD9D9D9:t=fill,` +
    `drawtext=fontfile=${CAPTION_FONT}:textfile='${F(sourceFile)}':fontcolor=0x4A4A4A:fontsize=30:x=64:y=h-86:expansion=none,` +
    `drawtext=fontfile=${NEWS_CARD_FONT_REGULAR}:textfile='${F(dateFile)}':fontcolor=0x7A7A7A:fontsize=30:x=w-text_w-64:y=h-86:expansion=none`;

  const fullW = NEWS_CARD_W + NEWS_CARD_PAD * 2;
  const fullH = NEWS_CARD_H + NEWS_CARD_PAD * 2;
  const filterComplex =
    `${card}[card];` +
    `[card]split[c][s];` +
    `[s]colorchannelmixer=rr=0:gg=0:bb=0:aa=0.55,pad=w=${fullW}:h=${fullH}:x=${NEWS_CARD_PAD}:y=${NEWS_CARD_PAD + 14}:color=black@0,gblur=sigma=22[sh];` +
    `[c]pad=w=${fullW}:h=${fullH}:x=${NEWS_CARD_PAD}:y=${NEWS_CARD_PAD}:color=black@0[cp];` +
    `[sh][cp]overlay=format=auto[out]`;
  await run("ffmpeg", ["-y", "-filter_complex", filterComplex, "-map", "[out]", "-frames:v", "1", outPath]);
  return { outPath, width: fullW, height: fullH, fontSize: chosen.fontSize, lines: chosen.lines.length };
}

// A handful of evenly spaced frames from the finished cut, saved as small JPEGs so a run's
// caption placement / card rendering / footage variety can be reviewed from the workflow
// artifact without downloading the 1-1.7GB build. Pure diagnostics — changes nothing about the
// video itself. Uploaded by daily-video.yml's existing artifact step (path build/qc/).
// NOTE: this repo is public, so artifact frames are visible to any signed-in GitHub user
// between upload and the 16:00 UTC publish — same-day content, flagged to the owner.
// FRAMES FOR THE VISUAL CHECK (main, 2027-01-02). Extracted where the master still exists, not by a
// workflow step after the script: the countdown run clears build/ once the upload finishes, so a step
// running later found no master and logged "no frames this run" on run 53253686178, whose 548.3s master
// had been on disk ten minutes earlier. The opening frames catch the first reveal cue, the ending frames
// prove the end card holds without splitting.
export async function extractQcFrames({ videoPath, seconds, outRoot }) {
  const openingDir = path.join(outRoot, "opening");
  const endingDir = path.join(outRoot, "ending");
  await fs.mkdir(openingDir, { recursive: true });
  await fs.mkdir(endingDir, { recursive: true });
  await run("ffmpeg", ["-v", "error", "-y", "-t", "40", "-i", videoPath, "-vf", "fps=2,scale=1280:-2", "-q:v", "5", path.join(openingDir, "f_%03d.jpg")]);
  const startAt = Math.max(0, Number(seconds) - 6).toFixed(3);
  await run("ffmpeg", ["-v", "error", "-y", "-ss", startAt, "-i", videoPath, "-vf", "scale=1280:-2", "-vsync", "0", "-q:v", "5", path.join(endingDir, "e_%03d.jpg")]);
  const count = async (dir) => (await fs.readdir(dir)).length;
  return { opening: await count(openingDir), ending: await count(endingDir) };
}

export async function extractQcStills({ videoPath, outDir, count = 5 }) {
  await fs.mkdir(outDir, { recursive: true });
  const total = await probeDuration(videoPath);
  const paths = [];
  for (let k = 1; k <= count; k++) {
    const t = (total * k) / (count + 1);
    const outPath = path.join(outDir, `qc_${String(k).padStart(2, "0")}.jpg`);
    await run("ffmpeg", ["-y", "-ss", t.toFixed(2), "-i", videoPath, "-frames:v", "1", "-q:v", "5", outPath]);
    paths.push(outPath);
  }
  return paths;
}
