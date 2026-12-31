import fetch from "node-fetch";
import fs from "node:fs/promises";
import { pickTodaysLanguage } from "./languages.js";

// --- Kokoro (local, free, no API) -----------------------------------------------------------
// Kokoro-82M: Apache 2.0, 82M params, runs on CPU (no GPU needed) via ONNX — fast enough on a
// standard GitHub Actions runner. Model weights (~300MB) download fresh each run since the
// runner is wiped after every job; nothing persists, nothing to host or maintain. This is the
// primary narration path — Fish Audio below is only a fallback.
// KOKORO_VOICE (optional): overrides the rotation below and pins every video to one fixed voice.
// Leave unset to let the daily rotation (see VOICE_POOL / pickTodaysVoice) pick automatically.
const KOKORO_MODEL_ID = "onnx-community/Kokoro-82M-v1.0-ONNX";

// One narrator voice per video, rotating day to day AND per-channel — same channelOffset
// pattern as pickTodaysBook()/pickTodaysCaptionStyle() (see catalog.js / render.js). Previously
// this had NO channel offset at all, so all 3 channels got the exact same single voice on any
// given day — which is why it looked like only "2 voices in rotation" rather than cycling
// through all 11: with no offset, every channel just shares one day-of-year index, so across 3
// channels x however many days you'd actually run, you'd only ever have sampled a handful of the
// pool's 11 voices, never all of them independently per channel. Own independent cycle (11
// voices vs. 7 books) so voice and book drift independently instead of always pairing the same
// two up.
export const VOICE_POOL = [
  "af_heart", // US female — warm, friendly
  "am_michael", // US male — grounded, professional
  "bf_emma", // UK female — sophisticated
  "am_adam", // US male — energetic
  "af_bella", // US female — elegant
  "bm_george", // UK male — authoritative
  "af_nicole", // US female — professional
  "am_liam", // US male — clear, confident
  "bf_isabella", // UK female — elegant
  "am_fenrir", // US male — deep
  "af_sarah", // US female — clear, articulate
];

export function pickTodaysVoice(date = new Date(), channelOffset = 0) {
  if (process.env.KOKORO_VOICE) return process.env.KOKORO_VOICE; // manual override wins
  const start = new Date(date.getFullYear(), 0, 0);
  const dayOfYear = Math.floor((date - start) / 86400000);
  return VOICE_POOL[(dayOfYear + channelOffset) % VOICE_POOL.length];
}

let kokoroPromise = null;
function getKokoro() {
  if (!kokoroPromise) {
    // Dynamic import so a load failure (missing package, ONNX runtime issue, etc.) is caught by
    // the try/catch in synthesizeVoice below and falls through to Fish Audio, rather than
    // crashing the whole module at import time.
    kokoroPromise = import("kokoro-js").then(({ KokoroTTS }) =>
      KokoroTTS.from_pretrained(KOKORO_MODEL_ID, { dtype: "q8", device: "cpu" })
    );
  }
  return kokoroPromise;
}

// KOKORO_SPEED (optional): Kokoro's own speed multiplier, 1.0 = its natural pace. Defaults to
// a touch under natural (0.92) — gives every scene slightly more runtime for the same word
// count, which combines with the duration top-up in generate-video.js to reliably land the
// finished video above the 8-minute floor without sounding rushed. Override via env if a
// finished video still consistently runs too short/long for your taste.
// Post-TTS audio sanity guard (offline-validation proposal 2026-11-04): a Kokoro synthesis can
// succeed yet return numerically blown-up samples (observed peak ~1.8e11 where valid speech is
// ~+/-1.0, non-deterministically, same text/voice/speed both ways). Without a check, the garbage
// reaches ffmpeg in buildScene and the whole run aborts late at the aac encode - after minutes
// of compute - instead of failing just that scene. Throwing here feeds the existing ladder for
// free: withRetry re-rolls the (stochastic) synthesis, then Fish Audio, then buildOneScene's
// captions-only fallback. Pure sample scan, no ffmpeg, no new deps.
const TTS_SAMPLE_HARD_LIMIT = 4; // valid speech floats live within ~[-1,1]; 4x full scale is absurd
export function assertSaneSamples(samples, label) {
  let nonFinite = 0;
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const x = samples[i];
    if (!Number.isFinite(x)) { nonFinite++; continue; }
    const a = Math.abs(x);
    if (a > peak) peak = a;
  }
  if (nonFinite > 0 || peak > TTS_SAMPLE_HARD_LIMIT) {
    throw new Error(`${label}: degenerate audio rejected (peak=${peak.toExponential(2)}, non-finite samples=${nonFinite}/${samples.length}) - retrying/falling back instead of rendering garbage`);
  }
}

