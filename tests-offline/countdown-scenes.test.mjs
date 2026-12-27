// The scene shape is derived from the 480s floor; the show count is not (main, 2026-12-14).
// Countdown run 49234591252 is the reason: 22 scenes came back at 2,290 words, the per-role maxima
// cut them to 852, and the master was 318s against a 480s floor. Ten shows is the format and stays
// fixed, so what moves is the number of scenes each show carries.
import test from "node:test";
import assert from "node:assert/strict";
import {
  COUNTDOWN_MAX_TOTAL_WORDS,
  COUNTDOWN_ROLE_WORDS,
  COUNTDOWN_SHOWS,
  COUNTDOWN_SHOW_SCENE_ROLES,
  NARRATION_WORDS_PER_SECOND,
  buildCountdownScriptPrompt,
  countdownFloorReachable,
  countdownFloorWords,
  countdownMinWordsForScenes,
  countdownScenesForShows,
  countdownWordBand,
  requiredScenesPerShow,
  sceneRole,
} from "../scripts/countdown-video.js";

const FORMAT = { id: "genre-spotlight", title: () => "December Countdown", brief: "brief" };
const SHOWS = Array.from({ length: 10 }, (_, i) => ({
  name: `Show ${i + 1}`,
  network: "Netflix",
  premiered: "2026-01-01",
  rating: 8,
  genres: ["Drama"],
  status: "Running",
  summary: "A verified summary.",
}));

test("the show count is the format and does not move", () => {
  assert.equal(COUNTDOWN_SHOWS, 10);
});

test("the floor turns into words at the measured narration rate", () => {
  assert.equal(NARRATION_WORDS_PER_SECOND, 2.64);
  assert.equal(countdownFloorWords(480), 1268);
});

test("scenes per show is the derived number: three at today's floor", () => {
  assert.equal(requiredScenesPerShow(480), 3);
  assert.equal(countdownScenesForShows(10, 3), 32);
});

test("a script written entirely at its minimums clears the floor and fits under the ceiling", () => {
  const band = countdownWordBand(10, requiredScenesPerShow(480));
  assert.equal(band.min, 1235);
  // Measured on the projection, not on 480 x the rate (main, 2026-12-27): at 32 scenes the master
  // spends 87s in scene transitions, so the naive floor asks for 1,268 words where the fitted model
  // needs 1,016. A script written entirely at its minimums is 564s of master, which clears 480.
  assert.ok(countdownFloorReachable(480), `minimums ${band.min} reach the 480s floor on the projection`);
  assert.ok(band.min <= COUNTDOWN_MAX_TOTAL_WORDS, `minimums ${band.min} fit inside the ${COUNTDOWN_MAX_TOTAL_WORDS} ceiling`);
});

test("the derivation moves with the floor instead of needing a second edit", () => {
  const short = requiredScenesPerShow(300);
  const standard = requiredScenesPerShow(480);
  assert.ok(short < standard, `${short} < ${standard}`);
  for (const floor of [240, 300, 360, 480]) {
    const k = requiredScenesPerShow(floor);
    const band = countdownWordBand(COUNTDOWN_SHOWS, k);
    assert.ok(band.min >= floor * NARRATION_WORDS_PER_SECOND * 0.8, `floor ${floor} reached by ${k} scenes per show (${band.min} words)`);
    assert.ok(countdownFloorReachable(floor), `floor ${floor} reported reachable`);
  }
  // Beyond what three roles can carry, the derivation returns its best and reports the floor out of
  // reach rather than pretending: a longer floor needs a fourth role, which is a product decision.
  assert.equal(requiredScenesPerShow(900), COUNTDOWN_SHOW_SCENE_ROLES.length);
  assert.equal(countdownFloorReachable(900), false);
});

test("the third scene per show is a real role with its own range", () => {
  assert.deepEqual(sceneRole(0, 32), { role: "intro", ...COUNTDOWN_ROLE_WORDS.intro });
  assert.deepEqual(sceneRole(1, 32), { role: "reveal", ...COUNTDOWN_ROLE_WORDS.reveal });
  assert.deepEqual(sceneRole(2, 32), { role: "why", ...COUNTDOWN_ROLE_WORDS.why });
  assert.deepEqual(sceneRole(3, 32), { role: "detail", ...COUNTDOWN_ROLE_WORDS.detail });
  assert.deepEqual(sceneRole(4, 32), { role: "reveal", ...COUNTDOWN_ROLE_WORDS.reveal });
  assert.deepEqual(sceneRole(31, 32), { role: "outro", ...COUNTDOWN_ROLE_WORDS.outro });
});

test("the expansion threshold follows the scene count", () => {
  assert.equal(countdownMinWordsForScenes(32), 1235);
  assert.ok(countdownMinWordsForScenes(22) < countdownMinWordsForScenes(32));
});

test("the prompt states the scene count, three scenes per show, both ends of every range and the call band", () => {
  const prompt = buildCountdownScriptPrompt({
    format: FORMAT,
    shows: SHOWS.slice(0, 3),
    genre: null,
    monthName: "December",
    year: 2026,
    rankStart: 10,
    includeIntro: true,
    includeOutro: false,
  });
  assert.ok(prompt.includes("Output exactly 10 scenes"), "scene count is stated");
  assert.ok(/then THREE scenes per show/.test(prompt), "scenes per show is stated");
  // NO PER-SCENE WORD COUNTS (main, 2026-12-27): a per-scene count is a third statement of the same
  // budget and it drifts. The scenes are described by what they must contain; the only number the
  // writer sees is the call's band.
  assert.equal(/never under \d+/.test(prompt), false, "no per-scene word minimums are stated");
  assert.ok(/scene A \(the rank reveal\): "#N\. Show Name\." and then one sentence on why it is worth watching/.test(prompt), "the reveal is described by content");
  assert.ok(/scene B \(why it earns the rank\): what the show is about and what is at stake/.test(prompt), "the why is described by content");
  assert.ok(/scene C \(the detail that makes it concrete\): one specific thing from the verified data/.test(prompt), "the detail is described by content");
  assert.ok(/ONE number, below/.test(prompt), "the band is named as the only number");
  // The band runs from the call's role minima to its role maxima (main, 2026-12-26), not from the
  // minimum to 5% over it: that window was three words wide at one scene per call.
  const callMin = COUNTDOWN_ROLE_WORDS.intro.min + 3 * (25 + 55 + 40);
  const callMax = COUNTDOWN_ROLE_WORDS.intro.max + 3 * (45 + 75 + 80);
  assert.ok(prompt.includes(`between ${callMin} and ${callMax} words`), "the call band runs from its role minima to its role maxima");

});

test("the outro is described by content, with no word count of its own", () => {
  const withOutro = buildCountdownScriptPrompt({
    format: FORMAT,
    shows: SHOWS.slice(0, 1),
    genre: null,
    monthName: "December",
    year: 2026,
    rankStart: 10,
    includeIntro: false,
    includeOutro: true,
  });
  assert.equal(/never under \d+/.test(withOutro), false, "no per-scene word minimums are stated");
  assert.ok(/Final scene \(outro\): which of the 1 to start with tonight/.test(withOutro), "the outro is described by content");
  assert.ok(/which of the 1 to start with tonight/.test(withOutro), "the outro does not hard-code the show count");

});
