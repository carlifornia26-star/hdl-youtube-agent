import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MASTER_TARGET_SECONDS, masterWordBudget, checkUsableWordBudget } from "../scripts/runtime-budget.js";
import { buildCountdownScriptPrompt } from "../scripts/countdown-video.js";

test("one 480-second master target with observed narrator-specific budgets", () => {
  assert.equal(MASTER_TARGET_SECONDS, 480);
  assert.equal(masterWordBudget("af_heart").targetWords, 1268);
  assert.equal(masterWordBudget("piper:hi_IN-pratham-medium").targetWords, 1426);
  assert.match(masterWordBudget("piper:es_ES-davefx-medium").rateSource, /provisional/);
});

test("the cleaned-word budget sizes the measured shortfall without manipulating speed", () => {
  const budget = masterWordBudget("piper:hi_IN-pratham-medium");
  const teaser = checkUsableWordBudget(792, budget);
  assert.equal(teaser.missingWords, 634);
  assert.equal(Math.round(teaser.estimatedSeconds), 267);
  assert.equal(checkUsableWordBudget(961, budget).missingWords, 465);
  assert.equal(checkUsableWordBudget(1426, budget).missingWords, 0);
});

test("countdown chunk asks for its share of the usable-word budget without adding scenes", () => {
  const shows = Array.from({length: 3}, (_, i) => ({ name: `Show ${i}`, genres: [] }));
  const prompt = buildCountdownScriptPrompt({ format: {title: () => "Test", brief: "Test"}, shows,
    includeIntro: true, includeOutro: false, targetWords: 450 });
  assert.match(prompt, /Output exactly 10 scenes/);
  assert.match(prompt, /between 450 and 473 words/);
});

test("both entries check usable words after repair and before the first scene is built", () => {
  for (const [file, marker] of [["generate-video.js", "await buildOneScene("], ["countdown-video.js", "await fetchStockClip("]]) {
    const code = readFileSync(new URL(`../scripts/${file}`, import.meta.url), "utf8");
    const repair = code.indexOf("const repair = repairRepeatedSentences(scenes)");
    const budget = code.indexOf("logUsableWordBudget(");
    const build = code.indexOf(marker);
    assert.ok(repair > 0 && budget > repair && build > budget, file);
  }
});
