// Can this voice carry the format (main, 2026-12-22, reshaped 2026-12-27)? It used to be a
// feasibility question - the format's role minimums against the words a voice could speak in 500s -
// but with the budget deriving the words any scene count fits any budget by construction. What is
// left is quality: a slower voice shrinks the budget, the shows shrink with it, and below an 80-word
// show band an entry stops being an entry. The run refuses that voice instead of building it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  COUNTDOWN_MIN_SHOW_BAND_WORDS,
  countdownBudgetModel,
  showBandGuard,
} from "../scripts/countdown-video.js";
import { fittedVoiceFor } from "../scripts/runtime-budget.js";

const SRC = readFileSync(new URL("../scripts/countdown-video.js", import.meta.url), "utf8");
const afHeart = fittedVoiceFor("af_heart");

test("af_heart carries the format and its show band clears the 80-word floor", () => {
  const guard = showBandGuard(countdownBudgetModel());
  assert.equal(guard.ok, true);
  assert.deepEqual(guard.showBand, { min: 92, max: 112 });
  assert.ok(guard.showBand.min >= COUNTDOWN_MIN_SHOW_BAND_WORDS);
});

test("a slower voice is refused by name and by how much it falls short", () => {
  // af_nicole's measured 1.67 words/s, from run 50930706040.
  const slow = showBandGuard(countdownBudgetModel({ fit: { wps: 1.67, countdownHoldSeconds: afHeart.countdownHoldSeconds } }));
  assert.equal(slow.ok, false);
  assert.ok(slow.showBand.min < COUNTDOWN_MIN_SHOW_BAND_WORDS);
  assert.equal(slow.shortfall, COUNTDOWN_MIN_SHOW_BAND_WORDS - slow.showBand.min);
  // The refusal in main() names the narrator, the band and the shortfall before any AI call.
  assert.match(SRC, /cannot carry the format/);
  assert.match(SRC, /words short of the ` \+\n        `\$\{guard\.minimum\}-word floor/);
});

test("a faster voice keeps the band above the floor, so the guard is about the voice", () => {
  const fast = showBandGuard(countdownBudgetModel({ fit: { wps: 3.2, countdownHoldSeconds: afHeart.countdownHoldSeconds } }));
  assert.equal(fast.ok, true);
  assert.ok(fast.showBand.min > 92);
});
