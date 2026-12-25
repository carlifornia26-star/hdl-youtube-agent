// A guessed rate must not cut real scenes (main, 2026-12-25). On 24 Dec the teaser voice was sized at
// the pessimistic 1.67 words/s guess, the model wrote 1,389 words, and applySpeechCeiling cut 16
// scenes to fit 620 seconds at 1.67. The remaining 1,031 words actually spoke at 2.71 words/s and the
// master landed at 394.1s, 86 seconds under the floor. A ceiling in seconds cannot be converted to
// words without a real rate, so with no measured rate the cut is skipped and the encoded-master
// seconds gate - the real one - decides.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { applySpeechCeiling, masterWordBudget } from "../scripts/runtime-budget.js";

test("a guessed rate cannot cut scenes", () => {
  const sceneWords = Array.from({ length: 46 }, () => 30); // 1,380 words
  const cut = applySpeechCeiling({ sceneWords, wordsPerSecond: 1.67, rateMeasured: false });
  assert.equal(cut.cut, false);
  assert.equal(cut.skippedForUnmeasuredRate, true);
  assert.equal(cut.afterWords, 1380);
});

test("a measured rate still cuts", () => {
  const sceneWords = Array.from({ length: 46 }, () => 30);
  const cut = applySpeechCeiling({ sceneWords, wordsPerSecond: 2.71, rateMeasured: true, ceilingSeconds: 300 });
  assert.equal(cut.cut, true);
});

test("the budget reports whether its rate is measured", () => {
  assert.equal(masterWordBudget("af_nicole").measured, true);
  assert.equal(masterWordBudget("bf_emma").measured, false); // no row yet
});

test("the teaser wires the measured flag through", () => {
  const src = readFileSync(new URL("../scripts/generate-video.js", import.meta.url), "utf8");
  assert.match(src, /rateMeasured: runtimeBudget\.measured !== false/);
});
