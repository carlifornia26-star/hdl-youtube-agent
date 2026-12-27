// Error 4006 is a Cloudflare defect, not the documented daily limit (main, 2026-12-27). Three
// outcomes have to stay apart: ok, blocked (the defect - a notice, never a red run) and error
// (anything else - a bad token, a renamed model). And a successful probe must dispatch the day's
// missing entry exactly once, reading the state rather than guessing which day is short.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { classifyProbe, entryExists, shouldDispatch, utcDay } from "../scripts/ai-probe.js";

const wf = readFileSync(new URL("../.github/workflows/ai-probe.yml", import.meta.url), "utf8");

test("a blocked account is a notice, not a failure, and an error is not swallowed as a block", () => {
  const blocked = JSON.stringify({ errors: [{ code: 4006, message: "you have used up your daily free allocation of 10,000 neurons" }] });
  assert.equal(classifyProbe(429, blocked), "blocked");
  // The message alone is enough: the status has been seen as 429 and the body is what names 4006.
  assert.equal(classifyProbe(400, blocked), "blocked");
  assert.equal(classifyProbe(200, JSON.stringify({ result: "pong", success: true })), "ok");
  assert.equal(classifyProbe(401, JSON.stringify({ errors: [{ code: 10000, message: "Authentication error" }] })), "error");
  assert.equal(classifyProbe(500, "internal error"), "error");
  assert.equal(classifyProbe(200, JSON.stringify({ success: false, errors: [{ code: 5007 }] })), "error");
});

test("the probe runs hourly and is allowed to write the record and dispatch", () => {
  assert.match(wf, /- cron: "5 \* \* \* \*"/);
  assert.match(wf, /actions: write/);
  assert.match(wf, /contents: write/);
  // The block must never fail the job: the script exits 0 on "blocked".
  assert.match(readFileSync(new URL("../scripts/ai-probe.js", import.meta.url), "utf8"), /if \(verdict === "blocked"\)[\s\S]{0,400}?return 0;/);
});

test("an entry is present when the state has a video publishing that UTC day", () => {
  const state = { videos: [{ publishAt: "2026-12-26T16:00:00Z" }] };
  assert.equal(entryExists(state, "2026-12-26"), true);
  assert.equal(entryExists(state, "2026-12-27"), false);
  assert.equal(entryExists({}, "2026-12-27"), false);
});

test("the probe dispatches the missing day once, and never a day that already has an entry", () => {
  const now = new Date("2026-12-27T09:00:00Z");
  assert.equal(utcDay(now), "2026-12-27");
  const missing = shouldDispatch({ state: { videos: [{ publishAt: "2026-12-26T16:00:00Z" }] }, record: null, now });
  assert.deepEqual(missing, { dispatch: true, day: "2026-12-27", why: "no entry for today" });
  const again = shouldDispatch({ state: { videos: [] }, record: { date: "2026-12-27", dispatchedAt: "2026-12-27T09:00:00Z" }, now });
  assert.equal(again.dispatch, false);
  const served = shouldDispatch({ state: { videos: [{ publishAt: "2026-12-27T16:00:00Z" }] }, record: null, now });
  assert.equal(served.dispatch, false);
});
