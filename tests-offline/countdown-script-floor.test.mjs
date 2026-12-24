// An under-sized script is refused at script stage, on the projection the run already logs, before
// any clip is fetched (main, 2026-12-25). Run 51678337681 logged "Usable word budget after cleanup:
// 1007/1152 (87%), 145 short; projected voice 388.8s vs 500s" at 22:33 and then fetched clips,
// narrated, normalised and rendered for eighteen minutes before refusing at 451.6s. The floor stays
// at 480s: a short script is a script-sizing failure, not a reason to lower the gate.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  countdownScriptSizingProjection,
  countdownFloorWordsWithOverhead,
  SCENE_OVERHEAD_SECONDS,
} from "../scripts/countdown-video.js";
import { MASTER_TARGET_SECONDS as TARGET_MIN_SECONDS } from "../scripts/runtime-budget.js";

const src = readFileSync(new URL("../scripts/countdown-video.js", import.meta.url), "utf8");

test("run 51678337681 would have been refused at script stage", () => {
  // 1,007 words, 23 scenes, 388.8s of projected speech (2.59 words/s on that run's own numbers).
  const projection = countdownScriptSizingProjection(1007, 23, 1007 / 388.8);
  assert.equal(projection.short, true);
  assert.ok(projection.projectedMasterSeconds < TARGET_MIN_SECONDS);
  assert.equal(Math.round(projection.projectedSpeechSeconds), 389);
  assert.equal(projection.floorWords, countdownFloorWordsWithOverhead(23, { wordsPerSecond: 1007 / 388.8 }));
  assert.ok(projection.floorWords > 1007);
});

test("the floor is the owner's 480s, unchanged, and it is checked before the build", () => {
  assert.equal(TARGET_MIN_SECONDS, 480);
  const throwAt = src.indexOf("Countdown script too short at script stage");
  const clipAt = src.indexOf("const clipPath = path.join(BUILD_DIR, `clip_${index}.mp4`)");
  assert.ok(throwAt > 0 && clipAt > 0);
  assert.ok(throwAt < clipAt, "the refusal must come before the first clip fetch");
  // The projection is logged on every run, pass or fail, so the next shortfall is visible in the log
  // without waiting for the render.
  assert.match(src, /Script sizing before build: \$\{totalWords\} words over \$\{scenes\.length\} scenes projects/);
});

test("a script that clears the floor is not refused, and a borderline one is left to the encoded gate", () => {
  const wordsPerSecond = 2.59;
  // 1,150 words over 23 scenes: 444s speech + 55.2s overhead = 499s of master, clear of 480s.
  const healthy = countdownScriptSizingProjection(1150, 23, wordsPerSecond);
  assert.equal(healthy.short, false);
  // Exactly 5s short is inside the tolerance and is left for the encoded master to judge.
  const justShort = countdownScriptSizingProjection(
    Math.ceil((TARGET_MIN_SECONDS - 5 - 23 * SCENE_OVERHEAD_SECONDS) * wordsPerSecond),
    23,
    wordsPerSecond
  );
  assert.equal(justShort.short, false);
  // One word fewer than the floor words, well outside the tolerance, is refused.
  const floorWords = countdownFloorWordsWithOverhead(23, { wordsPerSecond });
  const clearlyShort = countdownScriptSizingProjection(floorWords - 40, 23, wordsPerSecond);
  assert.equal(clearlyShort.short, true);
});

test("the check reads the scene overhead the build uses, not a second number", () => {
  assert.equal(SCENE_OVERHEAD_SECONDS, 2.4);
  assert.match(src, /overheadSeconds = SCENE_OVERHEAD_SECONDS/);
});
