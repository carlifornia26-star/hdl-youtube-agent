// Measure every Kokoro voice in the rotation on ONE fixed passage, so the words-per-second table
// in runtime-budget.js is data instead of a guess (main, 2026-12-22).
//
// Why this exists: af_heart was the only one of the eleven English voices with a measured rate, so
// "prefer a voice that can carry a ten-show countdown" had exactly one qualifying candidate - which
// is not a preference, it is the same voice every night. The other voices were sized from a family
// baseline, and af_nicole proved what that costs: sized at 2.64 words/s, spoke at 1.67, and
// produced a 13.5-minute countdown that passed every gate.
//
// Kokoro runs locally on CPU, so this costs no API quota, no model call and no upload. It narrates
// the same passage in every voice at the production speed and prints a row per voice:
//   voice <TAB> words <TAB> seconds <TAB> words-per-second
// Paste the rows into MEASURED_VOICE_WPS with the run id as the source. The passage is exported
// below and recorded in that table's comment: a rate without the text it was measured on is a number
// nobody can check later.
//
// Env: KOKORO_SPEED (default 0.92 - the same default synthesizeVoiceKokoro uses, so the numbers
// describe the audio the pipeline actually produces), VOICES (optional comma list, default all).
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { VOICE_POOL, synthesizeVoice } from "./voice.js";
import { probeDuration } from "./render.js";

export const MEASURE_PASSAGE =
  "Number seven on our list is a series that arrived with very little warning and quietly became one " +
  "of the most talked about shows of the year. It builds slowly, and that patience pays off, because " +
  "the second half earns every moment it sets up. The performances carry it, especially in the " +
  "quieter scenes, where a single look does more work than a page of dialogue. If you have been " +
  "waiting for something to watch next, this one rewards the time you give it, and it is the kind of " +
  "show that stays with you for a few days after the final episode.";

const MODEL_ID = "onnx-community/Kokoro-82M-v1.0-ONNX";

function wordCount(text) {
  return String(text).split(/\s+/).filter(Boolean).length;
}

async function main() {
  const words = wordCount(MEASURE_PASSAGE);
  const speed = Number(process.env.KOKORO_SPEED || 0.92);
  const wanted = String(process.env.VOICES || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const voices = wanted.length ? wanted : VOICE_POOL;

  console.log(`MEASURE speed=${speed} words=${words} voices=${voices.length}`);
  console.log(`PASSAGE ${JSON.stringify(MEASURE_PASSAGE)}`);

  const { KokoroTTS } = await import("kokoro-js");
  const tts = await KokoroTTS.from_pretrained(MODEL_ID, { dtype: "q8", device: "cpu" });

  const rows = [];
  for (const voice of voices) {
    const started = Date.now();
    const audio = await tts.generate(MEASURE_PASSAGE, { voice, speed });
    const samples = audio.audio;
    const rate = audio.sampling_rate || audio.samplingRate || 24000;
    const seconds = samples.length / rate;
    const wps = words / seconds;
    rows.push({ voice, seconds, wps });
    console.log(
      `ROW ${voice}\twords=${words}\tseconds=${seconds.toFixed(2)}\twps=${wps.toFixed(3)}\tgenerated_in=${((Date.now() - started) / 1000).toFixed(1)}s`
    );
  }

  // Production-shaped pass: same voices, scene-sized calls, words against finished runtime. Run
  // after the clean pass so the two numbers for the same voice sit next to each other and the
  // non-speech share is visible per voice rather than assumed uniform (main, 2026-12-22).
  if (String(process.env.MEASURE_PRODUCTION || "").toLowerCase() === "true") {
    for (const voice of voices) {
      const p = await measureProduction(voice, { speed });
      console.log(
        `PROD ${voice}\twords=${p.words}\tscenes=${p.scenes}\tvoice_seconds=${p.voiceSeconds.toFixed(2)}\t` +
          `finished_seconds=${p.finishedSeconds.toFixed(2)}\tfinished_wps=${p.finishedWps.toFixed(3)}\t` +
          `clean_wps=${p.cleanWps.toFixed(3)}\tnon_speech_share=${(p.nonSpeechShare * 100).toFixed(1)}%`
      );
    }
  }

  rows.sort((a, b) => b.wps - a.wps);
  console.log("SUMMARY fastest_to_slowest=" + rows.map((r) => `${r.voice}:${r.wps.toFixed(2)}`).join(" "));
  const slowest = rows[rows.length - 1];
  console.log(
    `SUMMARY pessimistic=${slowest.wps.toFixed(3)} (${slowest.voice}) - an unmeasured voice should be sized here until it has its own row`
  );
}

// Split the passage into the number of scene-sized chunks the pipeline would actually speak as
// separate calls, so per-call and per-scene overhead is reproduced instead of measured once.
export function splitIntoScenes(text, count = 3) {
  const sentences = String(text).match(/[^.!?]+[.!?]+/g) || [String(text)];
  const groups = Math.max(1, Math.min(count, sentences.length));
  const base = Math.floor(sentences.length / groups);
  const remainder = sentences.length % groups;
  const out = [];
  let i = 0;
  for (let g = 0; g < groups; g++) {
    const take = base + (g < remainder ? 1 : 0);
    out.push(sentences.slice(i, i + take).join(" ").trim());
    i += take;
  }
  return out.filter(Boolean);
}

// The scene duration the pipeline actually uses: voice audio plus the per-scene pad, clamped the
// same way buildScene clamps it (countdown-video.js MIN_SCENE_SECONDS/MAX_SCENE_SECONDS).
export function sceneSeconds(voiceSeconds, { padSeconds = 0.3, minSeconds = 4, maxSeconds = 45 } = {}) {
  return Math.min(maxSeconds, Math.max(minSeconds, voiceSeconds + padSeconds));
}

// Production-shaped measurement (main, 2026-12-22): narrate the passage as separate scene-sized
// calls through the same synthesizeVoice the pipeline uses, then measure words against the finished
// runtime those scenes produce - not against the clean synthesis of one long block. This is the
// quantity every row in MEASURED_VOICE_WPS describes, and the quantity the seconds gate checks.
export async function measureProduction(voice, { scenes = 3, speed = 0.92 } = {}) {
  const chunks = splitIntoScenes(MEASURE_PASSAGE, scenes);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "voice-measure-"));
  let voiceSeconds = 0;
  let finishedSeconds = 0;
  for (let i = 0; i < chunks.length; i++) {
    const out = path.join(dir, `${voice}-${i}.wav`);
    await synthesizeVoice(chunks[i], out, voice);
    const seconds = await probeDuration(out);
    voiceSeconds += seconds;
    finishedSeconds += sceneSeconds(seconds);
  }
  const words = wordCount(MEASURE_PASSAGE);
  return {
    voice,
    scenes: chunks.length,
    words,
    voiceSeconds,
    finishedSeconds,
    cleanWps: words / voiceSeconds,
    finishedWps: words / finishedSeconds,
    nonSpeechShare: 1 - voiceSeconds / finishedSeconds,
  };
}

// Only run when invoked directly, so the passage and word count can be imported by a test.
if (process.argv[1] && process.argv[1].endsWith("measure-voices.js")) {
  main().catch((err) => {
    console.error("measure-voices failed:", err.message);
    process.exit(1);
  });
}
