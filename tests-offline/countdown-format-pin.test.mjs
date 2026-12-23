import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { applyFormatPin } from "../scripts/countdown-video.js";

// main, 2026-12-21: two countdown titles pinned to the list format of 5fdOkFm3hf8 so the
// view difference can be measured instead of guessed. The pin must be consumed by a published
// run, clear itself at zero, and never resurrect a format that no longer exists.
const src = readFileSync(new URL("../scripts/countdown-video.js", import.meta.url), "utf8");
const state = JSON.parse(readFileSync(new URL("../countdown-state.json", import.meta.url), "utf8"));

test("the state carries the pin on the list format, and it only ever counts down", () => {
  // The pin is live state: it decrements on every published run and deletes itself at zero, so the
  // test asserts the shape rather than a number that changes nightly. Run 50930706040 consumed the
  // first of the two on 2026-12-22.
  // Run 51454108112 consumed the second pinned run on 2026-12-23, so the pin is spent and gone.
  // An absent pin is the expected state now; a live one must still be shaped right.
  if (state.formatPin === undefined || state.formatPin === null) {
    assert.ok(state.formatPin === null || state.formatPin === undefined, "a spent pin must be absent or null");
  } else {
    assert.equal(state.formatPin.formatId, "top10-year");
    assert.ok(Number.isInteger(state.formatPin.remaining), "remaining must be an integer");
    assert.ok(state.formatPin.remaining > 0 && state.formatPin.remaining <= 2, "a live pin must still have runs left");
  }
});

test("a live pin replaces the rotation's pick and reports what is left", () => {
  const out = applyFormatPin({ formatPin: { formatId: "top10-year", remaining: 2, total: 2 } }, { id: "genre-spotlight" });
  assert.equal(out.format.id, "top10-year");
  assert.equal(out.pinned, true);
  assert.equal(out.remaining, 2);
});

test("no pin, a spent pin, or an unknown format id leaves the rotation's pick alone", () => {
  for (const s of [{}, { formatPin: null }, { formatPin: { formatId: "top10-year", remaining: 0 } }, { formatPin: { formatId: "gone", remaining: 2 } }]) {
    const out = applyFormatPin(s, { id: "fresh-picks" });
    assert.equal(out.format.id, "fresh-picks");
    assert.equal(out.pinned, false);
  }
});

test("only a published run consumes the pin, and it deletes itself at zero", () => {
  const consume = src.split("// The format pin is consumed by a published run only")[1].split("await fs.writeFile(STATE_PATH")[0];
  assert.match(consume, /if \(pinned\.pinned && state\.formatPin\)/);
  assert.match(consume, /Math\.max\(0, state\.formatPin\.remaining - 1\)/);
  assert.match(consume, /delete state\.formatPin/);
  // It sits after the video was recorded in state, i.e. after the upload.
  assert.ok(src.indexOf("state.videos.unshift(") < src.indexOf("// The format pin is consumed by a published run only"));
});
