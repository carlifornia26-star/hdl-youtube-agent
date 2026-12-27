// The format is ten shows at three scenes each, and the budget derives the words from the seconds and
// the fitted voice. There is no entry-count derivation any more (main, 2026-12-27): it existed to
// answer "how many shows fit", and with the budget deriving the words any scene count fits any
// budget by construction. What is left to guard is quality, and that is the 80-word show band.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  COUNTDOWN_SHOWS,
  COUNTDOWN_CEILING_SECONDS,
  COUNTDOWN_MIN_SHOW_BAND_WORDS,
  countdownBudgetModel,
  countdownScenesForShows,
  requiredScenesPerShow,
  showBandGuard,
} from "../scripts/countdown-video.js";
import { MASTER_BUDGET_SECONDS, MASTER_TARGET_SECONDS, fittedVoiceFor } from "../scripts/runtime-budget.js";

const src = readFileSync(new URL("../scripts/countdown-video.js", import.meta.url), "utf8");
const fit = fittedVoiceFor("af_heart");

test("ten shows at three scenes each is 32 scenes and a 1,068-word budget", () => {
  assert.equal(COUNTDOWN_SHOWS, 10);
  assert.equal(requiredScenesPerShow(), 3);
  assert.equal(countdownScenesForShows(COUNTDOWN_SHOWS), 32);
  const model = countdownBudgetModel();
  assert.equal(model.words, 1068);
  assert.equal(model.projectedSeconds.toFixed(1), "499.7");
  assert.deepEqual(model.gate, { minWords: 1016, maxWords: 1379 });
  // The gate is measured on the projection at this scene count, not on a rate times a total.
  assert.equal(model.gate.maxWords, Math.floor((COUNTDOWN_CEILING_SECONDS - 32 * fit.countdownHoldSeconds) * fit.wps));
});

test("af_heart carries the format and a slower voice does not", () => {
  const ok = showBandGuard(countdownBudgetModel());
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.showBand, { min: 92, max: 112 });
  assert.ok(ok.showBand.min >= COUNTDOWN_MIN_SHOW_BAND_WORDS);
  // A slower voice shrinks the budget, the shows shrink with it, and the guard refuses it by name.
  const slow = showBandGuard(countdownBudgetModel({ fit: { wps: 1.9, countdownHoldSeconds: fit.countdownHoldSeconds } }));
  assert.equal(slow.ok, false);
  assert.ok(slow.shortfall > 0, `shortfall ${slow.shortfall}`);
  assert.match(src, /cannot carry the format/);
  assert.match(src, /words short of the/);
});

test("the role table is gone and nothing sums it into a second budget", () => {
  assert.equal(src.includes("COUNTDOWN_ROLE_WORDS"), false);
  assert.equal(src.includes("countdownWordBand"), false);
  assert.equal(src.includes("countdownCallBand"), false);
  assert.equal(src.includes("deriveEntryCount"), false);
  assert.equal(src.includes("scenesPerShowMinimum"), false);
  assert.equal(MASTER_BUDGET_SECONDS, 500);
  assert.equal(MASTER_TARGET_SECONDS, 480);
});
