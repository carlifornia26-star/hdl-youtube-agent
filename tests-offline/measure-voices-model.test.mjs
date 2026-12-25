// The instrument, fixed (main, 2026-12-25). Run 51717347770 measured one short row and then died:
// "Cannot derive a rate model: the long passage must be longer in both words and seconds
// (dWords=160, dSeconds=0)". The long passage came back the same length as the short one, so the
// two-length model could not be built, and every measure run since 22 December failed the same way.
// The model is now derived from ONE text spoken at two call counts, which cannot be defeated by a
// synthesiser that truncates a long input.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deriveRateModelFromCallCounts } from "../scripts/measure-voices.js";

const src = readFileSync(new URL("../scripts/measure-voices.js", import.meta.url), "utf8");

test("the model recovers the rate and the per-call overhead exactly", () => {
  const words = 103;
  const rate = 4.609;
  const overhead = 1.75;
  const one = words / rate + overhead;
  const three = words / rate + 3 * overhead;
  const model = deriveRateModelFromCallCounts({ words, oneCallSeconds: one, threeCallSeconds: three });
  assert.ok(Math.abs(model.cleanWps - rate) < 1e-9, `rate ${model.cleanWps} should equal ${rate}`);
  assert.ok(Math.abs(model.overheadSeconds - overhead) < 1e-9, `overhead ${model.overheadSeconds} should equal ${overhead}`);
});

test("the 51717347770 shape - three calls no slower than one - fails with both numbers in the message", () => {
  assert.throws(
    () => deriveRateModelFromCallCounts({ words: 103, oneCallSeconds: 22.35, threeCallSeconds: 22.35 }),
    /three calls took 22\.35s and one call 22\.35s for the same 103 words/
  );
  assert.throws(
    () => deriveRateModelFromCallCounts({ words: 103, oneCallSeconds: 22.35, threeCallSeconds: 21.0 }),
    /the three calls are not slower than the one/
  );
});

test("a model whose overhead eats the whole first call is refused rather than producing a negative rate", () => {
  assert.throws(
    () => deriveRateModelFromCallCounts({ words: 100, oneCallSeconds: 4, threeCallSeconds: 20 }),
    /of speech for 100 words/
  );
});

test("the measurement no longer depends on the long passage, and prints both halves first", () => {
  const body = src.slice(src.indexOf("export async function measureRateModel"), src.indexOf("export async function measureProduction"));
  assert.doesNotMatch(body, /MEASURE_PASSAGE_LONG/, "the model must not read the long passage any more");
  assert.match(src, /MODELRAW \$\{voice\}/);
  assert.match(src, /three_calls=/);
  assert.match(src, /export function deriveRateModel\(/); // the old design stays as the record
});
