// Two totals and no band (main, 2026-12-22). The model anchors on the smallest number it is given and
// undershoots it: 24 words written for a 50-55 band, 34 for 45-55, 17 for 24-34, about 0.65 of the
// bottom every time. A band gives it a floor to hide under, so the prompt now states a scene count
// and a total and nothing per scene. The count is still derived from the observed yield, with no
// floor under the yield and an absurd-count cap instead.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deriveSceneCount, deriveScenePlan, assertScenePlanFits, SCRIPT_SCENE_PLAN_MAX } from "../scripts/cf-ai.js";
import { SCENE_YIELD_SEED_WORDS } from "../scripts/scene-yield.js";
import { masterWordBudget, TEASER_CEILING_SECONDS } from "../scripts/runtime-budget.js";

const SRC = readFileSync(new URL("../scripts/cf-ai.js", import.meta.url), "utf8");

test("the scene count follows the budget divided by the observed yield", () => {
  assert.equal(deriveSceneCount(1485, 24), 62);
  assert.equal(deriveSceneCount(1485, 17.1), 87); // what the generator actually wrote on 22 Dec
  assert.equal(deriveSceneCount(1315, 17), 77); // main's own example
  assert.equal(deriveSceneCount(100, 24), 12); // clamped up to the plan floor
});

test("there is no floor under the yield, only a cap on an absurd count", () => {
  assert.equal(deriveSceneCount(1485, 1), SCRIPT_SCENE_PLAN_MAX);
  assert.equal(deriveSceneCount(1485, 0.2), SCRIPT_SCENE_PLAN_MAX);
  assert.equal(deriveSceneCount(5000, 17), SCRIPT_SCENE_PLAN_MAX);
  assert.ok(SCRIPT_SCENE_PLAN_MAX >= 120, "the cap is a sanity guard, not a planning limit");
});

test("the plan gives the prompt two numbers and nothing per scene", () => {
  const plan = deriveScenePlan(1315, 17);
  assert.equal(plan.scenes, 77);
  assert.equal(plan.targetWords, 1315);
  assert.equal(plan.perScene, 17); // the implied average, for the repair's length target only
});

test("a plan that cannot fit the ceiling is refused before any word is generated", () => {
  assert.throws(
    () => assertScenePlanFits({ scenes: 200, yieldWords: 24, wordsPerSecond: 2.97, ceilingSeconds: TEASER_CEILING_SECONDS }),
    /over the 620s ceiling/
  );
  const budget = masterWordBudget("af_heart");
  const scenes = deriveSceneCount(budget.targetWords, SCENE_YIELD_SEED_WORDS);
  const plan = assertScenePlanFits({
    scenes,
    yieldWords: SCENE_YIELD_SEED_WORDS,
    wordsPerSecond: budget.wordsPerSecond,
    ceilingSeconds: TEASER_CEILING_SECONDS,
  });
  assert.ok(plan.plannedSeconds <= TEASER_CEILING_SECONDS);
});

test("the prompt states two totals and no per-scene band", () => {
  assert.match(SRC, /Write exactly \$\{sceneCount\} scenes, totalling about \$\{runtimeBudget\.targetWords\} words/);
  assert.match(SRC, /const plan = deriveScenePlan\(runtimeBudget\.targetWords, sceneYieldWords\);/);
  assert.doesNotMatch(SRC, /every single scene's line must be between/, "the per-scene band must be gone");
  assert.doesNotMatch(SRC, /36 scenes at \$\{perSceneTarget\} words is/, "the false arithmetic claim must stay gone");
});

test("a repair that errors stops the run instead of being swallowed", () => {
  // Run 51067898871 caught a ReferenceError from the repair, logged it as non-fatal, and then
  // reported numbers for a script that had never been repaired (main, 2026-12-22).
  const src = readFileSync(new URL("../scripts/generate-video.js", import.meta.url), "utf8");
  assert.match(src, /refusing to continue with an un-repaired script/);
  assert.match(src, /throw new Error\(`Script quality repair errored: \$\{e\.message\}`\)/);
  assert.doesNotMatch(src, /Script quality repair failed \(non-fatal, script unchanged\)/);
});

test("the repair is a repeat and degenerate-line fixer, not a length lever", () => {
  // Run 51076262453: 30 length offenders, four batches, 30 rewrites refused as no better. The
  // repair no longer fires on scenes that are merely under the plan average (main, 2026-12-22).
  const src = readFileSync(new URL("../scripts/generate-video.js", import.meta.url), "utf8");
  assert.match(src, /minWords: REPAIR_DEGENERATE_WORDS/);
  assert.doesNotMatch(src, /minWords: repairTargetWords/);
  assert.match(src, /Script quality repair scope: repeats, repeated openings/);
});

test("the regenerated closing line cannot introduce a repeat", () => {
  // The final gate refused run 51076262453 because the closing regeneration rewrote the last scene
  // into a sentence scene 44 had already spoken. The candidate is now judged before it is kept.
  const src = readFileSync(new URL("../scripts/generate-video.js", import.meta.url), "utf8");
  assert.match(src, /const candidate = built\.map\(\(s, i\) => \(i === lastIdx \? \{ \.\.\.s, line: regen\.line \} : s\)\);/);
  assert.match(src, /if \(repeatedSpokenSentences\(candidate\)\.length > finalRepeats\.length\) \{/);
  assert.match(src, /Keeping the original closing scene\./);
});
