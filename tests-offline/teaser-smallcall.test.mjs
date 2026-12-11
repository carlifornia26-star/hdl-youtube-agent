// Small-call teaser path + the side-by-side comparison that runs inside one teaser run.
// Offline: the model is a stub, so this proves the assembly, retry, comparison and log shape -
// NOT the 8B's real prose quality, which needs a real call.
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateTeaserScriptSmallCall, buildTeaserSmallCallPrompt, compareScriptsForRun, TEASER_MIN_SCENES, TEASER_MIN_WORDS_PER_SCENE } from "../scripts/teaser-smallcall.js";
import { sceneWordStats } from "../scripts/cf-ai.js";

const words = (n) => Array.from({ length: n }, (_, i) => `word${i}`).join(" ");
const book = { title: "Pet Friendly", angle: "happier, healthier pets" };
const format = { id: "myth-buster" };

test("teaser prompt carries the angle, the floor, the no-title rule and the no-CTA rule", () => {
  const p = buildTeaserSmallCallPrompt({ book, format, sceneIndex: 3, sceneCount: 40 });
  assert.match(p, /happier, healthier pets/);
  assert.match(p, /never under 45/);
  assert.match(p, /count your words/i);
  assert.match(p, /do not use the book's title/i);
  assert.match(p, /No call to action/);
  assert.ok(!/JSON/.test(p), "no JSON shape is requested");
  const final = buildTeaserSmallCallPrompt({ book, format, sceneIndex: 39, sceneCount: 40 });
  assert.match(final, /FINAL scene/, "the last scene is the only one allowed to invite the reader");
  assert.ok(!/No call to action/.test(final));
});

test("assembles a full teaser script, one plain-text call per scene", async () => {
  const prompts = [];
  const callModel = async (prompt) => { prompts.push(prompt); return words(TEASER_MIN_WORDS_PER_SCENE); };
  const { scenes, calls, totalWords } = await generateTeaserScriptSmallCall({ book, format, sceneCount: TEASER_MIN_SCENES, callModel });
  assert.equal(scenes.length, TEASER_MIN_SCENES);
  assert.equal(calls.length, TEASER_MIN_SCENES, "one call per scene when every scene meets the floor");
  assert.equal(totalWords, TEASER_MIN_SCENES * TEASER_MIN_WORDS_PER_SCENE);
  assert.ok(prompts.every((p) => /ONE scene/.test(p)));
  assert.match(prompts[1], /"word0 word1 word2 word3 word4"/, "later scenes are told which openings are taken");
});

test("a short scene gets exactly one rewrite, and a scene that stays short is reported", async () => {
  let n = 0;
  const callModel = async () => { n++; return n % 2 === 1 ? words(10) : words(50); };
  const { calls, scenes } = await generateTeaserScriptSmallCall({ book, format, sceneCount: TEASER_MIN_SCENES, callModel });
  assert.equal(calls.length, TEASER_MIN_SCENES * 2, "every scene was short once, then rewritten once");
  assert.ok(scenes.every((s) => s.line.split(/\s+/).length === 50));
  const stuck = await generateTeaserScriptSmallCall({ book, format, sceneCount: TEASER_MIN_SCENES, callModel: async () => words(10) });
  assert.equal(stuck.calls.filter((c) => c.words < TEASER_MIN_WORDS_PER_SCENE).length, TEASER_MIN_SCENES * 2, "short scenes stay visible in the log rather than being padded");
});

test("comparison returns both scripts, both stats and the deltas", async () => {
  const productionScenes = Array.from({ length: 38 }, () => ({ line: words(50), visual: "v" }));
  const callModel = async () => words(60);
  const out = await compareScriptsForRun({ book, format, productionScenes, callModel, sceneCount: TEASER_MIN_SCENES, stats: sceneWordStats });
  assert.equal(out.production.scenes.length, 38);
  assert.equal(out.candidate.scenes.length, TEASER_MIN_SCENES);
  assert.equal(out.production.stats.totalWords, 38 * 50);
  assert.equal(out.candidate.stats.totalWords, TEASER_MIN_SCENES * 60);
  assert.equal(out.deltas.words, TEASER_MIN_SCENES * 60 - 38 * 50);
  assert.equal(out.deltas.calls, TEASER_MIN_SCENES);
});

test("scene count outside the pipeline's own range is refused rather than guessed", async () => {
  await assert.rejects(generateTeaserScriptSmallCall({ book, format, sceneCount: 10, callModel: async () => words(50) }), /outside/);
  await assert.rejects(generateTeaserScriptSmallCall({ book, format, sceneCount: 60, callModel: async () => words(50) }), /outside/);
});
