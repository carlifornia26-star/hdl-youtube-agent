// A monitor that is red every night for a reason we already know is not a monitor (main, 2026-12-25).
// These pin the two behaviours that make the sweep able to tell an expected absence from a failure,
// and the lateness line that explains a moved window.
import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyMiss, latenessMinutes } from "../scripts/sweep-classify.js";

const known = [
  { videoId: "oVPdhHwxwQ4", channel: "3", reason: "24 Dec countdown refused at the floor; re-cut pending", until: "2026-12-31" },
];

test("a recorded known miss is not counted as a failure", () => {
  const r = classifyMiss({ channel: "3", videoId: "oVPdhHwxwQ4" }, known, Date.parse("2026-12-25T12:00:00Z"));
  assert.equal(r.known, true);
  assert.match(r.reason, /re-cut pending/);
});

test("a different video on the same channel is still a failure", () => {
  const r = classifyMiss({ channel: "3", videoId: "abcdefghijk" }, known, Date.parse("2026-12-25T12:00:00Z"));
  assert.equal(r.known, false);
});

test("the same id on a different channel is not covered", () => {
  const r = classifyMiss({ channel: "1", videoId: "oVPdhHwxwQ4" }, known, Date.parse("2026-12-25T12:00:00Z"));
  assert.equal(r.known, false);
});

test("a record expires, so a forgotten one cannot hide a real failure", () => {
  const r = classifyMiss({ channel: "3", videoId: "oVPdhHwxwQ4" }, known, Date.parse("2027-01-01T00:00:00Z"));
  assert.equal(r.known, false);
});

test("with no records at all every miss is new", () => {
  assert.equal(classifyMiss({ channel: "3", videoId: "oVPdhHwxwQ4" }, [], Date.now()).known, false);
});

test("lateness is measured against the slot the cron was for", () => {
  // The 06:00Z sweep that actually started at 12:52Z - the real run on 25 Dec.
  assert.equal(latenessMinutes(Date.parse("2026-12-25T12:52:00Z"), 6), 412);
  assert.equal(latenessMinutes(Date.parse("2026-12-25T06:04:00Z"), 6), 4);
  // A run just after midnight belongs to the previous day's slot, not to a negative lateness.
  assert.equal(latenessMinutes(Date.parse("2026-12-25T00:30:00Z"), 6), 1110);
});
