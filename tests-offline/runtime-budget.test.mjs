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
  // Unmeasured voices no longer inherit a family baseline (main, 2026-12-22): af_nicole had no row,
  // inherited 2.64, spoke at 1.67, and published a 13.5-minute video. The unknown is sized at the
  // lowest rate actually observed, so it lands short and gets extended rather than long.
  const unmeasured = masterWordBudget("piper:es_ES-davefx-medium");
  assert.equal(unmeasured.targetWords, 835); // ceil(500 x 1.67 pessimistic)
  assert.match(unmeasured.rateSource, /UNMEASURED VOICE/);
  assert.equal(masterWordBudget("af_nicole").targetWords, 835); // measured at 1.67 (single sample)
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
  // The floor is the call's role minimum and the ceiling is its role maxima scaled by the budget
  // factor (main, 2026-12-26), both read from the role table so a role change moves them together
  // (main, 2026-12-27): intro 20-40, three shows at 120-200 each, so 380 words of minimums and 640
  // of maxima, and a 450-word target scales the maxima to 758.
  assert.match(prompt, /between 380 and 758 words/);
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
