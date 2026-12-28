// THE RANK REVEAL IS THE PRODUCT (main, 2026-12-27). Run 52128768046 shipped seven of ten entries with
// no rank anywhere in the narration while every call logged "1/1 rank reveal(s) intact": the old test
// was `(^|[^0-9])#?<rank>([^0-9]|$)`, which the hash optional and a bare number anywhere in the call
// satisfied. The strict test is the entry's opening: "#<rank>. <title>", title from the source record.
// These tests pin the test, the clamp's protection of it, and that the score is taken on the final
// script rather than on a draft.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { missingRankReveals, clampScenesToRoleMax } from "../scripts/countdown-video.js";

const src = readFileSync(new URL("../scripts/countdown-video.js", import.meta.url), "utf8");
const shows = [{ name: "War" }, { name: "Fightland" }, { name: "Belle Collective: Birmingham" }];

test("the reveal has to open the entry, with the hash, the number, a full stop and the title", () => {
  const good = [
    { line: "#3. War. This show is worth watching because it combines drama." },
    { line: "#2. Fightland. In the shadows of the boxing world." },
    { line: "#1. Belle Collective: Birmingham. You meet the strong female lead." },
  ];
  assert.deepEqual(missingRankReveals(good, shows, 3), []);
  // A bare number elsewhere in the entry is exactly what the old test accepted, and it is not a reveal.
  const bare = [{ line: "You will discover War, a show with 3 strong leads." }, { line: "#2. Fightland. x." }, { line: "#1. Belle Collective: Birmingham. y." }];
  assert.deepEqual(missingRankReveals(bare, shows, 3).map((s) => s.name), ["War"]);
  // The hash is required: "3. War." is not a reveal.
  const noHash = [{ line: "3. War. This show is worth watching." }, { line: "#2. Fightland. x." }, { line: "#1. Belle Collective: Birmingham. y." }];
  assert.deepEqual(missingRankReveals(noHash, shows, 3).map((s) => s.name), ["War"]);
  // The title is matched as the source record has it, so a wrong title fails.
  const wrongTitle = [{ line: "#3. Wars. This show is worth watching." }, { line: "#2. Fightland. x." }, { line: "#1. Belle Collective: Birmingham. y." }];
  assert.deepEqual(missingRankReveals(wrongTitle, shows, 3).map((s) => s.name), ["War"]);
});

test("the clamp never trims away a leading reveal sentence", () => {
  // A 1,729-word draft clamped to 112 over three scenes: the reveal line keeps "#3. War." even though
  // its room is 37 words, and the other scenes absorb the trim.
  const sentence = (n) => Array(n).fill("word").join(" ") + ".";
  const filler = (sentences) => Array(sentences).fill(sentence(10)).join(" ");
  const reveal = "#3. War. " + filler(12);
  const scenes = [
    { line: reveal },
    { line: filler(20) },
    { line: filler(20) },
  ];
  const out = clampScenesToRoleMax(scenes, 112);
  assert.ok(out.scenes[0].line.startsWith("#3. War."), `reveal kept: ${out.scenes[0].line.slice(0, 40)}`);
  assert.ok(out.after <= 112, `clamped total ${out.after}`);
});

test("the score that counts is taken on the final script, after the clamp and the repairs", () => {
  // The gate has to sit after the repeat repair, not in the per-call loop.
  const gate = src.indexOf("THE RANK CHECK RUNS ON THE FINAL SCRIPT");
  const repair = src.indexOf("const repair = repairRepeatedSentences(scenes);");
  assert.ok(gate > repair && repair > 0, "the final rank gate runs after the repeat repair");
  assert.match(src, /throw new Error\(\s*`the final script is missing \$\{missing\.length\} rank reveal/);
  assert.match(src, /RANK REVEALS MISSING from the final script/);
});

// THE REPAIR MAY NOT DELETE A REVEAL EITHER (main, 2026-12-27). The repair rewrote 15 of 29 scenes after
// the clamp on run 52128768046 and seven entries came back with no rank: a rewritten scene one is a
// why-line. A scene that opens with "#<rank>. <title>." keeps that sentence - the rewrite carries it or
// it is pinned back on the front.
test("a repair rewrite cannot drop the reveal it was given", async () => {
  const { mergeRepairedScenes } = await import("../scripts/cf-ai.js");
  const scenes = [
    { line: "#3. War. This show is worth watching because it is tense and quick.", visual: "tv" },
    { line: "A second scene about the same show, short and plain.", visual: "tv" },
  ];
  const offenders = [{ index: 0, words: 11 }];
  // The rewrite comes back as a why-line with no rank, which is exactly what shipped seven times.
  const merged = mergeRepairedScenes(scenes, offenders, [{ line: "You'll discover a world of intense action and gripping storylines, where the sound of pounding fists fills the air.", visual: "tv" }], { minWords: 5, maxWords: 60 });
  assert.equal(merged.accepted, 1);
  assert.match(merged.scenes[0].line, /^#3\. War\./, "the reveal is pinned to the front of the rewrite");
  assert.match(merged.scenes[0].line, /You'll discover a world of intense action/, "the rewrite is kept behind it");
  // A rewrite that already carries the reveal is left as it is, not doubled.
  const kept = mergeRepairedScenes(scenes, offenders, [{ line: "#3. War. A tighter sentence about the same show.", visual: "tv" }], { minWords: 5, maxWords: 60 });
  assert.equal((kept.scenes[0].line.match(/#3\. War\./g) || []).length, 1);
});
