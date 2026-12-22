// The voice table has to describe finished runtime, not clean synthesis (main, 2026-12-22).
// These are the pure pieces of the measurement job: the passage split into scene-sized calls, and
// the scene duration the pipeline actually uses, so the measured number is the one the gate checks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MEASURE_PASSAGE, splitIntoScenes, sceneSeconds } from "../scripts/measure-voices.js";

test("the passage is long enough that a stumble cannot swing the rate", () => {
  const words = MEASURE_PASSAGE.split(/\s+/).filter(Boolean).length;
  assert.ok(words >= 100, `passage is ${words} words; 100 or more keeps one pause from dominating`);
});

test("the passage splits into the requested number of scene-sized calls", () => {
  const chunks = splitIntoScenes(MEASURE_PASSAGE, 3);
  assert.equal(chunks.length, 3);
  const rejoined = chunks.join(" ").replace(/\s+/g, " ").trim();
  assert.equal(rejoined, MEASURE_PASSAGE.replace(/\s+/g, " ").trim(), "splitting must not drop or reorder words");
  for (const c of chunks) assert.ok(c.split(/\s+/).filter(Boolean).length > 5, "no chunk may be a fragment");
});

test("scene duration matches the pipeline's clamp: voice plus pad, floored at 4s, capped at 45s", () => {
  assert.equal(sceneSeconds(10), 10.3);
  assert.equal(sceneSeconds(2), 4, "a short line is held for the 4s scene minimum");
  assert.equal(sceneSeconds(60), 45, "a long line is capped at the 45s scene maximum");
});
