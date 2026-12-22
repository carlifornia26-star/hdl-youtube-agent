// The scene count is derived from the budget (main, 2026-12-22). A fixed 36 scenes at a 45-word
// floor needs 1,620 words - 633s at the measured 2.56 words/s, over the 620s ceiling - and the old
// prompt asserted "36 scenes at 45 words is the 835-word budget", which is false by 785 words.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deriveSceneCount, assertScenePlanFits, MIN_SCENE_WORDS } from "../scripts/cf-ai.js";
import { masterWordBudget, TEASER_CEILING_SECONDS } from "../scripts/runtime-budget.js";

const SRC = readFileSync(new URL("../scripts/cf-ai.js", import.meta.url), "utf8");

test("the scene count follows the budget", () => {
  assert.equal(deriveSceneCount(1295), 26); // af_heart, measured 2.59 words/s
  assert.equal(deriveSceneCount(835), 17); // an unmeasured voice at 1.67
  assert.equal(deriveSceneCount(300), 12); // clamped up to the band floor
  assert.equal(deriveSceneCount(5000), 46); // clamped to the ceiling
});

test("a plan that cannot fit the ceiling is refused before any word is generated", () => {
  // The 22 Dec configuration: 36 scenes x 45 words at the measured median rate.
  assert.throws(
    () => assertScenePlanFits({ scenes: 36, wordsPerSecond: 2.56, ceilingSeconds: TEASER_CEILING_SECONDS }),
    /over the 620s ceiling/
  );
  // The derived plan for the same voice fits.
  const budget = masterWordBudget("af_heart");
  const plan = assertScenePlanFits({
    scenes: deriveSceneCount(budget.targetWords),
    wordsPerSecond: budget.wordsPerSecond,
    ceilingSeconds: TEASER_CEILING_SECONDS,
  });
  assert.ok(plan.plannedSeconds <= TEASER_CEILING_SECONDS);
});

test("every measured and unmeasured voice gets a plan that fits", () => {
  for (const voice of ["af_heart", "af_nicole", "bm_george", "piper:fr_FR-siwis-medium"]) {
    const budget = masterWordBudget(voice);
    const scenes = deriveSceneCount(budget.targetWords);
    assert.ok(scenes >= 12 && scenes <= 46, `${voice}: ${scenes} scenes must sit inside the band`);
    assert.ok(
      (scenes * MIN_SCENE_WORDS) / budget.wordsPerSecond <= TEASER_CEILING_SECONDS,
      `${voice}: ${scenes} scenes at the floor must fit the ceiling`
    );
  }
});

test("the prompt states computed numbers instead of asserting arithmetic", () => {
  // No hardcoded "N scenes at M words is X words" claim survives; the sentence is built from values.
  assert.doesNotMatch(SRC, /36 scenes at \$\{perSceneTarget\} words is/, "the false arithmetic claim must be gone");
  assert.match(SRC, /const sceneCount = deriveSceneCount\(runtimeBudget\.targetWords\)/);
  assert.match(SRC, /const perSceneTarget = perSceneWordTarget\(runtimeBudget\.targetWords, sceneCount\)/);
});
