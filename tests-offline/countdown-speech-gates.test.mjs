// Four defects made run 50 unshippable and each was found by a person reading or watching. These are
// the checks that say so on the text, so they are not noticed again. The outro-voice check covers the
// fault that then came back in a second wording in run 51.

import test from "node:test";
import assert from "node:assert/strict";

import { speechDefects, outroVoiceProblem } from "../scripts/speech-gates.js";
import { toSpeechText } from "../scripts/voice.js";

test("a rank written as a hash is a defect in the spoken text, and is not one after the speech form", () => {
  assert.match(speechDefects("#10. Off Campus.")[0] ?? "", /"#" in spoken text/);
  assert.deepEqual(speechDefects(toSpeechText("#10. Off Campus.")), []);
});

test("a raw ISO date is a defect in the spoken text, and is not one after the speech form", () => {
  assert.match(speechDefects("premiered on 2026-05-13")[0] ?? "", /raw ISO date/);
  assert.deepEqual(speechDefects(toSpeechText("premiered on 2026-05-13")), []);
});

test("a timecode is a defect in the spoken text, and is not one after the speech form", () => {
  assert.match(speechDefects("Subscribe now. 0:00:00")[0] ?? "", /timecode/);
  assert.deepEqual(speechDefects(toSpeechText("Subscribe now. 0:00:00")), []);
});

test("clean spoken text has no defects", () => {
  assert.deepEqual(speechDefects("Start with Reborn Rookie tonight. Subscribe for the next countdown."), []);
});

// The two lines the pipeline actually wrote, one run apart. Both must be named, not just the first.
test("the outro may not speak as the narrator - both real wordings are caught", () => {
  assert.match(outroVoiceProblem("Start with Reborn Rookie or Leanne tonight, I am subscribing to this channel for more countdowns") ?? "", /speaks as the narrator/);
  assert.match(outroVoiceProblem("We are subscribing now for more countdowns") ?? "", /speaks as the narrator/);
  assert.match(outroVoiceProblem("I will see you next time") ?? "", /speaks as the narrator/);
});

test("an ask addressed to the viewer passes", () => {
  assert.equal(outroVoiceProblem("Start with Reborn Rookie or Leanne tonight. Subscribe for the next countdown."), null);
  assert.equal(outroVoiceProblem("Start with Leanne tonight, and subscribe so the next countdown finds you."), null);
});
