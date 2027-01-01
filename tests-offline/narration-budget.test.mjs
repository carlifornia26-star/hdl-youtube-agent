// R1+R2 offline fixture tests: narration-budget-aware top-ups + strengthened main-script
// word floor. No network: pure functions and source-level checks only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { topupScenesForRound, buildBonusScenesPrompt } from "../scripts/cf-ai.js";

const book = { title: "Test Book", angle: "testing" };

test("R1: wordBudget = ceil(shortfall x measured rate x 1.15)", () => {
  // ch3 2026-11-06 recorded shape: 440s built, 510s target, measured 2.37 w/s
  const r = topupScenesForRound([8.7, 8.7], 440, { targetSeconds: 510, narrationRate: 2.37 });
  assert.equal(r.shortfall, 70);
  assert.equal(r.wordBudget, Math.ceil(70 * 2.37 * 1.15)); // 191
  assert.equal(r.wordBudget, 191);
});

test("R1: fallback rate 2.4 w/s (mid of measured 2.26-2.61 range) when rate missing", () => {
  const r = topupScenesForRound([], 387, { targetSeconds: 510 });
  assert.equal(r.wordBudget, Math.ceil(123 * 2.4 * 1.15)); // 340
  const r0 = topupScenesForRound([], 387, { targetSeconds: 510, narrationRate: 0 });
  assert.equal(r0.wordBudget, r.wordBudget);
});

test("R1: scene-request sizing math unchanged (backward-compatible fields)", () => {
  const base = topupScenesForRound([7, 9, 8], 400, { targetSeconds: 510, roundFloor: 10, roundCap: 30 });
  const withRate = topupScenesForRound([7, 9, 8], 400, { targetSeconds: 510, roundFloor: 10, roundCap: 30, narrationRate: 2.5 });
  assert.equal(withRate.request, base.request);
  assert.equal(withRate.avgSceneSeconds, base.avgSceneSeconds);
  assert.equal(withRate.shortfall, base.shortfall);
});

test("R1: bonus prompt carries explicit countable budget when provided", () => {
  const p = buildBonusScenesPrompt(book, 12, [], { wordBudget: 340 });
  assert.match(p, /MUST total AT LEAST 340 words/);
  assert.match(p, /at least 45 words/);
  assert.match(p, /count your words/i);
});

test("R1: bonus prompt unchanged in shape when no budget (no budget language leaked)", () => {
  const p = buildBonusScenesPrompt(book, 12, []);
  assert.doesNotMatch(p, /WORD BUDGET RULE/);
  assert.match(p, /roughly 40-55 words/); // original rule preserved on the compat path
});

test("R1: covered-openings block still passed through", () => {
  const p = buildBonusScenesPrompt(book, 5, ["Some earlier opening line about testing."], { wordBudget: 100 });
  assert.match(p, /ALREADY COVERED/);
});

test("R2: the main-script prompt carries a stated scene count and a stated total", () => {
  const src = readFileSync(new URL("../scripts/cf-ai.js", import.meta.url), "utf8");
  // 2026-12-20: the single total was not checkable, so a per-scene number was added.
  // 2026-12-22 (main): the per-scene band turned out to be a floor for the model to undershoot, so it
  // is gone. The prompt states the scene count and the total words, and nothing per scene.
  assert.match(src, /Write exactly \$\{sceneCount\} scenes, totalling about \$\{runtimeBudget\.targetWords\} words/);
  assert.match(src, /THOSE ARE THE ONLY TWO LENGTH NUMBERS THAT MATTER/);
  assert.doesNotMatch(src, /THIS IS A PER-SCENE WORD REQUIREMENT, NOT A TOTAL/);
  // The 45-word floor still exists as the degenerate-scene rule, but nothing aims at it.
  assert.match(src, /export const MIN_SCENE_WORDS = 45;/);
});

test("guardrails: duration floor and gate wording unchanged", () => {
  const gv = readFileSync(new URL("../scripts/generate-video.js", import.meta.url), "utf8");
  assert.match(gv, /requireLongFormMaster\(uploadPath, "upload"\)/);
  const cf = readFileSync(new URL("../scripts/cf-ai.js", import.meta.url), "utf8");
  assert.match(cf, /targetSeconds = MASTER_TARGET_SECONDS/);
});

test("guardrails: no new AI call sites added by R1+R2 (counts = pre-R1R2 baseline)", () => {
  const cf = readFileSync(new URL("../scripts/cf-ai.js", import.meta.url), "utf8");
  const gv = readFileSync(new URL("../scripts/generate-video.js", import.meta.url), "utf8");
  // Counts verified identical to origin/main (pre-R1R2) at authoring: 6 / 4 / 0. Now 7 (2026-12-09): +1 = the single bounded closing-line regeneration call in regenerateClosingLine (8B, one call, never a loop; approved by main). Any further change to this number needs the same explicit approval.
  // 6 since 2027-01-01 (main): the title call and the keyword-fit call moved behind runCheapFirst,
  // which tries the 8B first and falls back once to the 70B. That replaces two direct 70B call sites
  // with one bounded wrapper, so the count falls rather than rises - the wrapper can never make more
  // than two model calls, and only when the cheap model fails.
  assert.equal((cf.match(/await run\(/g) || []).length, 6);
  // 5 since e647d22 (2026-12-08, approved by main): the one-shot 8B retry on Workers AI quota exhaustion.
  // 6 since 2026-12-20 (main's instruction after run 50610071403: "reject a scene under the minimum
  // and regenerate that scene rather than accepting it"): the single bounded script-quality repair
  // call in repairScriptQuality - one call, made only when a scene is short or repeats, never a loop.
  assert.equal((cf.match(/requestSceneScript\(/g) || []).length, 6);
  assert.equal((gv.match(/await run\(/g) || []).length, 0);
});
