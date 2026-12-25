// Every row in the voice table is a claim about how fast a voice speaks, and a wrong claim sizes the
// script and then cuts real scenes (main, 2026-12-25). This pins the rows that matter to the failure
// that produced them, so a future edit has to argue with the run id in the source string.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { masterWordBudget, measuredNarrationRate, PESSIMISTIC_WPS } from "../scripts/runtime-budget.js";

const src = readFileSync(new URL("../scripts/runtime-budget.js", import.meta.url), "utf8");

test("am_liam has a row, sourced to the run that measured it", () => {
  const row = measuredNarrationRate("am_liam");
  assert.ok(row, "am_liam must have a measured row - it had none, which is why 1.67 was used");
  assert.equal(row.wps, 2.71);
  assert.match(row.source, /51710457262/);
  assert.match(row.source, /380\.1s of voice/);
});

test("the budget for am_liam now derives from its own measured rate", () => {
  const budget = masterWordBudget("am_liam");
  assert.equal(budget.measured, true);
  assert.equal(budget.wordsPerSecond, 2.71);
  assert.equal(budget.targetWords, Math.ceil(500 * 2.71));
  assert.match(budget.rateSource, /measured/);
});

test("the pessimistic fallback is still the lowest measured rate, and it is no longer what am_liam gets", () => {
  assert.equal(PESSIMISTIC_WPS, 1.67);
  assert.notEqual(masterWordBudget("am_liam").wordsPerSecond, PESSIMISTIC_WPS);
  const unmeasured = masterWordBudget("bf_emma");
  assert.equal(unmeasured.measured, false);
  assert.match(unmeasured.rateSource, /UNMEASURED VOICE/);
});

test("the row's comment keeps the failure it came from", () => {
  assert.match(src, /Teaser 51710457262 printed "Narration rate/);
  assert.match(src, /394\.1s, 85\.9s under the floor/);
});