async function synthesizeVoiceKokoro(text, outPath, voice) {
  const tts = await getKokoro();
  const speed = Number(process.env.KOKORO_SPEED || 0.92);
  const audio = await tts.generate(text, { voice, speed });
  assertSaneSamples(audio.audio, `Kokoro TTS (${String(text).length} chars, ${String(text).split(/\s+/).filter(Boolean).length} words)`);
  // Writes real WAV bytes regardless of outPath's .mp3 extension — ffmpeg/ffprobe read the
  // actual container format from the file's contents, not its name, so this is safe as-is.
  await audio.save(outPath);
  return outPath;
}

// --- Fish Audio (fallback) --------------------------------------------------------------------
// Fish Audio's free-tier TTS API (api.fish.audio/v1/tts). Kept as a fallback in case Kokoro
// fails for any reason — not the primary path anymore, so this only runs if Kokoro's attempts
// above are exhausted.
//
// FISH_API_KEY (optional now — only needed if you want the fallback to work): fish.audio/app/api-keys
// FISH_VOICE_ID (optional): a "reference_id" for a specific cloned/library voice. If unset,
//   the request omits reference_id and Fish Audio falls back to its default model voice.
//
// NOTE (Aug 2026): Fish Audio's S2.1 Pro model was free under fair use through Aug 31, 2026,
// via the `model: s2.1-pro-free` header — confirm current terms at fish.audio/pricing, since
// that window may have ended or changed. If it has, this fallback will simply fail too, which
// is fine — Kokoro above needs nothing from Fish Audio to keep working.
const FISH_API_URL = "https://api.fish.audio/v1/tts";
const FISH_MODEL_HEADER = "s2.1-pro-free";
// Slightly faster than natural (1.0) reading pace — lets the higher word count per video fit
// inside ~10 minutes without artificially extending runtime.
const NARRATION_SPEED = 1.05;

async function withRetry(label, fn, attempts = 3, baseDelayMs = 1500) {
  let lastErr;
  for (let i = 1; i <= attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const isLast = i === attempts;
      console.error(`${label}: attempt ${i}/${attempts} failed${isLast ? "" : ", retrying"}: ${err.message}`);
      if (!isLast) await new Promise((r) => setTimeout(r, baseDelayMs * i));
    }
  }
  throw lastErr;
}

async function synthesizeVoiceFishAudio(text, outPath) {
  const apiKey = process.env.FISH_API_KEY;
  if (!apiKey) throw new Error("FISH_API_KEY is not set — fallback unavailable");

  return withRetry("Fish Audio TTS", async () => {
    const body = {
      text,
      format: "mp3",
      sample_rate: 44100,
      normalize: true,
      prosody: { speed: NARRATION_SPEED, volume: 0, normalize_loudness: true },
    };
    if (process.env.FISH_VOICE_ID) body.reference_id = process.env.FISH_VOICE_ID;

    const res = await fetch(FISH_API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        model: FISH_MODEL_HEADER,
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      throw new Error(`Fish Audio TTS failed: ${res.status} ${await res.text()}`);
    }

    const buffer = Buffer.from(await res.arrayBuffer());
    await fs.writeFile(outPath, buffer);
    return outPath;
  });
}

// --- Piper (local, free, ONNX) — the narration engine for every non-English rotation day -------
// Kokoro stays the English narrator (unchanged). Kokoro's multilingual voices are unusable in this
// library: kokoro-js 1.2.1 phonemizes only English, so non-English text is converted with the
// English G2P and rendered wrong (measured 2026-12-14: Spanish transcribed as gibberish detected
// Latin 0.46, Chinese as an English loop, Hindi as 0.6s of clipped near-silence). Piper carries its
// own per-language espeak-ng phonemisation and round-tripped cleanly for all seven languages below
// (ASR detected each at 0.99-1.00 with a faithful transcript).
//
// Models are ~63MB each and are downloaded once per run by the workflow step into PIPER_MODELS_DIR
// (default /tmp/piper-voices). Only the day's language is needed. piper-tts (Python) must be
// installed; onnxruntime is already present for Kokoro.
// The list itself lives in scripts/piper-voices.js, a dependency-free module, so the daily piper
// smoke test can read it on a runner with no npm install (2026-12-20). Re-exported here so every
// existing importer of voice.js keeps working unchanged.
export { PIPER_LANG_VOICES, PIPER_TRIM_DB } from "./piper-voices.js";
import { PIPER_LANG_VOICES, PIPER_TRIM_DB } from "./piper-voices.js";

export function piperVoiceForLanguage(lang) {
  return PIPER_LANG_VOICES[lang] ? `piper:${PIPER_LANG_VOICES[lang]}` : null;
}

