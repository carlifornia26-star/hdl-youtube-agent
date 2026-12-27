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

// The single-scene roles shrank on 2026-12-27 (intro 20-40, outro 15-30), which frees 35 words of
// fixed minimum: on this legacy derivation (2.4s a scene, no fitted hold) eight entries now clear the
// headroom rule where seven did. The live path counts down from ten with the fitted 2.73s hold and
// still derives ten; this is the older arithmetic's answer and it moves with the role table.
test("af_heart's measured rate derives eight entries on the legacy arithmetic, not ten", () => {
  const fit = deriveEntryCount({ wordsPerSecond: 2.59, budgetSeconds: 500 });
  assert.equal(fit.fitted, true);
  assert.equal(fit.entries, 8);
  assert.equal(fit.scenes, 26);
  assert.ok(fit.minimumWords <= fit.speechWords * (1 - ENTRY_FIT_HEADROOM));
});

test("nine fails the headroom rule, and that is what makes it eight", () => {
  // Nine would fit a zero-headroom test (1,115 minimums against 1,114 words) and main's rule is
  // that it must not: every estimate in this lane has been wrong in the same direction.
  const nineScenes = countdownScenesForShows(9);
  const nineWords = Math.floor((500 - nineScenes * SCENE_OVERHEAD_SECONDS) * 2.59);
  assert.ok(countdownWordBand(9).min > nineWords * (1 - ENTRY_FIT_HEADROOM));
});

test("a slower voice derives fewer entries, and an impossible voice derives none", () => {
  const slow = deriveEntryCount({ wordsPerSecond: 1.67, budgetSeconds: 500 });
  assert.ok(slow.entries === 0 || slow.entries < 8, `got ${slow.entries}`);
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
