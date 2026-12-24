// Words per scene is a checked input, not a diagnostic (main, 2026-12-24). Three countdown runs on
// the same prompt wrote 37, 45 and 65 words a scene: the 37 needed no correction at all, the 65
// forced a 44% clamp and five dropped scenes with a rank reveal among them. A call that overshoots
// its band is now a failed generation and is asked again, and a second overshoot fails the run.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { countdownCallBand, callOvershoot, COUNTDOWN_CALL_OVERSHOOT_LIMIT } from "../scripts/countdown-video.js";

const src = readFileSync(new URL("../scripts/countdown-video.js", import.meta.url), "utf8");

test("the call band is the same number the prompt states", () => {
  const band = countdownCallBand({ chunkShows: 3, includeIntro: true, includeOutro: false, targetWords: 400 });
  assert.equal(band.min, 400);
  assert.equal(band.max, 420);
  assert.match(src, /const band = countdownCallBand\(\{ chunkShows: shows\.length, includeIntro, includeOutro, targetWords \}\);/);
});

test("a call at the 20 Dec shape passes and the 23 Dec shape fails", () => {
  const band = countdownCallBand({ chunkShows: 3, includeIntro: true, includeOutro: false, targetWords: 400 });
  // 20 Dec: 37 words a scene over 10 scenes = 370, inside the band.
  assert.equal(callOvershoot({ words: 370, band }).over, false);
  // 23 Dec: 65 words a scene over 10 scenes = 650, well past the limit.
  assert.equal(callOvershoot({ words: 650, band }).over, true);
});

test("the limit is a small margin over the stated maximum, not a second budget", () => {
  const band = { min: 400, max: 420 };
  const ceiling = Math.round(420 * (1 + COUNTDOWN_CALL_OVERSHOOT_LIMIT));
  assert.equal(callOvershoot({ words: ceiling, band }).over, false);
  assert.equal(callOvershoot({ words: ceiling + 1, band }).over, true);
});

test("an overshoot is retried once with a stricter instruction, and a second overshoot fails the run", () => {
  assert.match(src, /HARD LIMIT: your previous answer came back at /);
  assert.match(src, /overshot its band: \$\{callWords\} words against a \$\{callBand\.min\}-\$\{callBand\.max\} band/);
  assert.match(src, /let prompt = buildCountdownScriptPrompt\(/);
});

test("every generation call logs its words per scene and its band", () => {
  assert.match(src, /words=\$\{callWords\} words_per_scene=\$\{perScene\}/);
  assert.match(src, /band=\$\{callBand\.min\}-\$\{callBand\.max\} overshoot=/);
});
