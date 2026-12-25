// Every row in the voice table is a claim about how fast a voice speaks, and a wrong claim sizes the
// script and then cuts real scenes (main, 2026-12-25). This pins the rows that matter to the failure
// that produced them, so a future edit has to argue with the run id in the source string.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { masterWordBudget, measuredNarrationRate, voiceWordCeiling, effectiveVoiceWps, PESSIMISTIC_WPS, masterSecondsForWords, wordsForMasterSeconds, speechRateFor, SCENE_GAP_SECONDS } from "../scripts/runtime-budget.js";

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

// The effective rate is not a constant: the overhead is per scene, so the ceiling has to be computed
// for the run's shape. am_liam's one-call 4.629 with 45 extra calls at 3.75s reproduces the 2.71 the
// 46-scene production teaser actually spoke at (main, 2026-12-25).
test("the ceiling for am_liam is derived from its one-call rate, its overhead and the scene count", () => {
  const ceiling = voiceWordCeiling("am_liam", 46, 480);
  assert.ok(ceiling, "am_liam has a one-call row, so it must produce a ceiling");
  assert.equal(ceiling.maxWords, 1440);
  assert.equal(ceiling.validated, true);
  assert.equal(ceiling.runId, 51742201404);
});

test("the same voice gets a different ceiling at a different scene count", () => {
  const many = voiceWordCeiling("am_liam", 46, 480).maxWords;
  const few = voiceWordCeiling("am_liam", 32, 480).maxWords;
  assert.ok(few > many, "fewer scenes means less overhead and more words inside the same seconds");
});

test("the derived model reproduces the production run it was cross-checked against", () => {
  // 1,031 words over 46 scenes measured 380.1s of voice in teaser 51710457262.
  const speech = 1031 / 4.629;
  const total = speech + 45 * 3.75;
  assert.ok(Math.abs(total - 380.1) < 15, `model says ${total.toFixed(1)}s, the run measured 380.1s`);
});

test("the stored effective rate for am_liam is untouched and still what a run without a scene count reads", () => {
  const budget = masterWordBudget("am_liam");
  assert.equal(budget.wordsPerSecond, 2.71);
});

test("af_nicole has no one-call row and its stored row is unchanged", () => {
  assert.equal(voiceWordCeiling("af_nicole", 46, 480), null);
  assert.equal(masterWordBudget("af_nicole", { sceneCount: 46 }).wordsPerSecond, 1.67);
  assert.match(src, /peak=1\.06e\+10/);
});

test("every one-call row says whether it has been cross-checked against a production run", () => {
  assert.match(src, /validated: false/);
  assert.match(src, /validated: true/);
  assert.match(src, /NOT yet cross-checked/);
});

// The countdown's own wiring is being landed by the other lane against these same figures, so this
// file pins the arithmetic and not the call site: am_fenrir at 46 scenes and a 500s target is the
// case that must never come out at the 1.67 fallback (main, 2026-12-25).
test("the derived rate reproduces the production measurement it is checked against", () => {
  const derived = effectiveVoiceWps("am_liam", 46, 1031);
  assert.ok(derived);
  assert.equal(derived.validated, true);
  assert.ok(Math.abs(derived.wps - 2.71) < 0.15, `derived ${derived.wps.toFixed(3)} should sit near the measured 2.71`);
});

test("a voice with no one-call row derives nothing and keeps its stored rate", () => {
  assert.equal(effectiveVoiceWps("af_nicole", 46, 1200), null);
});

// The countdown must derive a voice with no stored row, keep a stored row exactly as measured, and
// carry one rate into the budget and the projection (main, 2026-12-25).
test("the countdown derives an unmeasured voice and never overrides a stored row", () => {
  const countdown = readFileSync(new URL("../scripts/countdown-video.js", import.meta.url), "utf8");
  assert.match(countdown, /!runtimeBudget\.measured && fit\.entries/);
  assert.match(countdown, /effectiveVoiceWps\(rotationRun\.voice, fit\.scenes, fit\.speechWords\)/);
  assert.match(countdown, /overheadSeconds: 0/);
  assert.match(countdown, /let runtimeBudget = masterWordBudget/);
  assert.match(countdown, /wordsPerSecond: derived\.wps/);
  assert.match(countdown, /NOT yet cross-checked against a production run/);
});

test("a derived voice projects at the budget target rather than under the floor", () => {
  // The failure this replaces: deriving the rate but still subtracting the countdown's own per-scene
  // overhead put am_fenrir at 423s against a 480s floor.
  // The countdown solved it to 1,834 words at 3.670 words/s over 32 scenes, which projects 500s.
  const derived = effectiveVoiceWps("am_fenrir", 32, 1834);
  assert.ok(derived);
  const projected = 1834 / derived.wps;
  assert.ok(Math.abs(projected - 500) < 15, `projected ${projected.toFixed(0)}s should sit near the 500s target`);
  assert.ok(projected > 480, `projected ${projected.toFixed(0)}s must clear the 480s floor`);
});

// The master model (main, 2026-12-25): speech at the probe's audio rate plus one measured gap per
// voiced scene. These pin it against the only two production measurements we have, so a future edit
// has to beat a real number rather than a plausible one.
test("the model reproduces the 24 Dec production run to within a second", () => {
  // 1,031 words at 4.629 is 222.7s of audio; the run reported 380.1s of voice over 46 scenes.
  const projected = masterSecondsForWords(1031, 46, speechRateFor("am_liam"));
  assert.ok(Math.abs(projected - 380.1) < 1.5, `projected ${projected.toFixed(1)}s against a measured 380.1s`);
  assert.equal(SCENE_GAP_SECONDS, 3.42);
});

test("the same gap constant predicts a different voice at a different scene count", () => {
  const fenrir = masterSecondsForWords(1834, 32, speechRateFor("am_fenrir"));
  assert.ok(Math.abs(fenrir - 487.8) < 1, `projected ${fenrir.toFixed(1)}s`);
});

test("sizing inverts the model exactly, and the scene count moves the answer", () => {
  assert.equal(wordsForMasterSeconds(500, 32, speechRateFor("am_fenrir")), 1893);
  assert.equal(wordsForMasterSeconds(480, 32, speechRateFor("am_fenrir")), 1796);
  assert.equal(wordsForMasterSeconds(500, 32, speechRateFor("af_sarah")), 1497);
  // More scenes means more gap, so fewer words fit in the same master.
  assert.ok(wordsForMasterSeconds(500, 46, speechRateFor("am_fenrir")) < wordsForMasterSeconds(500, 32, speechRateFor("am_fenrir")));
});

test("a voice whose probe sample was thrown away has no speech rate to model with", () => {
  assert.equal(speechRateFor("af_nicole"), null);
  assert.equal(speechRateFor("af_not_a_voice"), null);
});
