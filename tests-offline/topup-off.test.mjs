// Offline fixture test for the 2026-12-14 decision (main, after run 49191794620): the bonus
// top-up round is OFF, and a cut that comes in under the 510s target publishes instead of
// failing. That run had a complete 36-scene 883-word script, clips that passed the 1080p60
// gate and a ~6-minute cut, then died on a Workers AI 429/4006 inside the top-up call and
// published nothing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const SRC = readFileSync(new URL("../scripts/generate-video.js", import.meta.url), "utf8");

// Run the REAL top-up loop text with mocks, exactly as topup-continue.test.mjs does, but with
// the production value of MAX_TOPUP_ROUNDS for this build (0 while TOPUP_ENABLED is false).
function extractLoop(src) {
  const start = src.indexOf("let topupRound = 0;");
  const end = src.indexOf("\n\n  // Check the FINAL cut");
  assert.notEqual(start, -1, "top-up loop start not found");
  assert.notEqual(end, -1, "top-up loop end marker not found");
  return src.slice(start, end);
}

function runLoop(deps) {
  const wrapper = `
    const { topupScenesForRound, sanitizeScenePauses, generateBonusScenes,
            repairRepeatedSentences, wordCount, buildOneScene, console } = deps;
    let { built, totalSeconds, measuredNarrationRate, nextSceneIndex } = deps.state;
    const { TARGET_MIN_SECONDS, MAX_TOPUP_ROUNDS, TOPUP_SCENES_PER_ROUND,
            TOPUP_MAX_SCENES_PER_ROUND, book } = deps;
    ${extractLoop(SRC)}
    return { built, totalSeconds, topupRound };
  `;
  return new Function("deps", `return (async () => { ${wrapper} })()`)(deps);
}

test("top-up is disabled in this build and the loop is a no-op", async () => {
  assert.match(SRC, /const TOPUP_ENABLED = false;/, "TOPUP_ENABLED must be false");
  assert.match(SRC, /MAX_TOPUP_ROUNDS = TOPUP_ENABLED \? \(LOW_AI_CHANNEL \? 1 : 2\) : 0;/, "MAX_TOPUP_ROUNDS derives from TOPUP_ENABLED");
  let calls = 0;
  const silent = { log() {}, warn() {}, error() {} };
  const state = {
    built: Array.from({ length: 36 }, (_, i) => ({ line: `line ${i}`, duration: 9 })),
    totalSeconds: 334,
    measuredNarrationRate: 2.64,
    nextSceneIndex: 40,
  };
  const out = await runLoop({
    state,
    console: silent,
    TARGET_MIN_SECONDS: 510,
    MAX_TOPUP_ROUNDS: 0, // the production value while TOPUP_ENABLED is false
    TOPUP_SCENES_PER_ROUND: 10,
    TOPUP_MAX_SCENES_PER_ROUND: 30,
    book: {},
    topupScenesForRound: () => ({ avgSceneSeconds: 9, shortfall: 176, request: 10, wordBudget: 400 }),
    sanitizeScenePauses: (x) => x,
    generateBonusScenes: async () => { calls++; return []; },
    repairRepeatedSentences: (x) => x,
    wordCount: (t) => String(t).split(/\s+/).length,
    buildOneScene: async () => { throw new Error("must not build a bonus scene while top-up is off"); },
  });
  assert.equal(calls, 0, "zero bonus-scene calls while the top-up is off");
  assert.equal(out.topupRound, 0, "no round is entered");
  assert.equal(out.totalSeconds, 334, "the cut is left exactly as the main script built it");
});

test("a short cut publishes: the 510s refusal is behind ALLOW_SHORT_PUBLISH and logged loudly", () => {
  assert.match(SRC, /const ALLOW_SHORT_PUBLISH = true;/, "short publish is enabled");
  assert.match(SRC, /DURATION SHORTFALL:/, "the shortfall is logged with the real numbers");
  assert.match(SRC, /if \(!ALLOW_SHORT_PUBLISH\) \{\s*throw new Error\(\s*`Duration invariant violated/, "the old refusal survives only behind the flag");
  const shortfall = SRC.indexOf("DURATION SHORTFALL:");
  const firstUpload = SRC.indexOf("uploadVideo({");
  assert.ok(shortfall > -1 && firstUpload > -1, "shortfall log and upload call both present");
  assert.ok(shortfall < firstUpload, "the shortfall is logged before the upload, not after");
});

test("the published runtime is probed on the encoded master and recorded on the manifest", () => {
  assert.match(SRC, /PUBLISHED RUNTIME: \$\{publishedSeconds\.toFixed\(1\)\}s/, "published runtime is logged");
  assert.match(SRC, /publishedSeconds = await probeDuration\(finalMasterPath\)/, "the number comes from the master, not the scene sum");
  assert.match(SRC, /published_runtime_seconds: Math\.round\(publishedSeconds\)/, "manifest carries the published runtime");
  const probe = SRC.indexOf("PUBLISHED RUNTIME:");
  const firstUpload = SRC.indexOf("uploadVideo({");
  assert.ok(probe < firstUpload, "the runtime is logged before the upload call");
});

test("a quota-exhausted top-up is non-fatal if the round is ever switched back on", () => {
  const quotaHandling = SRC.match(/if \(e2?\?\.quotaExhausted\) \{/g) || [];
  assert.equal(quotaHandling.length, 2, "both top-up failure paths handle quota exhaustion explicitly");
  assert.ok(!/if \(e2?\?\.quotaExhausted\) throw e2?;/.test(SRC), "no quota path throws out of the run");
});
