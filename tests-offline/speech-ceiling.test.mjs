import { test } from "node:test";
import assert from "node:assert/strict";
import { applySpeechCeiling, TEASER_CEILING_SECONDS, TEASER_CEILING_WARN_SECONDS } from "../scripts/runtime-budget.js";

// main, 2026-12-21: hard stop at 780s of estimated speech on the teaser path, warn at 660s, cut at a
// scene boundary, never rewrite a line. Run 50762100996 published 982s against a 500s budget.
const WPS = 2.59; // af_heart, measured

test("a script inside the warning line is untouched", () => {
  const r = applySpeechCeiling({ sceneWords: [300, 300, 300], wordsPerSecond: WPS }); // ~347s
  assert.equal(r.cut, false);
  assert.equal(r.warned, false);
  assert.equal(r.keepScenes, 3);
});

test("between the warning line and the ceiling: warn, publish as written", () => {
  const words = Array.from({ length: 30 }, () => 60); // 1,800 words ~ 695s
  const r = applySpeechCeiling({ sceneWords: words, wordsPerSecond: WPS });
  assert.equal(r.warned, true);
  assert.equal(r.cut, false);
  assert.equal(r.keepScenes, 30);
  assert.ok(r.totalSeconds > TEASER_CEILING_WARN_SECONDS && r.totalSeconds < TEASER_CEILING_SECONDS);
});

test("past the ceiling: drop whole trailing scenes until it fits, never below one", () => {
  const words = Array.from({ length: 40 }, () => 62); // 2,480 words ~ 958s
  const r = applySpeechCeiling({ sceneWords: words, wordsPerSecond: WPS });
  assert.equal(r.cut, true);
  assert.ok(r.afterSeconds <= TEASER_CEILING_SECONDS);
  assert.ok(r.keepScenes < 40 && r.keepScenes > 1);
  assert.equal(r.droppedScenes, 40 - r.keepScenes);
  // The kept tail is exactly the sum of the scenes it kept - nothing was trimmed inside a scene.
  assert.equal(r.afterWords, 62 * r.keepScenes);
});

test("one enormous scene is still kept: the ceiling never empties the cut", () => {
  const r = applySpeechCeiling({ sceneWords: [5000], wordsPerSecond: WPS });
  assert.equal(r.cut, true);
  assert.equal(r.keepScenes, 1);
  assert.equal(r.afterWords, 5000);
});

test("today's run shape would have been cut", () => {
  // 982s at 2.59 words/s is about 2,543 words. 40 scenes of 64 words is that shape.
  const words = Array.from({ length: 40 }, () => 64);
  const r = applySpeechCeiling({ sceneWords: words, wordsPerSecond: WPS });
  assert.ok(r.beforeSeconds > 975 && r.beforeSeconds < 995);
  assert.equal(r.cut, true);
  assert.ok(r.afterSeconds <= TEASER_CEILING_SECONDS);
});
