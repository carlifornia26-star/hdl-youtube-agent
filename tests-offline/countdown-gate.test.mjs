// The three cases main named (2026-12-23). The third is the one that will actually happen: a
// countdown that never starts must not hold the teaser for the day.
import { test } from "node:test";
import assert from "node:assert/strict";
import { countdownGate, orderingDay, COUNTDOWN_GRACE_MINUTES } from "../scripts/countdown-gate.js";

const TEASER_AT = new Date("2026-12-23T22:20:00Z"); // the teaser slot

test("a countdown that succeeded lets the teaser run", () => {
  const g = countdownGate({ now: TEASER_AT, runs: [{ created_at: "2026-12-23T20:50:00Z", status: "completed", conclusion: "success" }] });
  assert.equal(g.decision, "run");
  assert.equal(g.state, "finished");
});

test("a countdown that FAILED still counts as finished", () => {
  // Run 51189431978 died on quota. Keying on success would have held the teaser forever.
  const g = countdownGate({ now: TEASER_AT, runs: [{ created_at: "2026-12-23T22:43:00Z", status: "completed", conclusion: "failure" }] });
  assert.equal(g.decision, "run");
  assert.equal(g.state, "finished");
});

test("a countdown that is still running holds the teaser", () => {
  const g = countdownGate({ now: TEASER_AT, runs: [{ created_at: "2026-12-23T22:10:00Z", status: "in_progress" }] });
  assert.equal(g.decision, "hold");
  assert.equal(g.state, "running");
});

test("a countdown that never started stops holding the teaser once its window has passed", () => {
  const early = countdownGate({ now: new Date("2026-12-23T19:00:00Z"), runs: [] });
  assert.equal(early.decision, "hold");
  assert.equal(early.state, "not-started");
  const late = countdownGate({ now: TEASER_AT, runs: [] });
  assert.equal(late.decision, "run");
  assert.equal(late.state, "never-started");
  // and the grace window is measured from the countdown slot, not from midnight
  assert.ok((TEASER_AT - new Date("2026-12-23T18:00:00Z")) / 60000 >= COUNTDOWN_GRACE_MINUTES);
});

test("yesterday's countdown does not count as today's", () => {
  const g = countdownGate({ now: new Date("2026-12-23T19:30:00Z"), runs: [{ created_at: "2026-12-22T22:43:00Z", status: "completed" }] });
  assert.equal(g.decision, "hold");
});

test("a teaser that fires after midnight UTC still asks for its own slot day's countdown", () => {
  // Run 51493466393: the 22:20Z slot on 23 Dec was created at 02:39:58Z on 24 Dec. Keying on
  // "today" asked for a 24 Dec countdown that was 15 hours away and held the teaser.
  const now = new Date("2026-12-24T02:39:58Z");
  const runs = [{ created_at: "2026-12-23T22:32:31Z", status: "completed", conclusion: "success" }];
  const g = countdownGate({ now, runs });
  assert.equal(g.decision, "run");
  assert.equal(g.state, "finished");
  assert.match(g.reason, /2026-12-23/);
});

test("the ordering day rolls over at noon UTC, not at midnight", () => {
  assert.equal(orderingDay(new Date("2026-12-24T02:39:58Z")), "2026-12-23");
  assert.equal(orderingDay(new Date("2026-12-23T22:20:00Z")), "2026-12-23");
  assert.equal(orderingDay(new Date("2026-12-24T13:00:00Z")), "2026-12-24");
});
