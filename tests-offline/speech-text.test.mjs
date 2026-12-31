// What the voice reads, from the 2026-12-31 transcript of the held countdown:
// "hash ten", "hash nine" ... ten times, "premiered the show on 2026 to 05 to13" four times, and a
// stray "0:00:00" spoken in the outro. The display form was handed to the speech layer unchanged.

import test from "node:test";
import assert from "node:assert/strict";

import { toSpeechText, speechRanks, speechDates, stripTimecodes, numberWord } from "../scripts/voice.js";

test("a rank is spoken as words, never as a hash", () => {
  assert.equal(speechRanks("#10. Reborn Rookie."), "number ten. Reborn Rookie.");
  assert.equal(speechRanks("#1. Leanne."), "number one. Leanne.");
  assert.ok(!/#/.test(toSpeechText("#7. Lucky. It is worth watching.")));
});

test("a hash inside a word or an id is left alone", () => {
  assert.equal(speechRanks("HDL#1 and issue #12a"), "HDL#1 and issue #12a");
});

test("an ISO date is spoken as a date", () => {
  assert.equal(speechDates("premiered on 2026-05-13"), "premiered on May 13, 2026");
  assert.equal(speechDates("2025-03-23 and 2025-04-07"), "March 23, 2025 and April 7, 2025");
});

test("a date that is not a real calendar date is left alone rather than made plausible", () => {
  assert.equal(speechDates("2026-13-45"), "2026-13-45");
});

test("a stray timecode is removed, not read aloud", () => {
  assert.equal(stripTimecodes("We are subscribing now. 0:00:00"), "We are subscribing now.");
  assert.equal(stripTimecodes("Starts 08:15 sharp"), "Starts sharp");
  assert.equal(stripTimecodes("Ends at 8:30 pm"), "Ends at 8:30 pm", "a clock time with am/pm is speech, not a timecode");
});

test("brands are not taken apart", () => {
  assert.equal(toSpeechText("data from TV maze"), "data from TVMaze");
  assert.equal(toSpeechText("on BBC i Player"), "on BBC iPlayer");
});

test("the whole path: a countdown entry line comes out speakable", () => {
  const display = '#10. Reborn Rookie. Premiered on 2026-05-13, it is the one to start with. 0:00:00';
  const spoken = toSpeechText(display);
  assert.equal(spoken, "number ten. Reborn Rookie. Premiered on May 13, 2026, it is the one to start with.");
});

test("numbers above twenty fall back to digits rather than inventing a word", () => {
  assert.equal(numberWord(7), "seven");
  assert.equal(numberWord(20), "twenty");
  assert.equal(numberWord(42), "42");
});
