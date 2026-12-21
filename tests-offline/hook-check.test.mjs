import { test } from "node:test";
import assert from "node:assert/strict";
import { detectRestatedHook, applyHookCheck, longestSharedRun, contentTokens } from "../scripts/hook-check.js";

// The real case: run 50762100996 opened twice on the same subject.
const TODAY = [
  "Right now people are searching for OpenAI and that's no surprise given the rapidly evolving landscape of advanced AI business strategy.",
  "People are searching OpenAI - let's find out why. It's a term related to artificial intelligence and technology. It seems something changed this year.",
  "The third scene says something new about pricing pressure.",
];

test("today's double opening is caught", () => {
  const v = detectRestatedHook(TODAY);
  assert.equal(v.restated, true);
  assert.match(v.phrase, /searching openai/);
});

test("a restating second scene keeps its third sentence and loses the first two", () => {
  const r = applyHookCheck(TODAY);
  assert.equal(r.changed, true);
  assert.equal(r.action, "trimmed-second-opening");
  assert.equal(r.lines.length, 3);
  assert.equal(r.lines[1], "It seems something changed this year.");
  assert.equal(r.lines[0], TODAY[0]);
  assert.equal(r.lines[2], TODAY[2]);
});

test("a second scene with fewer than three sentences is dropped whole", () => {
  const r = applyHookCheck([
    "Right now people are searching for OpenAI and it matters for every business.",
    "People are searching OpenAI again today.",
    "Third scene stands alone.",
  ]);
  assert.equal(r.changed, true);
  assert.equal(r.action, "dropped-second-scene");
  assert.equal(r.lines.length, 2);
  assert.equal(r.lines[1], "Third scene stands alone.");
});

test("two scenes with unrelated openings are left alone", () => {
  const r = applyHookCheck([
    "Right now people are searching for OpenAI and that's no surprise.",
    "Three pricing changes landed this quarter and each one moved a budget line.",
    "Third scene.",
  ]);
  assert.equal(r.changed, false);
  assert.deepEqual(r.lines, [
    "Right now people are searching for OpenAI and that's no surprise.",
    "Three pricing changes landed this quarter and each one moved a budget line.",
    "Third scene.",
  ]);
});

test("a single shared common word is not a subject phrase", () => {
  assert.equal(detectRestatedHook(["Business strategy shifts again.", "Business leaders disagree."]).restated, false);
  assert.deepEqual(longestSharedRun(contentTokens("openai is here"), contentTokens("here openai")), ["openai"]);
});

test("a one-scene script is untouched", () => {
  const r = applyHookCheck(["Only one scene."]);
  assert.equal(r.changed, false);
  assert.equal(r.lines.length, 1);
});
