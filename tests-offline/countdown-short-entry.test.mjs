// The per-call band is a floor now (main, 2026-12-26). Under 60% of the band's lower value the call
// fails; between the floor and the band it passes and logs its number, because a ten-entry video
// with one 55-word entry is a lesser version of the same disappointment, and it should be visible in
// the run rather than discovered on screen. The evidence: #3 On Your Ground writes 69 words on its
// first draw every time (runs 51957683518 and 51958919140) and 109 on the retry - the same show, the
// same prompt, and a run died on the second of those.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { callUndershoot, COUNTDOWN_CALL_UNDERSHOOT_LIMIT } from "../scripts/countdown-video.js";

const src = readFileSync(new URL("../scripts/countdown-video.js", import.meta.url), "utf8");

test("the three floors main agreed are what the band arithmetic gives", () => {
  const floor = (bandMin) => Math.round(bandMin * (1 - COUNTDOWN_CALL_UNDERSHOOT_LIMIT));
  assert.equal(floor(90), 54);
  assert.equal(floor(40), 24);
  assert.equal(floor(30), 18);
});

test("69 words against a 90-110 band passes, 48 fails, and both are visible", () => {
  const band = { min: 90, max: 110 };
  // #3 On Your Ground's first draw in two runs: kept, and warned about.
  assert.equal(callUndershoot({ words: 69, band }).under, false);
  // Run 51951545147: a show that could not fill its scenes still fails.
  assert.equal(callUndershoot({ words: 48, band }).under, true);
  // The short-entry warning exists and carries the number.
  assert.match(src, /SHORT ENTRY - \$\{callWords\} words against a/);
  assert.match(src, /short entry kept - \$\{callWords\} words/);
});

test("the summary window is back to 240 characters after the revert", () => {
  // Run 52063468365 tested the 600-character window and the first draws did not move (21 to 98,
  // with the two shortest draws carrying the shortest summaries), so the change was removed rather
  // than kept because it was harmless.
  assert.match(src, /const SUMMARY_CHARS = 240;/);
  assert.equal(src.includes("const SUMMARY_CHARS = 600;"), false);
});
