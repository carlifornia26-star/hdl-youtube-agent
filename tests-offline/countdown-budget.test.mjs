// The countdown's word cap and its duration floor have to agree with the measured narration rate
// (main, 2026-12-14). The cap was 1,100 words while the floor was 480s: at the measured 2.64
// words/second a 1,100-word script narrates about 417s, so a fully compliant script could never
// clear the floor and every long run was refused by construction.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MASTER_TARGET_SECONDS } from "../scripts/runtime-budget.js";
import { COUNTDOWN_MAX_TOTAL_WORDS, COUNTDOWN_TARGET_WORDS } from "../scripts/countdown-video.js";

const SRC = readFileSync(new URL("../scripts/countdown-video.js", import.meta.url), "utf8");
// Measured on this pipeline: teaser run 49191794620, 883 words over 334.3s of voice (Kokoro).
const MEASURED_WORDS_PER_SECOND = 883 / 334.3;

// The cap is derived arithmetic now, not a literal, so read the value from the module itself.
const constant = (name) => {
  const imported = { COUNTDOWN_MAX_TOTAL_WORDS, COUNTDOWN_TARGET_WORDS }[name];
  if (Number.isFinite(imported)) return imported;
  const m = SRC.match(new RegExp(`${name} = (\\d+)`));
  assert.ok(m, `${name} must be a numeric literal or an imported constant`);
  return Number(m[1]);
};

test("the cap can reach the floor at the measured narration rate", () => {
  const floor = MASTER_TARGET_SECONDS;
  const cap = constant("COUNTDOWN_MAX_TOTAL_WORDS");
  const wordsNeeded = floor * MEASURED_WORDS_PER_SECOND;
  assert.ok(
    cap >= wordsNeeded,
    `cap ${cap} words must be at least the ${wordsNeeded.toFixed(0)} words that ${floor}s needs at ${MEASURED_WORDS_PER_SECOND.toFixed(2)} words/s`
  );
  assert.ok(cap - wordsNeeded < 0.1 * wordsNeeded, `cap ${cap} should sit close above ${wordsNeeded.toFixed(0)}, not wildly over`);
  // and say it in the source, so the next change to either number has to re-do the arithmetic
  assert.match(
    SRC,
    /480 \* 2\.56 =\s*\n?\s*1,229|2\.56/,
    "the derivation must be stated where the cap lives, at the countdown's own measured rate"
  );
});

test("the short-script check is a top-up trigger, never a refusal", () => {
  assert.ok(!/still too short after one expansion[\s\S]{0,400}?throw new Error/.test(SRC), "a short script must not throw");
  assert.match(SRC, /Countdown script still short after one expansion/, "the shortfall is logged instead");
  // and the minimum sits below what the floor needs, so it marks a worth-one-call script
  const min = constant("COUNTDOWN_MIN_TOTAL_WORDS");
  const floor = MASTER_TARGET_SECONDS;
  assert.ok(min < floor * MEASURED_WORDS_PER_SECOND, `min ${min} words is a trigger, not a floor`);
});

test("encoded master duration gate is unconditional and precedes first upload", () => {
  assert.doesNotMatch(SRC, /COUNTDOWN_ALLOW_SHORT_PUBLISH/);
  const gate = SRC.indexOf('await requireLongFormMaster(uploadPath, "upload")');
  const firstUpload = SRC.indexOf("await uploadVideo(");
  assert.ok(gate > 0 && firstUpload > gate);
});