// Resolve once per invocation before setup. The selected voice, not the nominal
// cron or a second clock read, determines the narration engine for this run.
export function resolveRotationRun(date = new Date(), channelOffset = 0) {
  const language = pickTodaysLanguage(date);
  const voice = language === "en" ? pickTodaysVoice(date, channelOffset) : piperVoiceForLanguage(language);
  const narrationLanguage = voice?.startsWith("piper:")
    ? Object.keys(PIPER_LANG_VOICES).find((lang) => piperVoiceForLanguage(lang) === voice) || null
    : voice && language === "en" ? "en" : null;
  // Source scripts and base metadata are still written in English in this stage.
  return Object.freeze({ utcDate: date.toISOString().slice(0, 10), language, voice, narrationLanguage, metadataLanguage: "en" });
}

export function pickTodaysNarrationVoice(date = new Date(), channelOffset = 0) {
  return resolveRotationRun(date, channelOffset).voice;
}

async function synthesizeVoicePiper(text, outPath, voiceId) {
  const dir = process.env.PIPER_MODELS_DIR || "/tmp/piper-voices";
  const model = `${dir}/${voiceId}.onnx`;
  try {
    await fs.access(model);
  } catch {
    throw new Error(
      `Piper voice model missing: ${model}. The workflow step must download ` +
        `https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/<lang>/<locale>/<voice>/<quality>/${voiceId}.onnx before the run.`
    );
  }
  const py = [
    "import sys, wave",
    "from piper import PiperVoice",
    "v = PiperVoice.load(sys.argv[1])",
    "w = wave.open(sys.argv[2], 'wb')",
    "v.synthesize_wav(sys.argv[3], w)",
    "w.close()",
  ].join("\n");
  const { execFile } = await import("node:child_process");
  await new Promise((resolve, reject) => {
    execFile("python3", ["-c", py, model, outPath, text], { maxBuffer: 10 * 1024 * 1024 }, (err, _o, stderr) => {
      if (err) reject(new Error(`Piper failed: ${String(stderr || err.message).slice(0, 300)}`));
      else resolve();
    });
  });
  const lang = Object.keys(PIPER_LANG_VOICES).find((k) => PIPER_LANG_VOICES[k] === voiceId);
  const trim = PIPER_TRIM_DB[lang];
  const { execFile: ef } = await import("node:child_process");
  const args = trim
    ? ["-y", "-v", "error", "-i", outPath, "-af", `volume=${trim}dB`, `${outPath}.trim.wav`]
    : ["-v", "error", "-i", outPath, "-f", "null", "-"];
  await new Promise((resolve, reject) => {
    ef("ffmpeg", args, (err, _o, stderr) => (err ? reject(new Error(`Piper post-processing failed: ${String(stderr).slice(0, 200)}`)) : resolve()));
  });
  if (trim) await fs.rename(`${outPath}.trim.wav`, outPath);
  const probe = await new Promise((resolve, reject) => {
    ef("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", outPath], (err, stdout) =>
      err ? reject(new Error(`Piper duration probe failed`)) : resolve(Number(String(stdout).trim()))
    );
  });
  if (!(probe > 0)) throw new Error(`Piper produced no audio for ${voiceId} (${probe}s)`);
  return outPath;
}

// --- Public entry point -------------------------------------------------------------------
// Synthesizes `text` to speech and writes an audio file to `outPath`, using `voice` (a Kokoro
// voice id — see VOICE_POOL above) for every call. Callers should compute the voice ONCE per
// video via pickTodaysVoice() and pass the same value into every scene, so one video always has
// one consistent narrator; only the NEXT video's voice differs. Tries Kokoro (local, free)
// first; falls back to Fish Audio only if Kokoro fails after retries. Throws only if BOTH fail —
// the caller (generate-video.js) already treats that as "no narration for this scene" and falls
// back to captions-only, so this function doesn't need its own final fallback.
// Kokoro's phonemizer front-end treats a fully-uppercase word as an initialism and spells it
// letter by letter — correct for a real acronym ("AI" -> "A-I"), but wrong for a title written
// in all caps that's actually meant to be READ as a word, like the book title "AGE ONE" coming
// out as "A-G-E O-N-E" instead of "Age One". Real acronyms are kept as-is (via the whitelist
// below); every other all-caps word of 2+ letters is Title-Cased for speech only — this never
// touches the on-screen captions, which already force everything to uppercase independently in
// render.js's buildCaptionChunks, so this only changes what's spoken, not what's shown.
const ACRONYM_WHITELIST = new Set([
  "AI", "CEO", "CTO", "CFO", "COO", "ID", "IT", "PC", "TV", "US", "UK", "EU", "USA",
  "API", "SEO", "FAQ", "DIY", "ASAP", "ATM", "PDF", "URL", "CPU", "GPU", "RAM", "ROM",
  "USB", "WIFI", "GPS", "DNA", "HDL", "OK",
]);

