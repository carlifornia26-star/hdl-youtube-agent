// The held countdown (2026-12-31) ran out of entry #1 into silence and stopped: no card, no hold.
// The outro was already its own call and its own scenes; what was missing was a segment after the
// last word. This guards the two things that segment needs to be a real ending.

import test from "node:test";
import assert from "node:assert/strict";

import { END_CARD_SECONDS, END_CARD_HOLD_FLOOR_SECONDS, END_CARD_TEXT } from "../scripts/countdown-video.js";

test("the end card holds for at least the three seconds main asked for", () => {
  assert.ok(END_CARD_SECONDS >= END_CARD_HOLD_FLOOR_SECONDS, `end card holds ${END_CARD_SECONDS}s, floor is ${END_CARD_HOLD_FLOOR_SECONDS}s`);
});

test("the end card carries words on screen, and the subscribe ask is in the card rather than only spoken", () => {
  assert.ok(END_CARD_TEXT.trim().length > 0);
  assert.match(END_CARD_TEXT, /subscribe/i);
});
