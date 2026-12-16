// Test global-first trimming, the pre-stock refusal, and the spawn-argument guard.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import os from "node:os";
import {
  clampLineToWords,
  clampScenesToRoleMax,
  sceneRole,
  COUNTDOWN_MAX_TOTAL_WORDS,
} from "../scripts/countdown-video.js";
import { prepareSpawnArgs, MAX_SPAWN_ARG_CHARS } from "../scripts/render.js";

const WORDS = "alpha bravo charlie delta echo foxtrot golf hotel india juliet".split(" ");
const words = (n) => Array.from({ length: n }, (_, i) => WORDS[i % WORDS.length]).join(" ");

// Sentences of at most ten words, so a sentence-boundary clamp has somewhere to cut.
function sceneOf(wordCount, seed = "") {
  const sentences = [];
  let left = wordCount;
  let i = 0;
  while (left > 0) {
    const take = Math.min(10, left);
    sentences.push(`${words(take)}.`);
    left -= take;
    i++;
  }
  return { line: sentences.join(" "), visual: "night city" };
}

test("the 1,003-word short run shape keeps its 74 words of local overage", () => {
  const scenes = [sceneOf(100), sceneOf(79), ...Array.from({ length: 30 }, (_, i) => sceneOf(i < 14 ? 28 : 27))];
  const out = clampScenesToRoleMax(scenes);
  assert.equal(out.before, 1003);
  assert.equal(out.after, 1003);
  assert.equal(out.changed, 0);
  assert.strictEqual(out.scenes, scenes);
  assert.strictEqual(clampScenesToRoleMax(scenes, 1003).scenes, scenes);
});

test("over budget trims the longest eligible scene first and stops exactly at the ceiling", () => {
  const scenes = [sceneOf(90), sceneOf(95), sceneOf(65), sceneOf(45)];
  const out = clampScenesToRoleMax(scenes, 288);
  assert.equal(out.before, 295);
  assert.equal(out.after, 288);
  assert.equal(out.changed, 1);
  assert.strictEqual(out.scenes[0], scenes[0]);
  assert.equal(out.scenes[1].line.split(/\s+/).length, 88);
  assert.strictEqual(out.scenes[2], scenes[2]);
  assert.strictEqual(out.scenes[3], scenes[3]);
});

test("any residual global overage is left for the existing refusal, not taken from compliant lines", () => {
  const scenes = [sceneOf(65), sceneOf(35)];
  const out = clampScenesToRoleMax(scenes, 90);
  assert.equal(out.after, 95);
  assert.equal(out.changed, 1);
  assert.strictEqual(out.scenes[1], scenes[1]);
});

test("a compliant script is left exactly as it was", () => {
  const scenes = Array.from({ length: 22 }, (_, i) => {
    const { min, max } = sceneRole(i, 22);
    return sceneOf(Math.min(max, min + 5), `c${i}`);
  });
  const before = scenes.map((s) => s.line);
  const out = clampScenesToRoleMax(scenes);
  assert.equal(out.changed, 0);
  assert.deepEqual(out.scenes.map((s) => s.line), before);
  assert.equal(out.before, out.after);
});

test("clampLineToWords cuts at a sentence boundary, never mid-sentence", () => {
  const line = sceneOf(60).line;
  const cut = clampLineToWords(line, 25);
  assert.ok(cut.split(/\s+/).filter(Boolean).length <= 25);
  assert.match(cut, /[.!?]$/);
  // a single unsplittable sentence still gets cut, and still ends like a sentence
  const monster = words(80).replace(/\./g, "") + ".";
  const hard = clampLineToWords(monster, 30);
  assert.ok(hard.split(/\s+/).filter(Boolean).length <= 30);
  assert.match(hard, /[.!?]$/);
});

test("a filter graph too large for argv is moved to a script file, other huge args are refused", async () => {
  const huge = "drawtext=" + "x".repeat(MAX_SPAWN_ARG_CHARS + 1000);
  const args = ["-y", "-i", "in.mp4", "-filter_complex", huge, "-map", "[v]", "out.mp4"];
  const prepared = await prepareSpawnArgs("ffmpeg", args);
  const idx = prepared.indexOf("-filter_complex_script");
  assert.ok(idx > 0, "filter graph must become -filter_complex_script");
  const file = prepared[idx + 1];
  assert.ok(existsSync(file), "the filter graph must be written to a file");
  assert.ok(!prepared.includes(huge), "the huge string must not stay in argv");

  await assert.rejects(prepareSpawnArgs("ffmpeg", ["-i", "a", huge]), /spawn arg guard/);

  // a normal command is untouched
  const small = ["-y", "-i", "in.mp4", "-filter_complex", "[0:v]scale=1920:1080[v]", "out.mp4"];
  assert.deepEqual(await prepareSpawnArgs("ffmpeg", small), small);
});

test("the invariants are asserted before the upload, not just computed", () => {
  const src = readFileSync(new URL("../scripts/countdown-video.js", import.meta.url), "utf8");
  // master duration checked before the upload call
  const masterIdx = src.indexOf("Duration invariant violated on the assembled master");
  const uploadIdx = src.indexOf("await uploadVideo(");
  assert.ok(masterIdx > 0 && uploadIdx > 0 && masterIdx < uploadIdx, "master assertion must precede the upload");
  // ceiling checked before any clip is fetched
  const clampIdx = src.indexOf("const clamped = clampScenesToRoleMax(scenes, maxTotalWords)");
  const clipIdx = src.indexOf("await fetchStockClip(");
  assert.ok(clampIdx > 0 && clipIdx > 0 && clampIdx < clipIdx, "clamp must precede clip fetching");
  // degenerate-audio label carries the text size that triggered it
  const voice = readFileSync(new URL("../scripts/voice.js", import.meta.url), "utf8");
  assert.match(voice, /Kokoro TTS \(\$\{String\(text\)\.length\} chars/);
});
