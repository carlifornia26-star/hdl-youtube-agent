// The scene shape is derived from the 480s floor; the show count is not (main, 2026-12-14).
// Countdown run 49234591252 is the reason: 22 scenes came back at 2,290 words, the per-role maxima
// cut them to 852, and the master was 318s against a 480s floor. Ten shows is the format and stays
// fixed, so what moves is the number of scenes each show carries.
import test from "node:test";
import assert from "node:assert/strict";
import {
  COUNTDOWN_MAX_TOTAL_WORDS,
  COUNTDOWN_SHOWS,
  COUNTDOWN_SHOW_SCENE_ROLES,
  NARRATION_WORDS_PER_SECOND,
  buildCountdownScriptPrompt,
  countdownBudgetModel,
  countdownFloorWords,
  countdownScenesForShows,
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

test("three scenes a show is the shape, not a derivation", () => {
  assert.equal(requiredScenesPerShow(), 3);
  assert.equal(countdownScenesForShows(10, 3), 32);
});

test("the model's budget clears the 480s floor and sits inside the 620s ceiling", () => {
  const model = countdownBudgetModel();
  assert.equal(model.words, 1068);
  assert.equal(model.projectedSeconds.toFixed(1), "499.7");
  assert.ok(model.projectedSeconds > 480 && model.projectedSeconds < 620);
  assert.ok(model.words <= COUNTDOWN_MAX_TOTAL_WORDS, `${model.words} fits inside the ${COUNTDOWN_MAX_TOTAL_WORDS} ceiling`);
  // A scene count cannot be derived from a budget that is derived from the scene count; the shape is
  // fixed and the guard asks whether the voice can carry it.
  assert.deepEqual(countdownScenesForShows(10, requiredScenesPerShow()), model.scenes);
});

test("the third scene per show is a real role, and roles carry no numbers", () => {
  assert.deepEqual(sceneRole(0, 32), { role: "intro" });
  assert.deepEqual(sceneRole(1, 32), { role: "reveal" });
  assert.deepEqual(sceneRole(2, 32), { role: "why" });
  assert.deepEqual(sceneRole(3, 32), { role: "detail" });
  assert.deepEqual(sceneRole(4, 32), { role: "reveal" });
  assert.deepEqual(sceneRole(31, 32), { role: "outro" });
});

test("the expansion threshold follows the scene count", () => {
  const at = (n) => countdownBudgetModel({ shows: (n - 2) / 3 }).gate.minWords;
  // Fewer scenes means less scene overhead, so 480s of master needs MORE words, not fewer.
  assert.ok(at(22) > at(32), `${at(22)} > ${at(32)}`);
  assert.equal(at(32), 1016);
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
  const model = countdownBudgetModel({ shows: 3 });
  assert.ok(prompt.includes(`between ${model.calls[1].band.min} and ${model.calls[1].band.max} words`), "the prompt states the model's band for this call");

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
