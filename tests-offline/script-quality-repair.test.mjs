// Offline tests for the 2026-12-20 script quality repair (MIN_SCENE_WORDS + repeat rewrite).
// No network: the offender scan, the prompt and the merge are pure, and the model call is
// injected. Production shape under test is run 50610071403: 35 scenes at 25.6 words against the
// prompt's own 45-word minimum, with 160 unresolved opening/phrase repeats shipped.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MIN_SCENE_WORDS,
  findScriptQualityOffenders,
  buildSceneRepairPrompt,
  mergeRepairedScenes,
  repairScriptQuality,
  sceneWordStats,
} from "../scripts/cf-ai.js";

// Distinct, deterministic filler so every generated line opens with different words.
const line = (seed, words = 48) => {
  const out = [];
  for (let i = 0; i < words; i++) out.push(`${seed}${i}`);
  return out.join(" ");
};

test("a scene under the 45-word minimum is an offender; a full one is not", () => {
  const scenes = [{ line: line("a", 48) }, { line: line("b", 25) }];
  const offenders = findScriptQualityOffenders(scenes, { protectLast: false });
  assert.deepEqual(offenders.map((o) => o.index), [1]);
  assert.match(offenders[0].reasons.join(" "), /25<45 words/);
});

test("the closing call-to-action scene is never rewritten for length", () => {
  const scenes = [{ line: line("a", 48) }, { line: "The full book is on the High Definition Learning Group website." }];
  assert.deepEqual(findScriptQualityOffenders(scenes), []);
});

test("a later scene reusing an opening is flagged, the first one is kept", () => {
  const first = `here is how it starts ${line("a", 45)}`;
  const second = `here is how it starts ${line("b", 45)}`;
  const offenders = findScriptQualityOffenders([{ line: first }, { line: second }], { protectLast: false });
  assert.deepEqual(offenders.map((o) => o.index), [1]);
  assert.match(offenders[0].reasons.join(" "), /repeats the opening/);
});

test("a later scene repeating a 6-word phrase is flagged, the earlier one is not", () => {
  const shared = "the quiet cost of waiting here"; // 6 words: the phrase floor
  const scenes = [
    { line: `${shared} ${line("a", 45)}` },
    { line: `${line("b", 45)} ${shared} again` },
  ];
  const offenders = findScriptQualityOffenders(scenes, { protectLast: false });
  assert.deepEqual(offenders.map((o) => o.index), [1]);
  assert.match(offenders[0].reasons.join(" "), /repeated phrase/);
});

test("phrases already spoken earlier in the video count as repeats", () => {
  const scenes = [{ line: `the quiet cost of waiting here ${line("a", 45)}` }];
  const offenders = findScriptQualityOffenders(scenes, {
    protectLast: false,
    priorLines: ["Something earlier said the quiet cost of waiting here out loud today."],
  });
  assert.deepEqual(offenders.map((o) => o.index), [0]);
});

test("a clean script yields no offenders and no model call", async () => {
  const scenes = [line("a", 50), line("b", 50), line("c", 50)].map((l) => ({ line: l, visual: "v" }));
  assert.deepEqual(findScriptQualityOffenders(scenes, { protectLast: false }), []);
  let calls = 0;
  const result = await repairScriptQuality(scenes, {
    requestScenes: async () => {
      calls++;
      return [];
    },
  });
  assert.equal(calls, 0);
  assert.equal(result.accepted, 0);
  assert.equal(result.scenes, scenes);
});

test("the repair prompt states the minimum and quotes each offending line", () => {
  const scenes = [{ line: "A short opening about electricity." }, { line: line("b", 50) }];
  const offenders = findScriptQualityOffenders(scenes, { protectLast: false });
  const prompt = buildSceneRepairPrompt(scenes, offenders, { topic: "the AI economy", priorLines: ["An earlier line about data centres."] });
  // The band, not a bare minimum (main, 2026-12-22): a floor with no ceiling let the repair nearly
  // double every scene, so the prompt now states both ends.
  assert.match(prompt, new RegExp(`between ${MIN_SCENE_WORDS} and 55 words`));
  assert.match(prompt, /A short opening about electricity\./);
  assert.match(prompt, /ALREADY SPOKEN earlier in this video/);
  assert.match(prompt, /the AI economy/);
});

test("merge keeps improved rewrites and refuses ones that do not improve", () => {
  const scenes = [{ line: line("a", 20), visual: "old visual" }, { line: line("b", 20), visual: "v2" }];
  const offenders = [{ index: 0, reasons: ["20<45 words"], words: 20 }, { index: 1, reasons: ["20<45 words"], words: 20 }];
  const replacements = [
    { line: line("c", 50), visual: "new visual" },
    { line: line("d", 18), visual: "" }, // shorter and still under the minimum -> refused
  ];
  const merged = mergeRepairedScenes(scenes, offenders, replacements);
  assert.equal(merged.accepted, 1);
  assert.equal(merged.rejected, 1);
  assert.equal(merged.scenes[0].line, line("c", 50));
  assert.equal(merged.scenes[0].visual, "new visual");
  assert.equal(merged.scenes[1].line, line("b", 20));
  assert.equal(merged.scenes[1].visual, "v2");
});

test("repairScriptQuality makes exactly one call and reports before/after word stats", async () => {
  const scenes = [
    { line: line("a", 20), visual: "v1" },
    { line: line("b", 20), visual: "v2" },
    { line: "Closing line about the book." },
  ];
  let calls = 0;
  const result = await repairScriptQuality(scenes, {
    requestScenes: async (prompt, count) => {
      calls++;
      assert.equal(count, 2); // the closing scene is protected
      assert.match(prompt, /between 45 and 55 words/);
      return [{ line: line("c", 50), visual: "n1" }, { line: line("d", 50), visual: "n2" }];
    },
  });
  assert.equal(calls, 1);
  assert.equal(result.accepted, 2);
  assert.equal(result.before.totalWords, sceneWordStats(scenes).totalWords);
  assert.equal(result.scenes[0].line, line("c", 50));
  assert.equal(result.scenes[1].line, line("d", 50));
  assert.equal(result.after.totalWords, 50 + 50 + 5); // the protected closing scene is untouched
});

test("repair reports the repeat count it started with and what is left", async () => {
  const opening = "here is the thing about electricity";
  const scenes = [
    { line: `${opening} ${line("a", 45)}`, visual: "v1" },
    { line: `${opening} ${line("b", 45)}`, visual: "v2" },
    { line: "Closing line about the book." },
  ];
  const result = await repairScriptQuality(scenes, {
    requestScenes: async () => [{ line: line("c", 50), visual: "n1" }],
  });
  assert.equal(result.offenders.length, 1); // the later scene reusing the opening
  assert.ok(result.repeatsBefore > 0);
  assert.ok(result.repeatsAfter < result.repeatsBefore);
});

// A BATCH THAT CHANGED NOTHING IS THE LAST ONE PAID FOR (main, 2026-12-27). Run 52069353030 spent two
// batches of eight scenes to rewrite 3 of 16 offenders and move the total by four words. The stop is
// in the loop, so it is asserted in the source rather than through a network stub.
test("the repair stops after a batch that changed nothing", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../scripts/cf-ai.js", import.meta.url), "utf8");
  assert.match(src, /const changed = got\.some\(/);
  assert.match(src, /if \(!changed\) \{[\s\S]{0,200}?break;/);
  assert.match(src, /changed nothing - stopping rather than paying for batch/);
});
