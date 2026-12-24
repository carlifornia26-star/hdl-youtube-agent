// The entry count is derived from the budget (main, 2026-12-24). Run 51454108112 encoded 1,308
// words to 556.0s - 2.35 words a second of encoded master against the 2.59 the word budget assumed,
// the difference being per-scene overhead. Ten shows cannot fit once that is subtracted, so the
// count is computed and the title follows it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  deriveEntryCount,
  countdownFloorWordsWithOverhead,
  countdownWordBand,
  countdownScenesForShows,
  SCENE_OVERHEAD_SECONDS,
  ENTRY_FIT_HEADROOM,
} from "../scripts/countdown-video.js";

test("af_heart's measured rate derives seven entries, not ten", () => {
  const fit = deriveEntryCount({ wordsPerSecond: 2.59, budgetSeconds: 500 });
  assert.equal(fit.fitted, true);
  assert.equal(fit.entries, 7);
  assert.equal(fit.scenes, 23);
  assert.ok(fit.minimumWords <= fit.speechWords * (1 - ENTRY_FIT_HEADROOM));
});

test("eight fails the headroom rule, and that is what makes it seven", () => {
  // Eight would fit a zero-headroom test (1,030 minimums against 1,082 words) and main's rule is
  // that it must not: every estimate in this lane has been wrong in the same direction.
  const eightScenes = countdownScenesForShows(8);
  const eightWords = Math.floor((500 - eightScenes * SCENE_OVERHEAD_SECONDS) * 2.59);
  assert.ok(countdownWordBand(8).min > eightWords * (1 - ENTRY_FIT_HEADROOM));
});

test("a slower voice derives fewer entries, and an impossible voice derives none", () => {
  const slow = deriveEntryCount({ wordsPerSecond: 1.67, budgetSeconds: 500 });
  assert.ok(slow.entries === 0 || slow.entries < 7, `got ${slow.entries}`);
  const impossible = deriveEntryCount({ wordsPerSecond: 0.2, budgetSeconds: 500 });
  assert.equal(impossible.entries, 0);
  assert.equal(impossible.fitted, false);
});

test("the floor is measured with the same overhead the budget uses", () => {
  assert.equal(countdownFloorWordsWithOverhead(23, { wordsPerSecond: 2.59 }), Math.ceil((480 - 23 * SCENE_OVERHEAD_SECONDS) * 2.59));
  assert.ok(countdownFloorWordsWithOverhead(23, { wordsPerSecond: 2.59 }) < Math.ceil(480 * 2.59));
});

test("the title carries the derived count instead of a hardcoded ten", () => {
  const code = readFileSync(new URL("../scripts/countdown-video.js", import.meta.url), "utf8");
  assert.match(code, /`Top \$\{count\} Best Series of \$\{year\} So Far/);
  assert.match(code, /`\$\{count\} New Series Everyone Will Be Talking About/);
  assert.match(code, /number: \(count = COUNTDOWN_SHOWS\) => `TOP \$\{count\}`/);
});
