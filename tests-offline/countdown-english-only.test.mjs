// The countdown publishes in English every day (main, 2026-12-24). This lane never translated its
// script: voice.js still writes source scripts in English, so following the day rotation meant a
// Spanish, Arabic or Hindi piper voice reading English text, which is why those runs were held
// private. The rotation stays for lanes that do translate; this one stops following it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../scripts/countdown-video.js", import.meta.url), "utf8");

test("the countdown no longer follows the day rotation", () => {
  assert.equal(src.indexOf("resolveRotationRun("), -1, "the countdown must not resolve the day's rotation language");
  assert.match(src, /language: "en",\n\s+voice: pickTodaysVoice\(/, "the countdown's run must be English with a Kokoro voice");
});

test("a piper voice still gets its model, and the narrator override still wins", () => {
  assert.match(src, /startsWith\("piper:"\)\) await ensurePiperVoiceForDay/, "piper models are only downloaded for piper voices");
  const voice = readFileSync(new URL("../scripts/voice.js", import.meta.url), "utf8");
  assert.match(voice, /if \(process\.env\.KOKORO_VOICE\) return process\.env\.KOKORO_VOICE/);
});
