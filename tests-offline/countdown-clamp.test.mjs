// The model honours minimums and ignores maximums, so the ceiling is enforced in code: every scene
// clamped to its role maximum at a sentence boundary, then the total trimmed to the budget, and the
// script refused before any clip is fetched if it still does not fit. Plus the spawn-argument guard
// that stops exec from failing with an opaque E2BIG.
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

test("today's shape: a 6494-word script is clamped to the budget at sentence boundaries", () => {
  // 22 scenes, 6494 words in total - the shape run 49098375507 produced (the run's own text was
  // never persisted, so this reproduces its aggregate size, not its sentences).
  const scenes = Array.from({ length: 22 }, (_, i) => sceneOf(i < 4 ? 296 : 295, `s${i}`));
  const before = scenes.reduce((a, s) => a + s.line.split(/\s+/).filter(Boolean).length, 0);
  assert.equal(before, 6494);

  const out = clampScenesToRoleMax(scenes);
  assert.ok(out.changed >= 22, "every scene had to be cut");
  assert.ok(out.after <= COUNTDOWN_MAX_TOTAL_WORDS, `${out.after} words must fit the ${COUNTDOWN_MAX_TOTAL_WORDS} budget`);
  for (const [i, scene] of out.scenes.entries()) {
    const { max } = sceneRole(i, out.scenes.length);
    const w = scene.line.split(/\s+/).filter(Boolean).length;
    assert.ok(w <= max, `scene ${i} is ${w} words, over its maximum ${max}`);
    assert.match(scene.line.trim(), /[.!?]$/, `scene ${i} still ends on a sentence boundary`);
  }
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
