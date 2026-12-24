// Which slots had a run and which had none (main, 2026-12-25). The teaser's 22:20Z slot on 24 Dec
// produced no run at all, and nothing in the repo could say so. The report has to distinguish three
// states that look alike from outside: served (possibly hours late), still inside its grace window,
// and genuinely dropped. Only the third is a fault.
import { test } from "node:test";
import assert from "node:assert/strict";
import { slotReport, renderReport, SLOTS } from "../scripts/slot-report.js";

const now = new Date("2026-12-25T01:20:00Z"); // 03:20 SAST, after both of 24 Dec's slots
const run = (id, name, created_at, conclusion = "success") => ({ id, name, created_at, conclusion });

test("a slot served four hours late is late, not dropped", () => {
  const rows = slotReport({
    now,
    days: 2,
    runs: [run(51678337681, "HDL Series Countdown (channel 3)", "2026-12-24T22:05:00Z", "failure")],
  });
  const countdown = rows.find((r) => r.slot === "countdown");
  assert.equal(countdown.served, true);
  assert.equal(countdown.runId, 51678337681);
  assert.equal(countdown.lateMinutes, 245);
  // A run that failed is a failed run, not a missing one: the report must not call it dropped.
  assert.equal(countdown.conclusion, "failure");
});

test("the 24 Dec teaser slot is reported as no run once its window closes", () => {
  // At 01:20Z the teaser's 22:20Z slot is still inside its seven-hour window, so its absence is not
  // yet a fault. By 06:00Z it is.
  const open = slotReport({ now, days: 2, runs: [] });
  const teaserOpen = open.find((r) => r.slot === "teaser" && r.day === "2026-12-24");
  assert.equal(teaserOpen.served, false);
  assert.equal(teaserOpen.graceOpen, true);

  const closed = slotReport({ now: new Date("2026-12-25T06:00:00Z"), days: 2, runs: [] });
  const teaser = closed.find((r) => r.slot === "teaser" && r.day === "2026-12-24");
  assert.equal(teaser.served, false);
  assert.equal(teaser.graceOpen, false);
  const { text, missing } = renderReport(closed);
  assert.match(text, /NO RUN/);
  assert.ok(missing.some((r) => r.day === "2026-12-24" && r.slot === "teaser"));
});

test("a slot still inside its grace window is not a fault", () => {
  const early = new Date("2026-12-24T20:00:00Z"); // two hours after the countdown's 18:00Z slot
  const rows = slotReport({ now: early, days: 1, runs: [] });
  const countdown = rows.find((r) => r.slot === "countdown");
  assert.equal(countdown.served, false);
  assert.equal(countdown.graceOpen, true);
  const { missing, recentMissing } = renderReport(rows);
  assert.equal(missing.length, 0, "absence inside the window is not a dropped slot");
  assert.equal(recentMissing.length, 0);
});

test("the Sunday localized slot is expected only on Sundays", () => {
  const sunday = new Date("2026-12-27T12:00:00Z");
  const rows = slotReport({ now: sunday, days: 1, runs: [] });
  assert.ok(rows.some((r) => r.slot === "teaser-localized"));
  const thursday = new Date("2026-12-24T12:00:00Z");
  const rowsThu = slotReport({ now: thursday, days: 1, runs: [] });
  assert.ok(!rowsThu.some((r) => r.slot === "teaser-localized"));
});

test("a slot due in the future is not reported at all", () => {
  const rows = slotReport({ now: new Date("2026-12-24T12:00:00Z"), days: 2, runs: [] });
  assert.ok(!rows.some((r) => r.day === "2026-12-24" && r.slot === "teaser"), "22:20Z is still ahead at noon");
  assert.ok(rows.some((r) => r.day === "2026-12-23" && r.slot === "countdown"), "yesterday's slot is reported");
});

test("grace is per slot: nine hours for the countdown, seven for the teaser", () => {
  const rows = slotReport({
    now,
    days: 2,
    runs: [run(1, "HDL Series Countdown (channel 3)", "2026-12-25T03:00:00Z")], // 18:00Z + 9h exactly
  });
  assert.equal(rows.find((r) => r.slot === "countdown").served, true);
  const rows9h = slotReport({
    now,
    days: 2,
    runs: [run(1, "HDL Series Countdown (channel 3)", "2026-12-25T03:01:00Z")], // 9h01
  });
  assert.equal(rows9h.find((r) => r.slot === "countdown").served, false);
  // The teaser keeps its own, shorter window.
  const teaser = slotReport({
    now,
    days: 2,
    runs: [run(2, "HDL Daily YouTube Teaser", "2026-12-25T05:20:00Z")],
  });
  assert.equal(teaser.find((r) => r.slot === "teaser").served, true);
});

test("every watched slot names a real workflow", () => {
  for (const s of SLOTS) assert.match(s.workflow, /^HDL /);
  assert.equal(SLOTS.length, 3);
});
