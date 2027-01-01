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
  assert.deepEqual(ensured.restated, ["#2 Unaccustomed Earth"]);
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
  assert.deepEqual(twice.restated, []);
  assert.equal(twice.scenes[0].line, once.scenes[0].line);
});

test("an answer that already states the rank is left exactly as it is", () => {
  const scenes = answer();
  scenes[0] = { ...scenes[0], line: "#2. Unaccustomed Earth. Three generations move between Boston and Calcutta." };
  const ensured = ensureRankReveals(scenes, [SHOW], RANK);
  assert.deepEqual(ensured.restated, []);
  assert.equal(ensured.scenes[0].line, scenes[0].line);
});

test("an intro or outro call has no rank to state and is untouched", () => {
  const scenes = answer();
  const ensured = ensureRankReveals(scenes, [], 1);
  assert.deepEqual(ensured.restated, []);
  assert.deepEqual(ensured.scenes.map((s) => s.line), scenes.map((s) => s.line));
});

test("a show with no title in the record is not given a made-up reveal", () => {
  const ensured = ensureRankReveals(answer(), [{ name: "  " }], RANK);
  assert.deepEqual(ensured.restated, []);
  assert.equal(ensured.scenes[0].line, answer()[0].line);
});

test("a scene that names the show in its own words is repaired, not stated twice", () => {
  // Run 52900108275's #10: the writer named the show itself, this check did not recognise the form,
  // and the prepend produced "Number 10, Off Campus. Diving into number 10, Off Campus, you notice".
  const scenes = answer();
  scenes[0] = { ...scenes[0], line: "Diving into number 10, Unaccustomed Earth, you notice the distance between the life chosen and the life left behind." };
  const ensured = ensureRankReveals(scenes, [SHOW], RANK);
  assert.deepEqual(ensured.restated, ["#2 Unaccustomed Earth"]);
  assert.ok(ensured.scenes[0].line.startsWith("#2. Unaccustomed Earth. You notice"), ensured.scenes[0].line);
  assert.equal(missingRankReveals(ensured.scenes, [SHOW], RANK).length, 0);
  assert.equal((ensured.scenes[0].line.match(/Unaccustomed Earth/gi) || []).length, 1, "the show is named once, not twice");
});

test("a scene that already opens with the title only needs the rank in front of it", () => {
  const scenes = answer();
  scenes[0] = { ...scenes[0], line: "Unaccustomed Earth is a collection that moves between three families and two continents." };
  const ensured = ensureRankReveals(scenes, [SHOW], RANK);
  assert.equal(ensured.scenes[0].line, "#2. Unaccustomed Earth is a collection that moves between three families and two continents.");
  assert.equal(missingRankReveals(ensured.scenes, [SHOW], RANK).length, 0);
  assert.equal((ensured.scenes[0].line.match(/Unaccustomed Earth/gi) || []).length, 1);
});

test("the mangled #5 shape loses the clause that did not parse", () => {
  // "With the network and premiere date at Number five, Lynley, you find yourself drawn into ..."
  const scenes = answer();
  scenes[0] = { ...scenes[0], line: "With the network and premiere date at Number five, Unaccustomed Earth, you find yourself drawn into a world of quiet consequence." };
  const ensured = ensureRankReveals(scenes, [SHOW], RANK);
  assert.equal(ensured.scenes[0].line, "#2. Unaccustomed Earth. You find yourself drawn into a world of quiet consequence.");
  assert.doesNotMatch(ensured.scenes[0].line, /With the network/);
});

test("the rank is the entry's own position, never anything the guard derives", () => {
  // Main, 2026-12-31: a guard that writes the wrong number in front of an entry is worse than the
  // fault it repairs. The rank comes from rankStart - the entry's index in the show list - and from
  // nothing else. Ten shows, so the first is #10 and the last is #1.
  const ten = Array.from({ length: 10 }, (_, i) => ({ name: `Show ${10 - i}` }));
  const scenes = ten.map((show) => ({ line: `Something about ${show.name} in the writer's own words.` }));
  const ensured = ensureRankReveals(scenes, ten, 10);
  assert.equal(ensured.restated.length, 10);
  ten.forEach((show, k) => {
    const rank = 10 - k;
    assert.ok(
      ensured.scenes[k].line.startsWith(`#${rank}. ${show.name}.`),
      `entry at position ${k} should open with #${rank}. ${show.name}. - got "${ensured.scenes[k].line.slice(0, 40)}"`
    );
    assert.equal(missingRankReveals([ensured.scenes[k]], [show], rank).length, 0);
    // and the wrong number is not in it: #10 must not appear in front of the #9 entry
    assert.equal((ensured.scenes[k].line.match(/^#(\d+)\./) || [])[1], String(rank));
  });
});
