// The Worker's decision, without a network (main, 2026-12-25). These are the rules that decide
// whether an outside process starts a run, so they are the ones worth pinning: wait long enough that
// a merely slow run is not duplicated, act when a slot is genuinely empty, and never treat a failed
// run as a missing one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { decide, dueAt, SLOTS } from "../workers/slot-trigger/src/index.js";

const at = (iso) => Date.parse(iso);

test("nothing fires while a slot's grace window is still open", () => {
  const now = at("2026-12-25T02:00:00Z"); // countdown 18:00Z + 9h = 03:00Z, still open
  const actions = decide({ now, runs: [], dispatched: {} });
  assert.equal(actions.some((a) => a.slotKey === "2026-12-24:countdown"), false);
});

test("a slot that closes unserved fires exactly once, and not again after it is recorded", () => {
  const now = at("2026-12-25T04:00:00Z"); // countdown window closed at 03:00Z
  const first = decide({ now, runs: [], dispatched: {} });
  const countdown = first.find((a) => a.slotKey === "2026-12-24:countdown");
  assert.ok(countdown, "the countdown slot should be actionable");
  assert.equal(countdown.alreadyDispatched, false);

  const second = decide({ now, runs: [], dispatched: { "2026-12-24:countdown": '{"at":"2026-12-25T04:00:00Z"}' } });
  const again = second.find((a) => a.slotKey === "2026-12-24:countdown");
  assert.equal(again.alreadyDispatched, true, "a recorded slot is never dispatched twice");
});

test("a run that exists and failed is a failed run, not a dropped slot", () => {
  const now = at("2026-12-25T04:00:00Z");
  const runs = [{ workflow: "series-countdown.yml", created_at: "2026-12-24T21:05:00Z", conclusion: "failure" }];
  const actions = decide({ now, runs, dispatched: {} });
  assert.equal(actions.some((a) => a.slotKey === "2026-12-24:countdown"), false);
});

test("the countdown's nine-hour window absorbs the worst lateness observed", () => {
  const now = at("2026-12-25T04:00:00Z");
  const late = (h) => [{ workflow: "series-countdown.yml", created_at: new Date(at("2026-12-24T18:00:00Z") + h * 3600_000).toISOString() }];
  for (const h of [3, 4.5, 4.7, 6, 8.9]) {
    const actions = decide({ now, runs: late(h), dispatched: {} });
    assert.equal(actions.some((a) => a.slotKey === "2026-12-24:countdown"), false, `${h}h late is served`);
  }
  const outside = decide({ now, runs: late(9.5), dispatched: {} });
  assert.ok(outside.some((a) => a.slotKey === "2026-12-24:countdown"), "past the window, an unserved slot fires");
});

test("the teaser's seven-hour window is its own, not the countdown's", () => {
  const now = at("2026-12-25T06:00:00Z"); // teaser 22:20Z + 7h = 05:20Z, closed
  const served = decide({ now, runs: [{ workflow: "daily-video.yml", created_at: "2026-12-25T04:00:00Z" }], dispatched: {} });
  assert.equal(served.some((a) => a.slotKey === "2026-12-24:teaser"), false);
  const dropped = decide({ now, runs: [], dispatched: {} });
  assert.ok(dropped.some((a) => a.slotKey === "2026-12-24:teaser"));
});

test("the localized slot is expected only on Sundays", () => {
  const sunday = at("2026-12-27T12:00:00Z");
  const rowsSun = decide({ now: sunday, runs: [], dispatched: {}, days: 1 });
  assert.ok(rowsSun.some((a) => a.slotKey.endsWith(":teaser-localized")));
  const thursday = at("2026-12-24T12:00:00Z");
  const rowsThu = decide({ now: thursday, runs: [], dispatched: {}, days: 1 });
  assert.equal(rowsThu.some((a) => a.slotKey.endsWith(":teaser-localized")), false);
});

test("the due time is computed in UTC from the slot definition", () => {
  const slot = SLOTS.find((s) => s.key === "countdown");
  assert.equal(dueAt("2026-12-24", slot).toISOString(), "2026-12-24T18:00:00.000Z");
});