// THE VOICE READS THE DISPLAY STRING (main, 2026-12-31). A rank is written "#10." because that is what
// belongs on screen, and the voice read the symbol: "hash ten", ten times in nine minutes. Dates
// written 2026-05-13 were read "2026 to 05 to 13", while other entries in the same script said
// "May 13, 2026" because a prose form happened to be used there. A stray timecode from the source
// data was spoken as "0:00:00". None of that is a writing problem: it is the display form being
// handed to the speech layer unchanged, on some paths and not others.
//
// One function now produces the speech form for every string that reaches the voice, so there is no
// second path to drift. The screen keeps the display form; only what is spoken changes.
const NUMBER_WORDS = [
  "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
  "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen",
  "nineteen", "twenty",
];

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

export function numberWord(n) {
  const value = Number(n);
  if (!Number.isFinite(value) || value < 0) return String(n);
  if (Number.isInteger(value) && value <= 20) return NUMBER_WORDS[value];
  return String(value);
}

// "#10." / "#10" -> "number ten". The hash is never spoken; the number is always a word, because
// "number 10" reads as a quantity in most voices and this is a countdown, not a statistic.
export function speechRanks(text) {
  return String(text ?? "").replace(/(^|[^\p{L}\p{N}])#\s?(\d{1,2})(?![\p{L}\p{N}])/gu, (m, lead, digits) => {
    return `${lead}number ${numberWord(digits)}`;
  });
}

// 2026-05-13 -> "May 13, 2026". Only a real calendar date is rewritten: an out-of-range month or day
// is left alone rather than turned into a plausible-sounding wrong date.
export function speechDates(text) {
  return String(text ?? "").replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (m, y, mo, d) => {
    const month = Number(mo);
    const day = Number(d);
    if (month < 1 || month > 12 || day < 1 || day > 31) return m;
    return `${MONTH_NAMES[month - 1]} ${day}, ${y}`;
  });
}

// A bare timecode ("0:00:00", "1:23:45", "08:15") is source data that leaked into a sentence. It is
// never worth speaking; remove it rather than read it aloud as numbers.
export function stripTimecodes(text) {
  return String(text ?? "")
    .replace(/\b\d{1,2}:\d{2}:\d{2}\b/g, "")
    .replace(/\b\d{1,2}:\d{2}\b(?!\s?(?:am|pm)\b)/gi, "")
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .trim();
}

// Brand and product spellings the speech layer should not take apart: "TV maze" is TVMaze, and
// "BBC i Player" is BBC iPlayer - both were spoken as separate words.
export function speechBrands(text) {
  return String(text ?? "")
    .replace(/\bTV\s?maze\b/gi, "TVMaze")
    .replace(/\bIMDb\b/gi, "IMDb")
    .replace(/\bBBC\s+i\s?player\b/gi, "BBC iPlayer")
    .replace(/\biPlayer\b/g, "iPlayer");
}

// The one entry point. Order matters: ranks before timecodes (so "#10" is never read as a time), and
// brands last so a brand containing digits or a colon is not mangled by an earlier rule.
export function toSpeechText(text) {
  let out = String(text ?? "");
  out = speechRanks(out);
  out = speechDates(out);
  out = stripTimecodes(out);
  out = speechBrands(out);
  return out;
}

function prepareNarrationText(text) {
  const spoken = toSpeechText(text);
  return spoken.replace(/\b[A-Z]{2,}\b/g, (word) => {
    if (ACRONYM_WHITELIST.has(word)) return word;
    return word.charAt(0) + word.slice(1).toLowerCase();
  });
}

let engineAnnounced = false; // logs which engine narrated the video exactly once per run, not once per scene
export async function synthesizeVoice(rawText, outPath, voice = pickTodaysVoice()) {
  const text = prepareNarrationText(rawText);
  if (String(voice).startsWith("piper:")) {
    const result = await withRetry("Piper TTS (local)", () => synthesizeVoicePiper(text, outPath, String(voice).slice(6)), 2, 1000);
    if (!engineAnnounced) {
      console.log("Narration engine: Piper (local, free).");
      engineAnnounced = true;
    }
    return result;
  }
  try {
    const result = await withRetry("Kokoro TTS (local)", () => synthesizeVoiceKokoro(text, outPath, voice), 2, 1000);
    if (!engineAnnounced) {
      console.log("Narration engine: Kokoro (local, free).");
      engineAnnounced = true;
    }
    return result;
  } catch (kokoroErr) {
    console.warn(`Kokoro TTS failed (${kokoroErr.message}), falling back to Fish Audio`);
    try {
      const result = await synthesizeVoiceFishAudio(text, outPath);
      if (!engineAnnounced) {
        console.log("Narration engine: Fish Audio (fallback).");
        engineAnnounced = true;
      }
      return result;
    } catch (fishErr) {
      throw new Error(`Both Kokoro (${kokoroErr.message}) and Fish Audio (${fishErr.message}) failed`);
    }
  }
}
