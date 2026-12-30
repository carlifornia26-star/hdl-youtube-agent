// 2026-12-07 channel 4 published "}Traditional Pet Care Methods Meet Modern Best Practices{":
// the model echoed a brace-wrapped template and nothing between the model and the upload looked at
// the characters. One defect in about 120 titles means the assembly path was unguarded, so the fix
// is in the shared path, not on that one video.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sanitizeTitle } from "../scripts/cf-ai.js";

test("the observed defect is cleaned", () => {
  assert.equal(sanitizeTitle("}Traditional Pet Care Methods Meet Modern Best Practices{"), "Traditional Pet Care Methods Meet Modern Best Practices");
});

test("other wrapper shapes the model produces are cleaned too", () => {
  assert.equal(sanitizeTitle('"Why Sleep Debt Compounds"'), "Why Sleep Debt Compounds");
  assert.equal(sanitizeTitle("[Why Sleep Debt Compounds]"), "Why Sleep Debt Compounds");
  assert.equal(sanitizeTitle("{Why Sleep Debt Compounds}"), "Why Sleep Debt Compounds");
  assert.equal(sanitizeTitle("Title: {Why Sleep Debt Compounds}"), "Title: Why Sleep Debt Compounds");
  assert.equal(sanitizeTitle("  Why   Sleep\tDebt  "), "Why Sleep Debt");
  assert.equal(sanitizeTitle("Why Sleep Debt Compounds\n"), "Why Sleep Debt Compounds");
});

test("a normal title is untouched, byte for byte", () => {
  for (const t of [
    "Advanced Ai Business Strategy At Airport Scale After Ninety Days",
    "AI & the information economy | HDL Group",
    "What 4,200 Readers Learned About Sleep Debt",
  ]) assert.equal(sanitizeTitle(t), t);
});

test("every generated title goes through it", () => {
  const src = readFileSync(new URL("../scripts/cf-ai.js", import.meta.url), "utf8");
  assert.match(src, /title = finaliseTitle\(await requestTitle\(/, "the shared title path sanitises, fixes acronyms and caps before any comparison or upload");
  // and no title reaches the caller around it
  const gd = src.slice(src.indexOf("async function generateDistinctTitle"));
  assert.match(gd.slice(0, 1400), /finaliseTitle/, "generateDistinctTitle is the choke point for both generators");
});
