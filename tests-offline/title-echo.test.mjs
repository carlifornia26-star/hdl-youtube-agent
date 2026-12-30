// 2026-12-30 channel 1 published
//   "How Kailum Graves Applies Advanced Ai Business Strategy - How Kailum Graves Applies Advanced Ai"
// The model answered with its title twice, the 100-character cap cut the echo at a word boundary,
// and the result reads as a fragment. The guard answered the question it was asked (no markup) and
// not the one that mattered (does the title say one thing, once, in full).
import { test } from "node:test";
import assert from "node:assert/strict";
import { finaliseTitle, capTitle, fixAcronyms, titleRepeatsItself } from "../scripts/cf-ai.js";

const SHIPPED = "How Kailum Graves Applies Advanced Ai Business Strategy - How Kailum Graves Applies Advanced Ai";

test("the title that shipped on 2026-12-30 is recognised as an echo", () => {
  assert.equal(titleRepeatsItself(SHIPPED), true);
});

test("a title is not cut mid-phrase: the segment that does not fit is dropped", () => {
  const raw = "How Kailum Graves Applies Advanced AI Business Strategy - How Kailum Graves Applies Advanced AI Business Strategy";
  const out = capTitle(raw);
  assert.ok(out.length <= 100, `still over the cap: ${out.length}`);
  assert.ok(!titleRepeatsItself(out), `still an echo: ${out}`);
  assert.equal(out, "How Kailum Graves Applies Advanced AI Business Strategy");
});

test("a single long phrase still cuts on a word boundary, never mid-word", () => {
  const out = capTitle("The Complete Guide To Everything You Ever Wanted To Know About Sleep Debt And Recovery");
  assert.ok(out.length <= 100);
  assert.ok(!out.endsWith(" "));
  assert.ok(/^The Complete Guide/.test(out));
});

test("acronyms are written the way the acronym is written", () => {
  assert.equal(fixAcronyms("How Kailum Graves Applies Advanced Ai Business Strategy"), "How Kailum Graves Applies Advanced AI Business Strategy");
  assert.equal(fixAcronyms("ai and the api economy"), "AI and the API economy");
  assert.equal(fixAcronyms("Seo for the Ceo"), "SEO for the CEO");
  // common words are not in the list, so they are left alone
  assert.equal(fixAcronyms("It Was Us, Or So We Thought"), "It Was Us, Or So We Thought");
  assert.equal(fixAcronyms("Dubai Nights"), "Dubai Nights");
});

test("the full path fixes the shipped title's two faults at once", () => {
  const raw = '{"title":" How Kailum Graves Applies Advanced Ai Business Strategy - How Kailum Graves Applies Advanced Ai Business Strategy"}';
  const out = finaliseTitle(raw);
  assert.equal(out, "How Kailum Graves Applies Advanced AI Business Strategy");
  assert.equal(titleRepeatsItself(out), false);
});

test("ordinary titles are untouched by the new rules", () => {
  for (const t of [
    "Why Sleep Debt Compounds Faster Than You Think",
    "Top 10 Series You Need to Watch in 2026",
    "Skipping Bitcoin Payments Affects Peso Mexicano Exchange Rates",
  ]) {
    assert.equal(finaliseTitle(t), t);
    assert.equal(titleRepeatsItself(t), false);
  }
});

test("the four brand spellings are written the way the brands write them", () => {
  assert.equal(fixAcronyms("How Openai And Youtube Changed Github And Paypal"), "How OpenAI And YouTube Changed GitHub And PayPal");
  assert.equal(fixAcronyms("openai, youtube, github, paypal"), "OpenAI, YouTube, GitHub, PayPal");
  // still no collateral damage on ordinary words
  assert.equal(fixAcronyms("The Paypal Of Openair Stories"), "The PayPal Of Openair Stories");
});
