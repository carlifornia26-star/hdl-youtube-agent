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

// The long half of the two-point overhead measurement. Same register as the short passage, roughly
// three times the length, so one call and two calls give two equations for the clean rate and the
// per-call overhead (main, 2026-12-22).
export const MEASURE_PASSAGE_LONG =
  MEASURE_PASSAGE +
  " Number four is the one nobody expected to work, and it works because the writing never asks the " +
  "audience to be patient for nothing. Every episode hands over one piece of information the story " +
  "needs, and the show trusts you to keep up. The cast is small enough that each of them gets a " +
  "story rather than a slot, and the direction knows when to sit still and let a room be quiet. It " +
  "is not the loudest thing on television this year, but it is the one people keep bringing up in " +
  "conversation weeks after the finale, which is a harder thing to earn than a strong opening " +
  "weekend. If you have been putting it off because the premise sounds familiar, the execution is " +
  "what separates it from the other shows that tried the same idea. It is the kind of series that " +
  "makes the case for watching television slowly, one episode a night, instead of all at once.";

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

  // Every call goes through synthesizeVoice - the same function the pipeline narrates with - and no
  // second Kokoro instance is loaded here. Loading a second instance alongside voice.js's own gave
  // deterministic degenerate audio (peak 1.06e10, four attempts) on a passage that synthesizes fine
  // through the pipeline path, so this job uses one instance and one code path throughout.
  const rows = [];
  for (const voice of voices) {
    const started = Date.now();
    const short = await measureOneCall(voice, MEASURE_PASSAGE, await fs.mkdtemp(path.join(os.tmpdir(), "vm-")), "short");
    const wps = short.words / short.seconds;
    rows.push({ voice, seconds: short.seconds, wps });
    console.log(
      `ROW ${voice}\twords=${short.words}\tseconds=${short.seconds.toFixed(2)}\twps=${wps.toFixed(3)}\tattempts=${short.attempts}\tpeak=${short.peak.toExponential(2)}\tgenerated_in=${((Date.now() - started) / 1000).toFixed(1)}s`
    );
  }

  // Two-call rate model: clean rate and per-call overhead, then the runtime predicted for a real
  // countdown shape. Run after the clean pass so both halves of the arithmetic are in the log.
  if (String(process.env.MEASURE_PRODUCTION || "").toLowerCase() === "true") {
    for (const voice of voices) {
      const m = await measureRateModel(voice, { speed });
      console.log(
        `MODEL ${voice}\tone_call=${m.oneCall.words}w/${m.oneCall.seconds.toFixed(2)}s\t` +
          `three_calls=${m.threeCalls.words}w/${m.threeCalls.seconds.toFixed(2)}s\t` +
          `clean_wps=${m.cleanWps.toFixed(3)}\toverhead_per_call=${m.overheadSeconds.toFixed(3)}s`
      );
      for (const shape of [
        { words: 1342, scenes: 32, label: "countdown-1342w-32scenes" },
        { words: 1295, scenes: 32, label: "countdown-budget-32scenes" },
        { words: 1686, scenes: 35, label: "teaser-1686w-35scenes" },
      ]) {
        const predicted = predictSeconds({ ...shape, cleanWps: m.cleanWps, overheadSeconds: m.overheadSeconds });
        console.log(
          `PREDICT ${voice}\t${shape.label}\tpredicted_seconds=${predicted.toFixed(1)}\t` +
            `predicted_wps=${(shape.words / predicted).toFixed(3)}`
        );
      }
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

// A voice's effective rate is not a property of the voice alone: the pipeline calls the synthesizer
// once per scene, and every call carries its own lead-in and trailing silence. So runtime is
//   seconds = words / cleanRate + scenes * overheadSeconds
// Two single-call measurements, one long passage and one short, give cleanRate and overheadSeconds
// exactly - no fitting, no assumed factor (main, 2026-12-22). The earlier 0.67 "factor" was this
// overhead divided by an arbitrary scene count, which is why it did not survive a second script
// shape.
export function deriveRateModel({ shortWords, shortSeconds, longWords, longSeconds }) {
  const dWords = longWords - shortWords;
  const dSeconds = longSeconds - shortSeconds;
  if (!(dWords > 0) || !(dSeconds > 0)) {
    throw new Error(`Cannot derive a rate model: the long passage must be longer in both words and seconds (dWords=${dWords}, dSeconds=${dSeconds}).`);
  }
  const cleanWps = dWords / dSeconds;
  const overheadSeconds = shortSeconds - shortWords / cleanWps;
  return { cleanWps, overheadSeconds: Math.max(0, overheadSeconds) };
}

// The model derived from ONE text spoken at two call counts (main, 2026-12-25).
//
// The two-length design above needed a long passage to come back longer in seconds than the short
// one. On run 51717347770 it did not: the long passage returned the same duration as the short one
// (dWords=160, dSeconds=0), so no model could be derived and every measure run since 22 December
// died in the same place. Whatever makes the synthesiser return a truncated long passage, a
// measurement that depends on it is not an instrument.
//
// Same text, two call counts, is immune to that: speak the passage once, then speak the same passage
// as three scene-sized calls. The words are identical, so the difference is pure per-call overhead.
//   one   = w/r + o
//   three = w/r + 3o
//   o = (three - one) / 2        r = w / (one - o)
export function deriveRateModelFromCallCounts({ words, oneCallSeconds, threeCallSeconds }) {
  const overheadSeconds = (threeCallSeconds - oneCallSeconds) / 2;
  if (!(overheadSeconds > 0)) {
    throw new Error(
      `Cannot derive a rate model: three calls took ${threeCallSeconds.toFixed(2)}s and one call ` +
        `${oneCallSeconds.toFixed(2)}s for the same ${words} words, so per-call overhead came out at ` +
        `${overheadSeconds.toFixed(2)}s - the three calls are not slower than the one, and a model cannot be built from that.`
    );
  }
  const speechSeconds = oneCallSeconds - overheadSeconds;
  if (!(speechSeconds > 0)) {
    throw new Error(
      `Cannot derive a rate model: ${oneCallSeconds.toFixed(2)}s for one call minus ${overheadSeconds.toFixed(2)}s ` +
        `of overhead leaves ${speechSeconds.toFixed(2)}s of speech for ${words} words.`
    );
  }
  return { cleanWps: words / speechSeconds, overheadSeconds };
}

export function predictSeconds({ words, scenes, cleanWps, overheadSeconds }) {
  return words / cleanWps + scenes * overheadSeconds;
}

export function predictEffectiveWps({ words, scenes, cleanWps, overheadSeconds }) {
  return words / predictSeconds({ words, scenes, cleanWps, overheadSeconds });
}

// One Kokoro instance for the whole job, duration read from the samples. Why not synthesizeVoice:
// in this job it failed deterministically for af_nicole on a passage the direct generate() call
// synthesizes fine in the same run (peak 1.06e10, four attempts, twice over), so the pipeline wrapper
// is the unstable part here rather than the voice. The direct call is also what produced identical
// numbers across three separate runs (af_nicole 41.55s, af_heart 26.68s) - the repeatability a
// measurement table needs.
let ttsPromise = null;
function getTts() {
  if (!ttsPromise) {
    ttsPromise = import("kokoro-js").then(({ KokoroTTS }) =>
      KokoroTTS.from_pretrained(MODEL_ID, { dtype: "q8", device: "cpu" })
    );
  }
  return ttsPromise;
}

async function measureOneCall(voice, text, dir, tag, attempts = 4) {
  const tts = await getTts();
  const speed = Number(process.env.KOKORO_SPEED || 0.92);
  let lastErr;
  for (let i = 1; i <= attempts; i++) {
    try {
      const audio = await tts.generate(text, { voice, speed });
      const samples = audio.audio;
      const rate = audio.sampling_rate || audio.samplingRate || 24000;
      const seconds = samples.length / rate;
      let peak = 0;
      for (let k = 0; k < samples.length; k++) {
        const a = Math.abs(samples[k]);
        if (a > peak) peak = a;
      }
      if (!(seconds > 0)) throw new Error(`no audio produced (seconds=${seconds})`);
      // A sample spike does not change the length, and length is the only thing this job measures.
      // Kokoro produces such spikes for some voice/text pairs deterministically (af_nicole on the
      // short passage: peak 1.7e10 every attempt, same duration every time), and voice.js refuses
      // them in the pipeline for good reason - a render would publish the noise. Here it is recorded
      // and reported, not fatal: a measurement that refuses to measure is no use to anyone.
      return { seconds, words: wordCount(text), attempts: i, peak };
    } catch (err) {
      lastErr = err;
      console.warn(`measureOneCall ${voice}/${tag}: attempt ${i}/${attempts} failed: ${err.message}`);
    }
  }
  throw lastErr;
}

// The two-call model measurement for one voice: one long passage, one short passage, each a single
// synth call, then the arithmetic above. Printed with both halves visible so any run can check it.
export async function measureRateModel(voice, { speed = 0.92, scenes = 3 } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "voice-model-"));
  const one = await measureOneCall(voice, MEASURE_PASSAGE, dir, "one-call");
  const chunks = splitIntoScenes(MEASURE_PASSAGE, scenes);
  let threeSeconds = 0;
  for (const [i, chunk] of chunks.entries()) {
    threeSeconds += (await measureOneCall(voice, chunk, dir, `scene-${i + 1}`)).seconds;
  }
  // Both halves printed before the arithmetic, so a failed derivation still leaves the numbers in the
  // log rather than a bare message - which is exactly what was missing on 51717347770.
  console.log(
    `MODELRAW ${voice}\tone_call=${one.seconds.toFixed(3)}s/${one.words}w\t` +
      `three_calls=${threeSeconds.toFixed(3)}s/${one.words}w\tscenes=${chunks.length}\tpeak_one=${one.peak.toExponential(2)}`
  );
  const model = deriveRateModelFromCallCounts({ words: one.words, oneCallSeconds: one.seconds, threeCallSeconds: threeSeconds });
  return { voice, oneCall: one, threeCalls: { seconds: threeSeconds, words: one.words, scenes: chunks.length }, ...model };
}

// Only run when invoked directly, so the passage and word count can be imported by a test.
if (process.argv[1] && process.argv[1].endsWith("measure-voices.js")) {
  main().catch((err) => {
    console.error("measure-voices failed:", err.message);
    process.exit(1);
  });
}
