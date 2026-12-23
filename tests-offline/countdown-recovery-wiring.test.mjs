// The build path must size the script, not repair it (main, 2026-12-24). Run 51454108112 was asked
// for 1,295 words, wrote 2,095, expanded to 2,701, was repaired to 2,737, had 44% cut by the clamp
// and then lost five whole scenes to the ceiling before publishing at 556s. The clamp and the drop
// lever are retired from the live path: an over-sized script is refused before a clip is fetched.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../scripts/countdown-video.js", import.meta.url), "utf8");

test("the build path runs the sizing gate and does not clamp", () => {
  const gateAt = src.indexOf("assertCountdownScriptSizing(scenes, { requestedScenes, maxTotalWords })");
  const logAt = src.indexOf("logUsableWordBudget(totalWords, runtimeBudget)");
  assert.ok(gateAt > 0, "sizing gate call not found in the build path");
  assert.ok(logAt > gateAt, "the budget log must follow the gate");
  assert.equal(src.indexOf("const clamped = clampScenesToRoleMax(scenes, maxTotalWords);"), -1,
    "the build path must no longer clamp the script");
  assert.equal(src.indexOf("dropScenesToCeiling(scenes, maxTotalWords)"), -1,
    "the build path must no longer drop scenes to reach the ceiling");
});

test("the gate refuses an over-sized or short-counted script with the numbers", () => {
  assert.match(src, /export function assertCountdownScriptSizing\(/);
  assert.match(src, /scene\(s\) returned against/);
  assert.match(src, /words against the \$\{maxTotalWords\}-word ceiling/);
});

test("the retired levers stay exported and defaulted to the ceiling and the floor", () => {
  assert.match(src, /export function dropScenesToCeiling\(/);
  assert.match(src, /maxTotalWords = COUNTDOWN_MAX_TOTAL_WORDS/);
  assert.match(src, /floorWords = countdownFloorWords\(\)/);
});
