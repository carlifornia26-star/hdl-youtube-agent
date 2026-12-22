// The repair must not make a script worse (main, 2026-12-22). Run 51013129000: 1,204 words became
// 2,839, mean scene 34.4 -> 81.1 words, repeats 409 -> 1,740, because the merge only checked a floor
// and the prompt asked for "4-6 full sentences" against a 45-word minimum.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeRepairedScenes, buildSceneRepairPrompt, MIN_SCENE_WORDS } from "../scripts/cf-ai.js";

const words = (n, stem = "word") => Array.from({ length: n }, (_, i) => `${stem}${i}`).join(" ");
const scenes = [
  { line: words(20, "a"), visual: "v1" },
  { line: words(20, "b"), visual: "v2" },
];

test("a rewrite over the ceiling is rejected even though it clears the floor", () => {
  const rep = [{ line: words(81, "x"), visual: "v" }];
  const out = mergeRepairedScenes(scenes, [{ index: 0 }], rep, { minWords: MIN_SCENE_WORDS, maxWords: 60 });
  assert.equal(out.accepted, 0, "81 words is over the 60-word ceiling and must not be accepted");
  assert.equal(out.rejected, 1);
  assert.match(out.rejectedFor[0], /over the 60-word ceiling/);
});

test("a rewrite that raises the repeat count is rejected", () => {
  const script = [
    { line: "alpha beta gamma delta epsilon zeta eta theta", visual: "v1" },
    { line: "one two three four five six seven eight", visual: "v2" },
  ];
  // This replacement reuses a 6-word phrase already in the script, which raises the repeat count.
  const rep = [{ line: "alpha beta gamma delta epsilon zeta and then something new here now", visual: "v" }];
  const out = mergeRepairedScenes(script, [{ index: 1 }], rep, { minWords: 8, maxWords: 60 });
  assert.equal(out.accepted, 0, "a rewrite that adds repetition must be refused");
  assert.match(out.rejectedFor[0], /would raise repeats/);
});

test("a clean rewrite inside the band is accepted", () => {
  const rep = [{ line: words(50, "clean"), visual: "v" }];
  const out = mergeRepairedScenes(scenes, [{ index: 0 }], rep, { minWords: MIN_SCENE_WORDS, maxWords: 60 });
  assert.equal(out.accepted, 1);
  assert.equal(out.scenes[0].line, words(50, "clean"));
});

test("the prompt states a word band and no longer asks for 4-6 sentences", () => {
  const prompt = buildSceneRepairPrompt(scenes, [{ index: 0, words: 20, reasons: ["20<45 words"] }], {
    minWords: 45,
    maxWords: 55,
    topic: "the topic",
  });
  assert.match(prompt, /between 45 and 55 words/);
  assert.doesNotMatch(prompt, /4-6 full sentences/);
});
