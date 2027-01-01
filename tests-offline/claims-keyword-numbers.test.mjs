// THE LINT WAS REJECTING THE INSTRUCTION IT WAS GIVEN (main, 2027-01-01).
// Run 53078363264 (channel 2 teaser, attempt 2) died on the claims lint: two flagged sentences, both
// for the number 2027, no source claim behind either. The run had been told to target the trending
// term "Cpf Contribution Updates 2027" from keywords-daily.json, so the writer was building sentences
// around a number the run itself supplied. On the first day of a year every dated keyword would do
// this. A number that appears in the keyword list is now a sourced number; a number with no keyword
// behind it still fails, which is the whole point of the check.
import { test } from "node:test";
import assert from "node:assert/strict";
import { lintUnsupportedClaims } from "../scripts/cf-ai.js";

// Scene 0 of that run, verbatim from its log.
const SENTENCE =
  "You're probably searching for answers about Bitcoin right now, just like people looking up Cpf Contribution Updates 2027, trying to make sense of the connection between personal savings and digital currency.";
const KEYWORDS = [
  "Google",
  "YouTube",
  "prison",
  "2027",
  "Cpf Contribution Updates 2027",
  "Timberwolves vs Nuggets",
];

test("today's flagged sentence passes once its keyword is a source", () => {
  assert.equal(lintUnsupportedClaims([{ line: SENTENCE }], [], { keywords: KEYWORDS }).length, 0);
});

test("the same sentence without the keyword list still fails - the check is not suppressed", () => {
  const flags = lintUnsupportedClaims([{ line: SENTENCE }], []);
  assert.equal(flags.length, 1);
  assert.deepEqual(flags[0].unsupportedNumbers, ["2027"]);
});

test("a number with no keyword behind it still fails, keywords present or not", () => {
  const flags = lintUnsupportedClaims(
    [{ line: "About 37 percent of viewers said they would try it." }],
    [],
    { keywords: KEYWORDS }
  );
  assert.equal(flags.length, 1);
  assert.deepEqual(flags[0].unsupportedNumbers, ["37"]);
});

test("one keyword year does not cover a different year", () => {
  const flags = lintUnsupportedClaims([{ line: "By 2029 the whole thing had changed." }], [], { keywords: ["2027"] });
  assert.equal(flags.length, 1);
  assert.deepEqual(flags[0].unsupportedNumbers, ["2029"]);
});

test("a keyword that carries a number covers exactly that token, nothing else", () => {
  const flags = lintUnsupportedClaims(
    [{ line: "The 24 hour cycle is not the same as 48 hours." }],
    [],
    { keywords: ["24h"] }
  );
  assert.equal(flags.length, 1);
  assert.deepEqual(flags[0].unsupportedNumbers, ["48"]);
});
