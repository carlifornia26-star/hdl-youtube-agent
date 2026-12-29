// 2026-12-29 channel 2 published
//   title":" Key Signs Fidelity Bank Peter Obi Trends Influence Bitcoin Finance Models /title - 3 Key Si
// The model answered with a JSON/markup envelope, the edge trim left the key prefix and the closing
// tag in the middle, and the 100-char slice cut a word in half. Stripping wrappers was never a test
// of what the title contains, so this guard refuses to publish a title that carries structure.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sanitizeTitle, capTitle, titleDefect, titleIsAcceptable } from "../scripts/cf-ai.js";

const LIVE_DEFECT = 'title":" Key Signs Fidelity Bank Peter Obi Trends Influence Bitcoin Finance Models /title - 3 Key Si';

test("the title that shipped on 2026-12-29 is repaired by sanitizeTitle", () => {
  const raw = '{"title":" Key Signs Fidelity Bank Peter Obi Trends Influence Bitcoin Finance Models </title> - 3 Key Signs You Should Know"}';
  const out = capTitle(sanitizeTitle(raw));
  assert.ok(!out.includes("title"), `key prefix or closing tag survived: ${out}`);
  assert.ok(!out.includes("/"), `tag token survived: ${out}`);
  assert.ok(titleIsAcceptable(out), `still unacceptable: ${titleDefect(out)}`);
});

test("the live string itself is refused, not silently published", () => {
  assert.equal(titleDefect(LIVE_DEFECT), "double quote");
  assert.equal(titleIsAcceptable(LIVE_DEFECT), false);
});

test("each forbidden shape is refused", () => {
  assert.equal(titleDefect('Why "Sleep Debt" Compounds'), "double quote");
  assert.equal(titleDefect("Why <b>Sleep Debt</b> Compounds"), "angle bracket");
  assert.equal(titleDefect("Why Sleep Debt Compounds /title"), "/title token");
  assert.equal(titleDefect("Why Sleep Debt Compounds\nSecond line"), "newline");
  assert.equal(titleDefect(": Why Sleep Debt Compounds"), "leading punctuation");
  assert.equal(titleDefect("Title: Why Sleep Debt Compounds"), "title key or tag");
  assert.equal(titleDefect(""), "empty");
  assert.equal(titleDefect("x".repeat(101)), "over 100 characters");
});

test("real titles pass, apostrophes included", () => {
  for (const t of [
    "Why Sleep Debt Compounds Faster Than You Think",
    "You'll Never Guess What Sleep Debt Does",
    "Advanced Ai Business Strategy At Airport Scale After Ninety Days",
    "Key Signs Fidelity Bank Peter Obi Trends Influence Bitcoin Finance Models",
  ]) assert.equal(titleDefect(t), null, `${t} was refused: ${titleDefect(t)}`);
});

test("every generated title is checked before it is accepted", () => {
  const src = readFileSync(new URL("../scripts/cf-ai.js", import.meta.url), "utf8");
  const gd = src.slice(src.indexOf("async function generateDistinctTitle"));
  assert.match(gd.slice(0, 1400), /titleDefect\(title\)/, "generateDistinctTitle rejects a defective title");
  assert.match(gd.slice(0, 1400), /getLastRawTitleResponse\(\)/, "the raw model answer is logged beside the accepted title");
});
