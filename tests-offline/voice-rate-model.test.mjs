// A voice's effective rate is not one number (main, 2026-12-22): the pipeline calls the synthesizer
// once per scene and each call carries its own lead-in and trailing silence, so runtime grows with
// scene count. Two single-call measurements, one long passage and one short, solve for the clean
// rate and the per-call overhead exactly.
import { test } from "node:test";
import assert from "node:assert/strict";
import { deriveRateModel, predictSeconds, predictEffectiveWps, MEASURE_PASSAGE, MEASURE_PASSAGE_LONG } from "../scripts/measure-voices.js";

test("the model recovers a known clean rate and overhead from two calls", () => {
  // Built from a clean rate of 3 words/s and 1.5s of overhead per call.
  const shortWords = 100;
  const longWords = 400;
  const clean = 3;
  const overhead = 1.5;
  const model = deriveRateModel({
    shortWords,
    shortSeconds: shortWords / clean + overhead,
    longWords,
    longSeconds: longWords / clean + overhead,
  });
  assert.ok(Math.abs(model.cleanWps - clean) < 1e-9, `clean rate ${model.cleanWps} should equal ${clean}`);
  assert.ok(Math.abs(model.overheadSeconds - overhead) < 1e-9, `overhead ${model.overheadSeconds} should equal ${overhead}`);
});

test("more scenes means a slower effective rate, which is the whole point", () => {
  const model = { cleanWps: 3, overheadSeconds: 2 };
  const few = predictEffectiveWps({ words: 1200, scenes: 10, ...model });
  const many = predictEffectiveWps({ words: 1200, scenes: 32, ...model });
  assert.ok(many < few, `32 scenes (${many.toFixed(3)}) must be slower than 10 (${few.toFixed(3)})`);
  // and the pure clean rate is the limit as scenes go to zero
  assert.ok(few < model.cleanWps);
});

test("a degenerate measurement throws instead of producing a nonsense rate", () => {
  assert.throws(
    () => deriveRateModel({ shortWords: 100, shortSeconds: 40, longWords: 100, longSeconds: 40 }),
    /Cannot derive a rate model/
  );
});

test("the long passage is genuinely longer than the short one", () => {
  const short = MEASURE_PASSAGE.split(/\s+/).filter(Boolean).length;
  const long = MEASURE_PASSAGE_LONG.split(/\s+/).filter(Boolean).length;
  assert.ok(long > short * 2, `long passage is ${long} words against ${short}; it needs to be at least twice as long for the two-call solve`);
  assert.ok(MEASURE_PASSAGE_LONG.startsWith(MEASURE_PASSAGE), "the long passage must contain the short one so the two calls differ only in length");
  const predicted = predictSeconds({ words: 1300, scenes: 32, cleanWps: 2.5, overheadSeconds: 1 });
  assert.ok(predicted > 1300 / 2.5, "predicted runtime must exceed the pure speech time once scenes are counted");
});
