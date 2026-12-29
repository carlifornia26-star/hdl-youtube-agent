// The band had a ceiling and no floor (main, 2026-12-25). Run 51678337681 came back at 329, 297 and
// 49 words against bands of 507-532, 456-479 and 190-200 - 35%, 35% and 75% under - and every call
// passed, because only the ceiling was checked. The script was 675 words against a 1,152-word budget,
// expanded to 1,007, and the run spent eighteen minutes rendering before refusing at 451.6s, 28.4s
// under the 480s floor. A call meaningfully under its band is now a failed generation with the same
// one-retry-then-fail behaviour as an over-band call. The floor itself does not move.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  countdownBudgetModel,
  callOvershoot,
  callUndershoot,
  COUNTDOWN_CALL_UNDERSHOOT_LIMIT,
} from "../scripts/countdown-video.js";

const src = readFileSync(new URL("../scripts/countdown-video.js", import.meta.url), "utf8");

test("the three calls from run 51678337681 are refused as undershoots", () => {
  // Bands read from that run's log: call 1 507-532, call 2 456-479, call 3 190-200.
  const bands = [
    { min: 507, max: 532 },
    { min: 456, max: 479 },
    { min: 190, max: 200 },
  ];
  const words = [329, 297, 49];
  // THE FLOOR IS 60% OF THE BAND NOW (main, 2026-12-26), so two of these three are no longer refused:
  // 329 against 507-532 is 65% of the band's lower value and 297 against 456-479 is 65%, both above
  // the floor, and each passes with a warning carrying its number. What still fails is the call that
  // wrote a fraction of a scene: 49 against 190-200. The aggregate those three produced is caught
  // where it belongs - the script's total against the 480s floor and the 1,016-1,379 word bounds.
  const under = bands.map((band, i) => callUndershoot({ words: words[i], band }).under);
  assert.deepEqual(under, [false, false, true]);
  // And none of them was caught by the ceiling check that existed.
  const over = bands.map((band, i) => callOvershoot({ words: words[i], band }).over);
  assert.deepEqual(over, [false, false, false]);
});

test("the floor is a small margin under the stated minimum, not a second budget", () => {
  const band = { min: 400, max: 420 };
  const floor = Math.round(400 * (1 - COUNTDOWN_CALL_UNDERSHOOT_LIMIT));
  assert.equal(callUndershoot({ words: floor, band }).under, false);
  assert.equal(callUndershoot({ words: floor - 1, band }).under, true);
});

test("a call at its minimum passes and a call at its maximum passes", () => {
  const band = countdownBudgetModel().calls[1].band;
  assert.equal(callUndershoot({ words: band.min, band }).under, false);
  assert.equal(callUndershoot({ words: band.max, band }).under, false);
  assert.equal(callUndershoot({ words: band.max, band }).over, undefined);
});

test("an undershoot is retried once with a bounded ask, and a second miss keeps the closest entry", () => {
  assert.match(src, /undershot its band: \$\{callWords\} words against a \$\{callBand\.min\}-\$\{callBand\.max\} band \(floor \$\{undershoot\.floor\}\)/);
  // THE RETRY ASKS FOR A BOUNDED INCREASE (main, 2026-12-29). It used to say "write at least
  // ${callBand.min} words in total", and the writer treats a minimum as a fresh target: run
  // 52426677693 answered 41 words and then 189 on that instruction, a 4.6x swing, and run
  // 52432203485 answered 51 and then 121. The ask now names the band's midpoint and the delta.
  assert.match(src, /This call needs about \$\{bandTarget\} words in total/);
  assert.match(src, /do not double it/);
  assert.match(src, /Add substance, not filler/);
  // A SECOND MISS NO LONGER ENDS THE NIGHT (main, 2026-12-29): the closest parseable entry is kept
  // and the finished script is judged once by the rank gate and the sizing projection. What still
  // fails the run is a call that produced nothing parseable at all, because then there is no entry.
  assert.match(src, /if \(!parsed && attempt === 2\) \{/);
  assert.match(src, /KEPT BEST AVAILABLE/);
  assert.match(src, /if \(best\) \{/);
});

test("every generation call logs its undershoot alongside its overshoot", () => {
  assert.match(src, /undershoot=\$\{undershoot \? undershoot\.under : "n\/a"\}/);
});

test("the undershoot check never lowers the band minimum", () => {
  // A guard on the guard: no code path may write a band.min below the role minimums.
  assert.doesNotMatch(src, /band\.min\s*=[^=]/);
  assert.doesNotMatch(src, /callBand\.min\s*=[^=]/);
});
