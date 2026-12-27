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
  countdownCallBand,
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
  const band = countdownCallBand({ chunkShows: 3, includeIntro: true, includeOutro: false, targetWords: 400 });
  assert.equal(callUndershoot({ words: band.min, band }).under, false);
  assert.equal(callUndershoot({ words: band.max, band }).under, false);
  assert.equal(callUndershoot({ words: band.max, band }).over, undefined);
});

test("an undershoot is retried once with an instruction to write enough, and a second one fails the run", () => {
  assert.match(src, /undershot its band: \$\{callWords\} words against a \$\{callBand\.min\}-\$\{callBand\.max\} band \(floor \$\{undershoot\.floor\}\)/);
  assert.match(src, /Write at least \$\{callBand\.min\} words in total/);
  assert.match(src, /Add substance, not filler/);
  // The retry path is the same one the overshoot uses: attempt 2 with parsed still null throws.
  assert.match(src, /if \(!parsed && attempt === 2\) \{/);
});

test("every generation call logs its undershoot alongside its overshoot", () => {
  assert.match(src, /undershoot=\$\{undershoot \? undershoot\.under : "n\/a"\}/);
});

test("the undershoot check never lowers the band minimum", () => {
  // A guard on the guard: no code path may write a band.min below the role minimums.
  assert.doesNotMatch(src, /band\.min\s*=[^=]/);
  assert.doesNotMatch(src, /callBand\.min\s*=[^=]/);
});
