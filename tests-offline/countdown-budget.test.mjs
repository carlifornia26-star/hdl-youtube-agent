// The countdown's word cap and its duration floor have to agree with the measured narration rate
// (main, 2026-12-14). The cap was 1,100 words while the floor was 480s: at the measured 2.64
// words/second a 1,100-word script narrates about 417s, so a fully compliant script could never
// clear the floor and every long run was refused by construction.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MASTER_TARGET_SECONDS } from "../scripts/runtime-budget.js";

const SRC = readFileSync(new URL("../scripts/countdown-video.js", import.meta.url), "utf8");
// Measured on this pipeline: teaser run 49191794620, 883 words over 334.3s of voice (Kokoro).
const MEASURED_WORDS_PER_SECOND = 883 / 334.3;

const constant = (name) => {
  const m = SRC.match(new RegExp(`${name} = (\\d+)`));
  assert.ok(m, `${name} must be a numeric literal`);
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
  assert.match(SRC, /480 \* 2\.64 = 1,267|2\.64/, "the derivation must be stated where the cap lives");
});

test("the short-script check is a top-up trigger, never a refusal", () => {
  assert.ok(!/still too short after one expansion[\s\S]{0,400}?throw new Error/.test(SRC), "a short script must not throw");
  assert.match(SRC, /Countdown script still short after one expansion/, "the shortfall is logged instead");
  // and the minimum sits below what the floor needs, so it marks a worth-one-call script
  const min = constant("COUNTDOWN_MIN_TOTAL_WORDS");
  const floor = MASTER_TARGET_SECONDS;
  assert.ok(min < floor * MEASURED_WORDS_PER_SECOND, `min ${min} words is a trigger, not a floor`);
});

test("both countdown duration gates publish a short cut behind one flag", () => {
  assert.match(SRC, /const COUNTDOWN_ALLOW_SHORT_PUBLISH = true;/, "the publish-anyway flag is on");
  assert.equal((SRC.match(/DURATION SHORTFALL/g) || []).length, 2, "pre-assembly and master shortfalls are both logged");
  assert.match(SRC, /PUBLISHED RUNTIME: \$\{masterSeconds\.toFixed\(1\)\}s/, "the published runtime is reported from the master");
  const published = SRC.indexOf("PUBLISHED RUNTIME:");
  const upload = SRC.indexOf("await uploadVideo(");
  assert.ok(published > 0 && upload > 0 && published < upload, "the runtime is reported before the upload");
  // the old refusals survive only behind the flag
  assert.equal((SRC.match(/if \(!COUNTDOWN_ALLOW_SHORT_PUBLISH\) \{/g) || []).length, 2, "both refusals are flag-gated");
});
