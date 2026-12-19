// The over-ceiling recovery only helps if the build path actually calls it. Run 50392902430 died
// against the 1,300-word ceiling with the clamp recovering 8 of the 92 words it needed; the drop
// lever exists for exactly that shape, and this pins its place in the order: clamp, then recovery,
// then the refusal as the last resort.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("the build path runs the recovery between the clamp and the refusal", () => {
  const src = readFileSync(new URL("../scripts/countdown-video.js", import.meta.url), "utf8");
  const clampAt = src.indexOf("const clamped = clampScenesToRoleMax(scenes, maxTotalWords);");
  const dropAt = src.indexOf("dropScenesToCeiling(scenes, maxTotalWords)");
  const refuseAt = src.indexOf("refusing at script stage before any clip is fetched");
  assert.ok(clampAt > 0, "clamp call not found");
  assert.ok(dropAt > clampAt, "recovery must run after the clamp");
  assert.ok(refuseAt > dropAt, "the refusal must remain the last resort, after the recovery");
});

test("the recovery is exported and defaults to the ceiling and the floor", () => {
  const src = readFileSync(new URL("../scripts/countdown-video.js", import.meta.url), "utf8");
  assert.match(src, /export function dropScenesToCeiling\(/);
  assert.match(src, /maxTotalWords = COUNTDOWN_MAX_TOTAL_WORDS/);
  assert.match(src, /floorWords = countdownFloorWords\(\)/);
});
