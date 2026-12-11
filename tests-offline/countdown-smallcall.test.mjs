// Small-call countdown path (prototype): one plain-text scene per call, assembled locally.
// Offline: the model is a stub, so this proves the assembly, parsing, retry and gate behaviour -
// NOT the 8B's real behaviour, which no credential here can exercise.
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateCountdownScriptSmallCall, buildSmallCallPrompt, parseSmallCallText, smallCallWords } from "../scripts/countdown-smallcall.js";
import { sceneRole, findShortScenes, countdownNeedsExpansion, COUNTDOWN_MIN_TOTAL_WORDS } from "../scripts/countdown-video.js";

const shows = Array.from({ length: 10 }, (_, i) => ({ name: `Show${i}`, network: "Net", premiered: "2020-01-01", rating: 7, genres: ["Drama"], status: "Running", summary: `summary ${i}` }));
const format = { title: () => "Top 10 Shows", brief: "b" };
const words = (n) => Array.from({ length: n }, (_, i) => `w${i}`).join(" ");

test("parsing strips fences, labels and wrapping quotes", () => {
  assert.equal(parseSmallCallText("```text\nScene 3 (why): \"A line about the show.\"\n```"), "A line about the show.");
  assert.equal(parseSmallCallText("  narration:   Plain   text here.  "), "Plain text here.");
  assert.equal(parseSmallCallText(""), "");
});

test("assembles 22 scenes in order, one plain-text call each, using each scene's own floor", async () => {
  const prompts = [];
  const callModel = async (prompt) => {
    prompts.push(prompt);
    // A cooperative model: at the scene's minimum, or at the top of its range when the running
    // budget says the script will fall short otherwise.
    const m = /never under (\d+) words/.exec(prompt);
    const range = /LENGTH: (\d+)-(\d+) words/.exec(prompt);
    const aimHigh = /TOP of this scene's range/.test(prompt);
    return words(aimHigh ? Number(range[2]) : Number(range[1]));
  };
  const { scenes, calls } = await generateCountdownScriptSmallCall({ format, shows, genre: null, monthName: "December", year: 2026, callModel, roleFor: sceneRole });
  assert.equal(scenes.length, 22);
  assert.equal(calls.length, 22, "one call per scene when every scene meets its floor");
  assert.equal(prompts.length, 22);
  assert.ok(!/"scenes"/.test(prompts[0]), "no JSON shape is requested");
  assert.match(prompts[1], /RANK REVEAL for #10/);
  assert.match(prompts[2], /WHY scene for #10/);
  assert.match(prompts[0], /INTRO/);
  assert.match(prompts[21], /OUTRO/);
  const total = scenes.reduce((a, s) => a + smallCallWords(s.line), 0);
  assert.ok(total >= COUNTDOWN_MIN_TOTAL_WORDS, `total ${total} clears the floor`);
  assert.ok(total >= 950, `total ${total} reaches the prompt's own budget target`);
  assert.ok(prompts.every((p) => /BUDGET: the whole script must total at least 950 words/.test(p)), "every scene knows the running budget");
  assert.equal(findShortScenes(scenes).length, 0);
  assert.equal(countdownNeedsExpansion(scenes), false, "a compliant run needs no repair call at all");
  assert.ok(scenes.every((s) => s.visual && s.visual.length > 5), "every scene still carries a stock query");
});

test("a scene under its floor gets exactly one lengthen retry, then the result stands", async () => {
  let calls = 0;
  const callModel = async (prompt) => {
    calls++;
    if (/That was \d+ words/.test(prompt)) return words(60); // the retry succeeds
    return words(5); // first attempt far too short
  };
  const { scenes, calls: log } = await generateCountdownScriptSmallCall({ format, shows, genre: null, monthName: "December", year: 2026, callModel, roleFor: sceneRole });
  assert.equal(scenes.length, 22);
  assert.equal(calls, 44, "22 first attempts + 22 single retries");
  assert.equal(log.filter((c) => c.attempt === 2).length, 22);
  assert.ok(scenes.every((s) => smallCallWords(s.line) === 60));
});

test("a scene that stays short is kept and left for the existing floor gate to judge", async () => {
  const callModel = async () => words(5);
  const { scenes } = await generateCountdownScriptSmallCall({ format, shows, genre: null, monthName: "December", year: 2026, callModel, roleFor: sceneRole });
  assert.equal(scenes.length, 22);
  assert.ok(findShortScenes(scenes).length === 22, "every scene is reported short rather than silently padded");
  assert.equal(countdownNeedsExpansion(scenes), true, "the repair path still sees it");
});

test("call shape is small: no prompt asks for more than one scene", async () => {
  const prompts = [];
  const callModel = async (p) => { prompts.push(p); return words(60); };
  await generateCountdownScriptSmallCall({ format, shows, genre: null, monthName: "December", year: 2026, callModel, roleFor: sceneRole });
  assert.ok(prompts.every((p) => /Write ONE scene/.test(p)));
  const longest = Math.max(...prompts.map((p) => p.length));
  assert.ok(longest < 2000, `longest prompt is ${longest} chars, well inside a small-call shape`);
});
