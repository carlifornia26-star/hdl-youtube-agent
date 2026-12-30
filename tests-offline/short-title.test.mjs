// The Short's title must come from the same shaping path as the main video's (main, 2026-12-30).
//
// What went wrong on channel 1: the Short was built with `enTitle.slice(0, 91)`, so it published
// "How X Applies Advanced Ai Business Strategy - How X Applies Advance #Shorts" while the main video
// carried the corrected "How X Applies Advanced AI Business Strategy". A bare slice kept a
// duplicated title, cut the echo mid-word, and skipped the acronym fix.

import test from "node:test";
import assert from "node:assert/strict";

import { shortTitleFrom } from "../scripts/cf-ai.js";

const ECHO = "How Kailum Graves Applies Advanced Ai Business Strategy - How Kailum Graves Applies Advanced Ai Business Strategy";

test("a duplicated title loses the echo instead of carrying it into the Short", () => {
  const out = shortTitleFrom(ECHO);
  assert.equal(out, "How Kailum Graves Applies Advanced AI Business Strategy #Shorts");
  assert.equal(out.toLowerCase().split("how kailum").length - 1, 1, "the title says it once");
});

test("the suffix is never the thing that gets cut", () => {
  const long = "An Extremely Long Generated Title That Keeps Going And Going And Going Well Past Any Sensible Limit For A Title";
  const out = shortTitleFrom(long);
  assert.ok(out.endsWith(" #Shorts"), `suffix missing: ${out}`);
  assert.ok(out.length <= 100, `too long: ${out.length}`);
});

test("a cut lands on a word boundary, never mid-word", () => {
  const long = "Understanding How Electricity Consumption Patterns Reveal Something About The Information Economy And Modern Work";
  const out = shortTitleFrom(long);
  const body = out.replace(/ #Shorts$/, "");
  assert.ok(long.startsWith(body), "the kept text is a prefix of the original");
  const nextChar = long.charAt(body.length);
  assert.ok(nextChar === "" || nextChar === " ", `cut mid-word before "${long.slice(body.length, body.length + 12)}"`);
});

test("acronyms are fixed on the Short exactly as on the main video", () => {
  assert.ok(shortTitleFrom("Why Ai Tools Beat Openai Wrappers").includes("AI Tools"));
  assert.ok(shortTitleFrom("Why Ai Tools Beat Openai Wrappers").includes("OpenAI"));
});

test("a short title is left alone apart from the suffix", () => {
  assert.equal(shortTitleFrom("Three Signs To Watch"), "Three Signs To Watch #Shorts");
});
