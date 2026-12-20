import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MASTER_TARGET_SECONDS, masterWordBudget, checkUsableWordBudget } from "../scripts/runtime-budget.js";
import { buildCountdownScriptPrompt } from "../scripts/countdown-video.js";

test("the 480s floor stays, the budget sizes to 500s from each voice's measured rate", () => {
  assert.equal(MASTER_TARGET_SECONDS, 480);
  // 500s of margin over the floor, at the measured rate for each voice (2026-12-20, main).
  assert.equal(masterWordBudget("af_heart").targetWords, 1295); // 2.59 wps measured
  assert.equal(masterWordBudget("piper:hi_IN-pratham-medium").targetWords, 1485); // 2.97 wps measured
  assert.equal(masterWordBudget("piper:fr_FR-siwis-medium").targetWords, 1470); // 2.94 wps measured
  assert.equal(masterWordBudget("piper:es_ES-davefx-medium").targetWords, 1320); // unmeasured -> 2.64 baseline
  assert.match(masterWordBudget("piper:es_ES-davefx-medium").rateSource, /provisional/);
  assert.equal(masterWordBudget("af_heart").targetSeconds, 500);
  assert.equal(masterWordBudget("af_heart").floorSeconds, 480);
});

test("the cleaned-word budget sizes the measured shortfall without manipulating speed", () => {
  const budget = masterWordBudget("piper:hi_IN-pratham-medium");
  const teaser = checkUsableWordBudget(792, budget);
  assert.equal(teaser.missingWords, 693);
  assert.equal(Math.round(teaser.estimatedSeconds), 267);
  assert.equal(checkUsableWordBudget(961, budget).missingWords, 524);
  assert.equal(checkUsableWordBudget(1485, budget).missingWords, 0);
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
