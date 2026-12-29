// A REFUSED REPAIR HAS TO SAY WHY IT WAS REFUSED (main, 2026-12-29). Both countdown runs that died in
// the small hours - 52426677693 at 01:38Z and 52432203485 at 02:19Z - reported the same thing:
//
//   overshot its band: 189 words against a 92-112 band (limit 112)
//
// The clamp had actually cut that call to 84 words, and the acceptance test of the day refused it for
// landing under the band's floor. The message named the number BEFORE the repair, so it described a
// fault the repair had already fixed and said nothing about the one it had not. These tests pin the
// reason a refusal reports, so the next failure describes itself.
import { test } from "node:test";
import assert from "node:assert/strict";
import { repairRefusalReason } from "../scripts/countdown-video.js";

test("a repair refused only for landing under the floor says so, with the words it landed on", () => {
  const why = repairRefusalReason({
    scenesIntact: true,
    entriesIntact: true,
    atOrAboveFloor: false,
    missingReveals: 0,
    repairedWords: 84,
    callFloor: 92,
  });
  assert.equal(why, "clamped to 84 words, under the 92-word floor");
});

test("a repair refused for losing a rank reveal says how many, and does not mention word counts", () => {
  const why = repairRefusalReason({
    scenesIntact: true,
    entriesIntact: false,
    atOrAboveFloor: true,
    missingReveals: 2,
    repairedWords: 104,
    callFloor: 55,
  });
  assert.equal(why, "2 rank reveal(s) lost in the clamp");
  assert.ok(!/words/.test(why), "a reveal fault is not a word-count fault");
});

test("a repair refused for losing a scene says that, not that the words were wrong", () => {
  const why = repairRefusalReason({
    scenesIntact: false,
    entriesIntact: true,
    atOrAboveFloor: true,
    missingReveals: 0,
    repairedWords: 96,
    callFloor: 55,
  });
  assert.equal(why, "a scene was lost in the clamp");
});

test("every failing condition is named, in one line, when more than one failed", () => {
  const why = repairRefusalReason({
    scenesIntact: false,
    entriesIntact: false,
    atOrAboveFloor: false,
    missingReveals: 1,
    repairedWords: 40,
    callFloor: 55,
  });
  assert.ok(why.includes("a scene was lost in the clamp"));
  assert.ok(why.includes("1 rank reveal(s) lost in the clamp"));
  assert.ok(why.includes("clamped to 40 words, under the 55-word floor"));
  assert.equal(why.split("; ").length, 3);
});

test("a refusal that cannot name a failed condition still says something a reader can act on", () => {
  const why = repairRefusalReason({
    scenesIntact: true,
    entriesIntact: true,
    atOrAboveFloor: true,
    missingReveals: 0,
    repairedWords: 100,
    callFloor: 55,
  });
  assert.equal(why, "the clamp could not bring it inside the band");
  assert.ok(why.length > 10);
});
