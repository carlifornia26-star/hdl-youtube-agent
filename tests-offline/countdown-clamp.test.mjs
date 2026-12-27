// Test global-first trimming, the pre-stock refusal, and the spawn-argument guard.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import os from "node:os";
import {
  assertCountdownScriptSizing,
  clampLineToWords,
  clampScenesToRoleMax,
  dropScenesToCeiling,
  countdownFloorWords,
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
  // NEVER MID-SENTENCE (main, 2026-12-27): the trim stops at the last whole sentence under the room,
  // so the total lands at or under the ceiling rather than exactly on it.
  assert.ok(out.after <= 288, `trimmed to ${out.after}, expected at or under 288`);
  assert.ok(out.changed >= 1, `${out.changed} scene(s) trimmed`);
  // Any scene may be trimmed now that a trim stops at a sentence boundary: the ceiling is reached by
  // whichever lines can give up a whole sentence, not by the one longest line alone.
  assert.ok(out.scenes[0].line.split(/\s+/).length <= 90);
  assert.ok(out.scenes[1].line.split(/\s+/).length <= 88, `kept ${out.scenes[1].line.split(/\s+/).length} words`);
  assert.match(out.scenes[1].line.trim(), /[.!?]["')\]]?$/, "the trimmed line ends on a sentence boundary");
  assert.strictEqual(out.scenes[2], scenes[2]);
  assert.strictEqual(out.scenes[3], scenes[3]);
});

test("only the longest scenes are trimmed; compliant lines are never touched", () => {
  // The per-scene room is the ceiling divided by the scene count, so a two-scene call at 60 has room
  // for 30 each: the 80-word scene comes down to it and the 30-word scene is left exactly as it was.
  const scenes = [sceneOf(80), sceneOf(30)];
  const out = clampScenesToRoleMax(scenes, 60);
  assert.equal(out.after, 60);
  assert.equal(out.changed, 1);
  assert.strictEqual(out.scenes[1], scenes[1]);
});

test("a rounding overage is trimmed to the ceiling instead of refusing the call", () => {
  // Run 51953376711: 124 words against a 122 ceiling, every scene inside its role range, so the
  // role-max pass had nothing to cut. Within 5% of the ceiling the longest scenes are trimmed toward
  // their role MINIMUMS - never below - so a two-word overage does not cost the night.
  const scenes = [sceneOf(45), sceneOf(40), sceneOf(39)];
  const out = clampScenesToRoleMax(scenes, 122);
  assert.ok(out.after <= 122, `trimmed to ${out.after}, expected at or under 122`);
  assert.equal(out.scenes.length, 3, "no scene is dropped");
  // The scene over its share of the ceiling is cut at a sentence boundary, never inside one.
  assert.ok(out.scenes[0].line.trim().split(/\s+/).length <= 43);
  assert.match(out.scenes[0].line.trim(), /[.!?]["')\]]?$/, "no fragment is left behind");
  assert.strictEqual(out.scenes[1], scenes[1]);
  assert.strictEqual(out.scenes[2], scenes[2]);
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
  // a single unsplittable sentence is NOT cut at all (main, 2026-12-27): the old fallback sliced at a
  // word count and glued a full stop on the end, which is how "with its intricate plot and memorable."
  // reached the narration of run 52128768046. An empty result tells the clamp to leave the scene alone,
  // so the call stays over its ceiling and is refused and retried instead of shipping a fragment.
  const monster = words(80).replace(/\./g, "") + ".";
  assert.equal(clampLineToWords(monster, 30), "", "an unsplittable line is not cut mid-sentence");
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
  const masterIdx = src.indexOf('requireLongFormMaster(uploadPath, "upload")');
  const uploadIdx = src.indexOf("await uploadVideo(");
  assert.ok(masterIdx > 0 && uploadIdx > 0 && masterIdx < uploadIdx, "master assertion must precede the upload");
  // sizing gate checked before any clip is fetched (main, 2026-12-24: the clamp and the drop lever
  // are retired from the build path, so the gate is what has to run before the first clip)
  const gateIdx = src.indexOf("assertCountdownScriptSizing(scenes, { requestedScenes, maxTotalWords })");
  const clipIdx = src.indexOf("await fetchStockClip(");
  assert.ok(gateIdx > 0 && clipIdx > 0 && gateIdx < clipIdx, "the sizing gate must precede clip fetching");
  // degenerate-audio label carries the text size that triggered it
  const voice = readFileSync(new URL("../scripts/voice.js", import.meta.url), "utf8");
  assert.match(voice, /Kokoro TTS \(\$\{String\(text\)\.length\} chars/);
});

// --- Over-ceiling recovery (main, 2026-12-19) ------------------------------------------------
// Run 50392902430: 1,384 words after role clamping, 8 words of eligible overage, refused to build.
// The drop lever has to reach the ceiling without a model call, without cutting the intro, the
// outro or a show's reveal, and without falling through the floor into a short master.
function overCeilingScript({ intro = 60, show = [44, 42, 42], outro = 50 } = {}) {
  const scenes = [sceneOf(intro)];
  for (let i = 0; i < 10; i++) for (const size of show) scenes.push(sceneOf(size));
  scenes.push(sceneOf(outro));
  return scenes;
}

test("the clamp alone reaches the ceiling now, so no scene has to be dropped", () => {
  // With the role maxima gone the per-scene room is the ceiling divided by the scene count, which is
  // always enough to bring a call back inside it (main, 2026-12-27). The drop path stays for the
  // scripts the clamp refuses to touch, but a normal overage no longer costs an entry - and an entry
  // is exactly what this countdown exists to keep.
  const scenes = overCeilingScript();
  const clamped = clampScenesToRoleMax(scenes);
  assert.ok(clamped.after <= COUNTDOWN_MAX_TOTAL_WORDS, `clamped to ${clamped.after}`);
  assert.equal(clamped.scenes.length, scenes.length, "every scene is kept");
  assert.ok(clamped.after >= countdownFloorWords() * 0.8, `trimmed to ${clamped.after}, still a script`);
});

test("recovery never removes the intro, the outro, or a show's reveal", () => {
  const scenes = overCeilingScript({ show: [30, 90, 90] });
  const out = dropScenesToCeiling(scenes, COUNTDOWN_MAX_TOTAL_WORDS);
  const keptIndexes = new Set(out.scenes.map((scene) => scenes.indexOf(scene)));
  assert.ok(keptIndexes.has(0), "intro was dropped");
  assert.ok(keptIndexes.has(scenes.length - 1), "outro was dropped");
  for (let show = 0; show < 10; show++) {
    assert.ok(keptIndexes.has(1 + show * 3), `show ${show} lost its reveal`);
  }
});

test("recovery refuses to drop through the floor and reports what it could not fix", () => {
  // Overage small enough that only a whole scene could clear it, but every scene is wide enough
  // that dropping one would undershoot the floor: the trim path has to do the work instead.
  const scenes = overCeilingScript({ show: [40, 40, 40] });
  const out = dropScenesToCeiling(scenes, COUNTDOWN_MAX_TOTAL_WORDS);
  assert.ok(out.after <= COUNTDOWN_MAX_TOTAL_WORDS);
  assert.ok(out.after >= countdownFloorWords());
});

test("a script already under the ceiling is returned untouched", () => {
  const scenes = overCeilingScript({ intro: 40, show: [30, 30, 30], outro: 40 });
  const out = dropScenesToCeiling(scenes, COUNTDOWN_MAX_TOTAL_WORDS);
  assert.equal(out.after, out.before);
  assert.equal(out.dropped.length, 0);
  assert.strictEqual(out.scenes, scenes);
});

test("the retired levers stay exported for their unit tests, and the build path no longer calls them", () => {
  const src = readFileSync(new URL("../scripts/countdown-video.js", import.meta.url), "utf8");
  assert.match(src, /export function clampScenesToRoleMax\(/);
  assert.match(src, /export function dropScenesToCeiling\(/);
  assert.equal(src.indexOf("const clamped = clampScenesToRoleMax(scenes, maxTotalWords);"), -1,
    "the build path must not clamp an over-sized script");
  assert.equal(src.indexOf("dropScenesToCeiling(scenes, maxTotalWords)"), -1,
    "the build path must not drop scenes to reach the ceiling");
});

// --- Sizing gate (main, 2026-12-24) ----------------------------------------------------------
// The clamp is retired from the build path: a script that has to be corrected after the fact was
// never written to the budget. Run 51454108112 wrote 2,095 words against a 1,295-word budget and
// published after a 44% cut and five dropped scenes; that is now a refusal before any clip is
// fetched.
test("the sizing gate passes a script that was written to the budget", () => {
  const scenes = overCeilingScript({ intro: 40, show: [40, 40, 40], outro: 40 });
  const total = assertCountdownScriptSizing(scenes, { requestedScenes: scenes.length, maxTotalWords: COUNTDOWN_MAX_TOTAL_WORDS });
  assert.ok(total <= COUNTDOWN_MAX_TOTAL_WORDS);
});

test("the sizing gate refuses an over-sized script instead of trimming it", () => {
  const scenes = overCeilingScript({ intro: 60, show: [44, 42, 42], outro: 50 });
  assert.throws(
    () => assertCountdownScriptSizing(scenes, { requestedScenes: scenes.length, maxTotalWords: COUNTDOWN_MAX_TOTAL_WORDS }),
    /words against the \d+-word ceiling, \d+% over/
  );
});

test("the sizing gate refuses a script that returned the wrong number of scenes", () => {
  const scenes = overCeilingScript({ intro: 40, show: [40, 40, 40], outro: 40 });
  assert.throws(
    () => assertCountdownScriptSizing(scenes, { requestedScenes: scenes.length + 6, maxTotalWords: COUNTDOWN_MAX_TOTAL_WORDS }),
    /scene\(s\) returned against \d+ requested/
  );
});
