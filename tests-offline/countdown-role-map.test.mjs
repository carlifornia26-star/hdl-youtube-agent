// Roles must come from the scenes present, not from the count that was requested (main, 2026-12-24).
// oVPdhHwxwQ4 went out as a Top 10 with eight entries because the script returned 26 scenes against
// 32 requested: every role after the shortfall was mapped against the wrong total, the guard
// protected lines that were never reveals, and the ceiling dropped the scene that carried "#6. The
// Witness." - a real rank reveal. The video announced ranks 5, 4 and 1 and nothing else.
import { test } from "node:test";
import assert from "node:assert/strict";
import { assignSceneRoles, hasRankMarker, sceneRole } from "../scripts/countdown-video.js";

// The shape that broke: an intro, entries that do not all carry three scenes, and one entry whose
// reveal sits inside what the positional mapping calls a detail.
const SHORT_SCRIPT = [
  { line: "the year's best series are put to the test with critical and audience hits taking centre stage" },
  { line: "you are drawn into a world of intrigue with furious where strong female leads carry the story" },
  { line: "the show premiered on hulu with a tvmaze rating of 7 3 and its status is currently running" },
  { line: "as you explore treasure island you discover a rich historical setting" },
  { line: "treasure island charts the transformation of teenager jim hawkins" },
  { line: "you become invested in the unlikely partnership of cia where crime solving plots" },
  { line: "cia centres on two unlikely partners a cia case officer and an fbi agent" },
  { line: "you are on the edge of your seat with war as intense drama keeps you watching" },
  { line: "war earns its spot with its gripping storyline exploring the cutthroat world" },
  { line: "war premiered on hbo with a tvmaze rating of 6 3" },
  { line: "the witness earns its spot with its thought provoking storyline" },
  { line: "it is worth watching for its gripping storyline and thought provoking themes" },
  { line: "#6. The Witness. this show earns its spot with its thought provoking storyline" },
  { line: "5 a tale of two cities this show is a great choice for a historical drama" },
  { line: "coming in at number 4 love in sync this show is a must watch" },
  { line: "this show is worth watching because it explores complex emotions" },
  { line: "1 paramount this show is a must watch for its dramatic romance and revenge plot" },
  { line: "the show premiered on tencent qq has a status of ended and is a drama romance" },
];

test("a rank marker is recognised in the forms the model actually writes", () => {
  for (const line of ["#6. The Witness. this show earns", "5 a tale of two cities this show", "coming in at number 4 love in sync", "number 3 line of fire"]) {
    assert.equal(hasRankMarker(line), true, line);
  }
  for (const line of ["the show premiered on hulu with a tvmaze rating of 7 3", "it is worth watching for its gripping storyline"]) {
    assert.equal(hasRankMarker(line), false, line);
  }
});

test("roles are read from the scenes present, so a reveal inside a detail position is still a reveal", () => {
  const { roles, derived, entries } = assignSceneRoles(SHORT_SCRIPT);
  assert.equal(derived, true);
  assert.equal(entries, 4); // #6, #5, #4, #1 in this excerpt
  assert.equal(roles[0].role, "intro");
  assert.equal(roles[12].role, "reveal", "the scene carrying #6 is a reveal, not a detail");
  assert.equal(roles[13].role, "reveal");
  assert.equal(roles[14].role, "reveal");
  assert.equal(roles[15].role, "why");
  assert.equal(roles[16].role, "reveal");
});

test("the positional mapping is what called that scene a detail", () => {
  // This is the bug, pinned: by position against the wrong total the reveal is not a reveal.
  assert.notEqual(sceneRole(12, SHORT_SCRIPT.length).role, "reveal");
});

test("a script with no rank markers falls back to the positional mapping and says so", () => {
  const plain = SHORT_SCRIPT.map((s) => ({ line: s.line.replace(/^#?\s*\d+[.):]?\s*/, "").replace(/^(?:at\s+|coming\s+in\s+at\s+)?number\s+\d+\s*/i, "") }));
  const out = assignSceneRoles(plain);
  assert.equal(out.derived, false);
  assert.equal(out.roles.length, plain.length);
  assert.equal(out.roles[0].role, "intro");
});
