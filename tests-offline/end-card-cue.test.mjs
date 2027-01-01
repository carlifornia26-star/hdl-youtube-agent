// THE CARD HAS TO FIT IN ONE CHUNK, NOT JUST BE SHORT (main, 2026-12-31). Countdown 51 shipped a
// five-word card - "Subscribe for the next countdown" - through a renderer that draws captions in
// chunks of 2, 3 or 4 words, so the last frames read "SUBSCRIBE FOR THE NEXT" and then "COUNTDOWN"
// alone. Measured on the published master: 8:56, 8:57 and 8:58 all showed "SUBSCRIBE FOR THE NEXT",
// 8:59 and 8:59.8 showed "COUNTDOWN", and the video ends at 8:59.98. The sentence was never on
// screen at once and the last word had one second.
//
// The two-word card cannot split at any chunk size in the pool. These tests hold that property to
// the pool rather than to today's text, so a new style with a smaller chunk, or a longer card,
// fails here instead of on a published video.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  END_CARD_TEXT,
  END_CARD_MAX_WORDS,
  END_CARD_MIN_CHUNK_WORDS,
  assertEndCardFitsOneChunk,
} from "../scripts/countdown-video.js";
import { CAPTION_STYLE_POOL } from "../scripts/render.js";

const words = (t) => String(t).trim().split(/\s+/).filter(Boolean).length;

test("the smallest chunk in the caption pool is what the card is measured against", () => {
  const smallest = Math.min(...CAPTION_STYLE_POOL.map((s) => s.wordsPerChunk));
  assert.equal(END_CARD_MIN_CHUNK_WORDS, smallest);
  assert.equal(smallest, 2, "the pool's smallest chunk changed - re-check the card text");
});

test("the shipped card fits one chunk in every style", () => {
  assert.ok(words(END_CARD_TEXT) <= END_CARD_MAX_WORDS);
  assert.equal(assertEndCardFitsOneChunk(), words(END_CARD_TEXT));
  for (const style of CAPTION_STYLE_POOL) {
    assert.ok(
      words(END_CARD_TEXT) <= style.wordsPerChunk,
      `the card splits under ${style.id} (${style.wordsPerChunk} words a chunk)`
    );
  }
});

test("the five-word card that shipped is refused, which is the point", () => {
  assert.throws(() => assertEndCardFitsOneChunk("Subscribe for the next countdown"), /would split/);
});

test("an empty card is refused", () => {
  assert.throws(() => assertEndCardFitsOneChunk("   "), /no text/);
});
