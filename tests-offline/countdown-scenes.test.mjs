// The scene count is derived from the 480s floor rather than hard-coded (main, 2026-12-14).
// Countdown run 49234591252 is the reason: 22 scenes came back at 2,290 words, the per-role maxima
// cut them to 852, and the master was 318s against a 480s floor. These tests pin the derivation and
// the prompt that now states both ends of the budget.
import test from "node:test";
import assert from "node:assert/strict";
import {
  COUNTDOWN_MAX_TOTAL_WORDS,
  COUNTDOWN_ROLE_WORDS,
  NARRATION_WORDS_PER_SECOND,
  buildCountdownScriptPrompt,
  countdownFloorWords,
  countdownMinWordsForScenes,
  countdownScenesForShows,
  countdownWordBand,
  requiredCountdownShows,
  sceneRole,
} from "../scripts/countdown-video.js";

const FORMAT = { id: "genre-spotlight", title: () => "December Countdown", brief: "brief" };
const SHOWS = Array.from({ length: 15 }, (_, i) => ({
  name: `Show ${i + 1}`,
  network: "Netflix",
  premiered: "2026-01-01",
  rating: 8,
  genres: ["Drama"],
  status: "Running",
  summary: "A verified summary.",
}));

test("the floor turns into words at the measured narration rate", () => {
  assert.equal(NARRATION_WORDS_PER_SECOND, 2.64);
  assert.equal(countdownFloorWords(480), 1268);
});

test("a script written entirely at its role minimums still clears the floor", () => {
  const shows = requiredCountdownShows(480);
  const band = countdownWordBand(shows);
  assert.ok(
    band.min >= countdownFloorWords(480),
    `minimums sum to ${band.min}, floor words ${countdownFloorWords(480)}`
  );
  // and it must not ask for so many scenes that the minimums alone blow past the ceiling
  assert.ok(band.min <= COUNTDOWN_MAX_TOTAL_WORDS, `minimums ${band.min} stay inside the ${COUNTDOWN_MAX_TOTAL_WORDS} ceiling`);
});

test("the derived scene count reaches the floor without exceeding it", () => {
  const shows = requiredCountdownShows(480);
  assert.equal(shows, 15);
  assert.equal(countdownScenesForShows(shows), 32);
  const band = countdownWordBand(shows);
  assert.equal(band.min, 1270);
  assert.equal(band.max, 1910);
});

test("the derivation moves with the floor instead of needing a second edit", () => {
  const short = requiredCountdownShows(300);
  const standard = requiredCountdownShows(480);
  const long = requiredCountdownShows(600);
  assert.ok(short < standard && standard < long, `${short} < ${standard} < ${long}`);
  for (const floor of [300, 480, 600]) {
    const shows = requiredCountdownShows(floor);
    assert.ok(countdownWordBand(shows).min >= countdownFloorWords(floor), `floor ${floor} reached by ${shows} shows`);
  }
});

test("scene roles still match the shared table", () => {
  assert.deepEqual(sceneRole(0, 32), { role: "intro", ...COUNTDOWN_ROLE_WORDS.intro });
  assert.deepEqual(sceneRole(1, 32), { role: "reveal", ...COUNTDOWN_ROLE_WORDS.reveal });
  assert.deepEqual(sceneRole(2, 32), { role: "why", ...COUNTDOWN_ROLE_WORDS.why });
  assert.deepEqual(sceneRole(31, 32), { role: "outro", ...COUNTDOWN_ROLE_WORDS.outro });
});

test("the expansion threshold follows the scene count", () => {
  assert.equal(countdownMinWordsForScenes(32), 1270);
  assert.ok(countdownMinWordsForScenes(22) < countdownMinWordsForScenes(32));
});

test("the prompt states the scene count, both ends of every range and the total band", () => {
  const prompt = buildCountdownScriptPrompt({
    format: FORMAT,
    shows: SHOWS.slice(0, 3),
    genre: null,
    monthName: "December",
    year: 2026,
  });
  assert.ok(prompt.includes("Output exactly 8 scenes"), "scene count is stated");
  assert.ok(/never under 40, never over 60/.test(prompt), "intro maximum is stated");
  assert.ok(/never under 25, never over 45/.test(prompt), "reveal maximum is stated");
  assert.ok(/never under 55, never over 75/.test(prompt), "why maximum is stated");
  assert.ok(/never under 30, never over 50/.test(prompt), "outro maximum is stated");
  assert.ok(/hard MAXIMUM/.test(prompt), "the budget rule names the maximum as a hard limit");
  assert.ok(prompt.includes("between 310 and 470 words"), "the call's total band is stated");
  assert.ok(/Which of the 3 to start with tonight/.test(prompt), "the show count is not hard-coded to ten");
});
