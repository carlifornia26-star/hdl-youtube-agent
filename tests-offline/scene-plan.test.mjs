// The scene count is derived from the budget with the PESSIMISTIC observed yield (main, 2026-12-22).
// A nominal 50 words a scene planned 30 scenes for a 1,485-word budget; the generator wrote 24.3 a
// scene, run 51047054642 encoded 368.6s against a 480s floor and refused to publish. Undershoot
// fails the run and overshoot is trimmed by the speech ceiling, so the plan aims high on purpose.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deriveSceneCount, assertScenePlanFits, MIN_SCENE_WORDS, SCRIPT_SCENE_BAND_MAX } from "../scripts/cf-ai.js";
import { SCENE_YIELD_SEED_WORDS, SCENE_YIELD_FLOOR_WORDS } from "../scripts/scene-yield.js";
import { masterWordBudget, TEASER_CEILING_SECONDS } from "../scripts/runtime-budget.js";

const SRC = readFileSync(new URL("../scripts/cf-ai.js", import.meta.url), "utf8");

test("the scene count follows the budget divided by the observed yield", () => {
  assert.equal(deriveSceneCount(1485, 24), 62); // the 22 Dec budget at the observed 24.3 mean
  assert.equal(deriveSceneCount(1485, 31), 48); // the same budget at the post-repair mean
  assert.equal(deriveSceneCount(835, 24), 35); // an unmeasured voice at 1.67
  assert.equal(deriveSceneCount(300, 24), 13); // small budget, still above the band floor
  assert.equal(deriveSceneCount(100, 24), 12); // clamped up to the band floor
});

test("the band never caps the count below what the budget requires", () => {
  const scenes = deriveSceneCount(5000, 24);
  assert.equal(scenes, 208);
  assert.ok(scenes > SCRIPT_SCENE_BAND_MAX, "the count must exceed the band rather than be capped");
});

test("the divisor is floored so one broken run cannot plan an absurd count", () => {
  assert.equal(deriveSceneCount(1485, 1), Math.round(1485 / SCENE_YIELD_FLOOR_WORDS));
  assert.equal(deriveSceneCount(1485, 0), Math.round(1485 / SCENE_YIELD_SEED_WORDS));
});

test("a plan that cannot fit the ceiling is refused before any word is generated", () => {
  // A count far beyond what the budget supports, at a real voice's rate.
  assert.throws(
    () => assertScenePlanFits({ scenes: 200, yieldWords: 24, wordsPerSecond: 2.97, ceilingSeconds: TEASER_CEILING_SECONDS }),
    /over the 620s ceiling/
  );
  // The plan the run actually derives fits, and reports the floor-everywhere case too.
  const budget = masterWordBudget("af_heart");
  const scenes = deriveSceneCount(budget.targetWords, SCENE_YIELD_SEED_WORDS);
  const plan = assertScenePlanFits({
    scenes,
    yieldWords: SCENE_YIELD_SEED_WORDS,
    wordsPerSecond: budget.wordsPerSecond,
    ceilingSeconds: TEASER_CEILING_SECONDS,
  });
  assert.ok(plan.plannedSeconds <= TEASER_CEILING_SECONDS);
  assert.equal(plan.floorWords, scenes * MIN_SCENE_WORDS);
  assert.ok(plan.floorSeconds > plan.plannedSeconds, "the floor-everywhere case is reported, not used to refuse");
});

test("every measured and unmeasured voice gets a plan that fits", () => {
  for (const voice of ["af_heart", "af_nicole", "bm_george", "piper:fr_FR-siwis-medium"]) {
    const budget = masterWordBudget(voice);
    const scenes = deriveSceneCount(budget.targetWords, SCENE_YIELD_SEED_WORDS);
    assert.ok(scenes >= 12, `${voice}: ${scenes} scenes must clear the band floor`);
    const plan = assertScenePlanFits({
      scenes,
      yieldWords: SCENE_YIELD_SEED_WORDS,
      wordsPerSecond: budget.wordsPerSecond,
      ceilingSeconds: TEASER_CEILING_SECONDS,
    });
    assert.ok(plan.plannedSeconds <= TEASER_CEILING_SECONDS, `${voice}: the plan must fit the ceiling`);
  }
});

test("the prompt states computed numbers instead of asserting arithmetic", () => {
  assert.doesNotMatch(SRC, /36 scenes at \$\{perSceneTarget\} words is/, "the false arithmetic claim must be gone");
  assert.match(SRC, /const sceneCount = deriveSceneCount\(runtimeBudget\.targetWords, sceneYieldWords\)/);
  assert.match(SRC, /const sceneCountMax = sceneCount \+ 6;/);
  assert.match(SRC, /const perSceneTarget = perSceneWordTarget\(runtimeBudget\.targetWords, sceneCount, sceneYieldWords\)/);
});
