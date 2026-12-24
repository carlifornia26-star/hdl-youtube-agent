// The countdown format and the voice have to agree in one unit (main, 2026-12-22). A fixed ten-show
// countdown has per-role minimums summing to 1,270 words; a slow voice turns the 500s budget into a
// word ceiling below that. Both were true at once on run 50930706040, which is why a 13.5-minute
// master passed every gate. The run must refuse that combination instead of building it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { masterWordBudget } from "../scripts/runtime-budget.js";
import { formatFitsVoice, COUNTDOWN_SHOWS } from "../scripts/countdown-video.js";

const SRC = readFileSync(new URL("../scripts/countdown-video.js", import.meta.url), "utf8");

test("a slow measured voice cannot fit the fixed ten-show format, and says so with numbers", () => {
  const runtimeBudget = masterWordBudget("af_nicole"); // 1.67 words/s, measured on run 50930706040
  const ceiling = Math.ceil(runtimeBudget.targetWords * 1.025);
  const fit = formatFitsVoice({ runtimeBudget, maxTotalWords: ceiling });
  assert.equal(fit.fits, false);
  assert.equal(fit.showsCount, COUNTDOWN_SHOWS);
  assert.ok(fit.minWords > fit.ceilingWords, `${fit.minWords} format minimum must exceed the ${fit.ceilingWords}-word ceiling`);
  assert.ok(fit.floorSeconds > 500, "at that rate the format minimum alone runs well past the seconds budget");
});

test("a fast measured voice fits, so the guard is about the voice and not a blanket refusal", () => {
  const runtimeBudget = masterWordBudget("af_heart"); // 2.59 words/s, measured on teaser 50252179769
  const ceiling = Math.ceil(runtimeBudget.targetWords * 1.025);
  const fit = formatFitsVoice({ runtimeBudget, maxTotalWords: ceiling });
  assert.equal(fit.fits, true);
  assert.ok(fit.minWords <= fit.ceilingWords);
});

test("the refusal runs before research, clips and every AI call", () => {
  // The fixed ten-show guard is gone (main, 2026-12-24): the entry count is derived instead, and a
  // voice that cannot carry ten shows can still carry fewer. What must stay is that the decision
  // happens before research, clips or any AI call.
  const guard = SRC.indexOf("deriveEntryCount({ wordsPerSecond: runtimeBudget.wordsPerSecond, budgetSeconds: runtimeBudget.targetSeconds })");
  assert.ok(guard > 0, "the entry-count derivation must be called in the run");
  for (const later of ["await researchSeries(", "await generateCountdownScript(", "await fetchStockClip("]) {
    const at = SRC.indexOf(later);
    assert.ok(at > guard, `${later} must come after the format/voice guard`);
  }
  assert.match(SRC, /throw new Error\([\s\S]{0,400}this voice cannot carry the format/, "an unfit voice throws rather than warns");
});
