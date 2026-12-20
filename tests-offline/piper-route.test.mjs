// The narration engine for the language rotation (main, 2026-12-14): Piper carries every
// non-English day, Kokoro stays the English narrator. Kokoro's multilingual voices are not usable
// because kokoro-js phonemizes only English (measured: Spanish transcribed as gibberish, Chinese as
// an English loop, Hindi as 0.6s of clipped near-silence).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PIPER_LANG_VOICES, piperVoiceForLanguage } from "../scripts/voice.js";

const SRC = readFileSync(new URL("../scripts/voice.js", import.meta.url), "utf8");
// 2026-12-20: the voice map and the trim table moved to the dependency-free scripts/piper-voices.js
// so the daily piper smoke test can read them on a runner with no npm install. voice.js re-exports
// them, and still applies the trim itself.
const VOICES_SRC = readFileSync(new URL("../scripts/piper-voices.js", import.meta.url), "utf8");

test("every rotation language except English and Bengali has a Piper voice", () => {
  for (const lang of ["es", "pt", "fr", "zh", "hi", "ar", "ru"]) {
    assert.ok(PIPER_LANG_VOICES[lang], `${lang} must have a Piper voice`);
    assert.equal(piperVoiceForLanguage(lang), `piper:${PIPER_LANG_VOICES[lang]}`);
  }
  // Bengali has no free local voice licensed for commercial use; French stands in on Sunday.
  assert.equal(piperVoiceForLanguage("bn"), null);
  // English stays on Kokoro.
  assert.equal(piperVoiceForLanguage("en"), null);
});

test("Arabic and Russian are trimmed at synthesis, not left to normalisation", () => {
  assert.match(VOICES_SRC, /PIPER_TRIM_DB = \{ ar: -3, ru: -3 \}/, "full-scale Piper voices get a -3dB trim");
  assert.match(SRC, /volume=\$\{trim\}dB/, "the trim is applied with ffmpeg after synthesis");
});

test("a missing voice model fails with the download it needs, not a mystery", async () => {
  process.env.PIPER_MODELS_DIR = "/nonexistent-piper-dir";
  const { synthesizeVoice } = await import("../scripts/voice.js");
  await assert.rejects(
    () => synthesizeVoice("hola", "/tmp/never.wav", "piper:es_ES-davefx-medium"),
    /Piper voice model missing[\s\S]*piper-voices/,
    "the error names the model path and the download source"
  );
});

test("the English path is untouched: Kokoro first, Fish only as fallback", () => {
  assert.match(SRC, /const VOICE_POOL = \[/, "the English voice pool is unchanged");
  assert.match(SRC, /withRetry\("Kokoro TTS \(local\)"/, "Kokoro is still the primary path");
  assert.match(SRC, /falling back to Fish Audio/, "the Fish fallback is unchanged");
  // no Kokoro voice-table bypass in production: that path produced unusable audio
  assert.ok(!/_validate_voice\s*=/.test(SRC), "no Kokoro validation bypass ships");
});
