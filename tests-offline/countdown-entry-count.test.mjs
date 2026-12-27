// The shape the pipeline actually produces is ten shows, 32 scenes, a 1,068-word planning target and
// a 499.7s projection - and these tests assert THAT, on the real path, rather than a derivation that
// models it differently (main, 2026-12-27: a test that models production differently passes and
// teaches the next reader the wrong shape).
//
// deriveEntryCount still exists for the case it was written for: a voice with no measured encode has
// to be refused rather than sized from a guess. It is tested for that, with its parameters stated,
// not as the source of the format's entry count - production fixes that at COUNTDOWN_SHOWS and
// derives the words from the fitted model at the format's own scene count.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  COUNTDOWN_SHOWS,
  COUNTDOWN_ROLE_WORDS,
  COUNTDOWN_CEILING_SECONDS,
  countdownScenesForShows,
  countdownWordBand,
  deriveEntryCount,
  requiredScenesPerShow,
  scenesPerShowMinimum,
} from "../scripts/countdown-video.js";
import { MASTER_BUDGET_SECONDS, MASTER_TARGET_SECONDS, fittedVoiceFor, masterSecondsForWords, wordsForMasterSeconds } from "../scripts/runtime-budget.js";

const fit = fittedVoiceFor("af_heart");

test("ten shows at three scenes each is 32 scenes and a 1,068-word planning target", () => {
  assert.equal(COUNTDOWN_SHOWS, 10);
  assert.equal(requiredScenesPerShow(), 3);
  const scenes = countdownScenesForShows(COUNTDOWN_SHOWS);
  assert.equal(scenes, 32);
  // The planning target is the 500s budget; 480 is the floor the gate refuses below.
  const words = wordsForMasterSeconds(MASTER_BUDGET_SECONDS, scenes, fit);
  assert.equal(words, 1068);
  // The projection of that budget is inside the 480-620 gate, which is the only length test.
  const projected = masterSecondsForWords(words, scenes, fit);
  assert.ok(projected > 480 && projected < COUNTDOWN_CEILING_SECONDS, `projected ${projected.toFixed(1)}s`);
  assert.equal(projected.toFixed(1), "499.7");
});

test("a script written at its role minimums still projects inside the 620s ceiling", () => {
  const scenes = countdownScenesForShows(COUNTDOWN_SHOWS);
  const band = countdownWordBand(COUNTDOWN_SHOWS);
  const minimums = COUNTDOWN_ROLE_WORDS.intro.min + COUNTDOWN_SHOWS * scenesPerShowMinimum() + COUNTDOWN_ROLE_WORDS.outro.min;
  assert.equal(band.min, minimums);
  assert.equal(minimums, 1235);
  const projected = masterSecondsForWords(minimums, scenes, fit);
  assert.ok(projected > 480, `minimums project ${projected.toFixed(1)}s, above the 480s floor`);
  assert.ok(projected <= COUNTDOWN_CEILING_SECONDS, `minimums project ${projected.toFixed(1)}s, inside the 620s ceiling`);
});

test("the derivation refuses a voice that cannot carry the format", () => {
  // Its job now: say no to a voice with no fitted encode rather than size a script from a guess.
  const impossible = deriveEntryCount({ wordsPerSecond: 0.2, budgetSeconds: MASTER_BUDGET_SECONDS });
  assert.equal(impossible.entries, 0);
  assert.equal(impossible.fitted, false);
  // With af_heart's fitted numbers passed in it still answers - it is a feasibility check, not the
  // format's source of truth.
  const fitted = deriveEntryCount({ wordsPerSecond: fit.wps, overheadSeconds: fit.countdownHoldSeconds, budgetSeconds: MASTER_BUDGET_SECONDS });
  assert.equal(fitted.entries, 10, "af_heart carries the ten-show format: its minima project 564s inside the 620s ceiling");
  assert.ok(fitted.projectedSeconds <= COUNTDOWN_CEILING_SECONDS);
  const slow = deriveEntryCount({ wordsPerSecond: 1.67, overheadSeconds: fit.countdownHoldSeconds });
  assert.ok(slow.entries > 0 && slow.entries < 10, `a slow voice carries fewer entries, got ${slow.entries}`);
});
