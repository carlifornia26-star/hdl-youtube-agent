// CALL 9, REPRODUCED (main, 2026-12-31). Run 52861850359 got through all twelve script calls and then
// died on the final rank gate with 9 of 10 reveals: #2 "Unaccustomed Earth" was gone. The answer that
// carried it was IN BAND - 80 words over three scenes against a 92-112 band, above the 55-word floor -
// so it was accepted with no clamp and no retry. The only reveal check on the call path sat inside the
// overshoot repair, which that answer never reached. The fixture below is that answer's shape, word
// count and all; ensureRankReveals is the check that now runs on every accepted answer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ensureRankReveals, missingRankReveals, callUndershoot } from "../scripts/countdown-video.js";
import { wordCount } from "../scripts/cf-ai.js";

const SHOW = { name: "Unaccustomed Earth" };
const RANK = 2;
const BAND = { min: 92, max: 112 }; // the show band from the run's own log line

// The three scenes call 9 returned, 80 words, no reveal anywhere.
const answer = () => ([
  { line: "Three generations of one family move between Boston and Calcutta, and every story turns on the distance between the life that was chosen and the life that was left behind.", visual: "a family at a long table" },
  { line: "The collection never explains its people to you; it lets a dinner, a phone call or a half-finished sentence carry the weight of it instead.", visual: "a phone left face down" },
  { line: "If you like stories that trust you to notice what nobody says out loud, this one belongs right at the top of your list tonight.", visual: "a bookshop window at dusk" },
]);

const words = (scenes) => scenes.reduce((a, s) => a + wordCount(s.line), 0);

test("the fixture is the shape that failed: 80 words, three scenes, accepted without a clamp", () => {
  const scenes = answer();
  assert.equal(scenes.length, 3);
  assert.equal(words(scenes), 80, "80 words, the number in the run log");
  // Under the band but above the floor: the run logged "short entry kept", not a retry and not a clamp.
  assert.equal(callUndershoot({ words: 80, band: BAND }).under, false);
  assert.equal(callUndershoot({ words: 80, band: BAND }).floor, 55);
  // And the gate saw it missing, which is how the run died.
  assert.equal(missingRankReveals(scenes, [SHOW], RANK).length, 1);
});

test("the new check fires on that answer and the gate then agrees", () => {
  const ensured = ensureRankReveals(answer(), [SHOW], RANK);
  assert.deepEqual(ensured.prepended, ["#2 Unaccustomed Earth"]);
  assert.equal(missingRankReveals(ensured.scenes, [SHOW], RANK).length, 0);
  assert.ok(ensured.scenes[0].line.startsWith("#2. Unaccustomed Earth."), ensured.scenes[0].line);
});

test("the prepend states the rank and keeps every word the scene already had", () => {
  const scenes = answer();
  const ensured = ensureRankReveals(scenes, [SHOW], RANK);
  for (let i = 0; i < scenes.length; i++) {
    assert.ok(ensured.scenes[i].line.endsWith(scenes[i].line), "the original line survives intact");
    assert.equal(ensured.scenes[i].visual, scenes[i].visual, "the visual is untouched");
  }
  // 3 words for the reveal: the entry stays inside its band ceiling, so the fix cannot push a call out.
  assert.equal(words(ensured.scenes), 83);
  assert.ok(words(ensured.scenes) <= BAND.max);
});

test("running it twice does not state the rank twice", () => {
  const once = ensureRankReveals(answer(), [SHOW], RANK);
  const twice = ensureRankReveals(once.scenes, [SHOW], RANK);
  assert.deepEqual(twice.prepended, []);
  assert.equal(twice.scenes[0].line, once.scenes[0].line);
});

test("an answer that already states the rank is left exactly as it is", () => {
  const scenes = answer();
  scenes[0] = { ...scenes[0], line: "#2. Unaccustomed Earth. Three generations move between Boston and Calcutta." };
  const ensured = ensureRankReveals(scenes, [SHOW], RANK);
  assert.deepEqual(ensured.prepended, []);
  assert.equal(ensured.scenes[0].line, scenes[0].line);
});

test("an intro or outro call has no rank to state and is untouched", () => {
  const scenes = answer();
  const ensured = ensureRankReveals(scenes, [], 1);
  assert.deepEqual(ensured.prepended, []);
  assert.deepEqual(ensured.scenes.map((s) => s.line), scenes.map((s) => s.line));
});

test("a show with no title in the record is not given a made-up reveal", () => {
  const ensured = ensureRankReveals(answer(), [{ name: "  " }], RANK);
  assert.deepEqual(ensured.prepended, []);
  assert.equal(ensured.scenes[0].line, answer()[0].line);
});
