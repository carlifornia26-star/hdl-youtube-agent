// The publish time is fixed (owner rule 2026-11-10, restated 2026-11-14): every video releases at
// 16:00 UTC, and the render time bends around it. These tests prove the gate holds that rule, not
// the old "publish on completion if the slot was missed" behaviour.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { computeScheduledPublishAt } from "../scripts/countdown-video.js";

process.env.PUBLISH_HOUR_UTC = "16";
process.env.PUBLISH_MINUTE_UTC = "0";
const at = (iso) => Date.parse(iso);
const quietly = (fn) => {
  const w = console.warn, l = console.log, logs = [];
  console.warn = (...a) => logs.push(a.join(" "));
  console.log = (...a) => logs.push(a.join(" "));
  try { return { value: fn(), logs: logs.join("\n") }; } finally { console.warn = w; console.log = l; }
};

test("before 16:00: stays private until 16:00 today", () => {
  assert.equal(computeScheduledPublishAt(at("2026-12-12T07:23:00Z")), "2026-12-12T16:00:00.000Z");
  assert.equal(computeScheduledPublishAt(at("2026-12-12T15:59:00Z")), "2026-12-12T16:00:00.000Z");
});

test("exactly at 16:00: publishes at that slot, does not jump a day", () => {
  assert.equal(computeScheduledPublishAt(at("2026-12-12T16:00:00Z")), "2026-12-12T16:00:00.000Z");
});

// THE ELEVEN-MINUTE OVERRIDE IS GONE (main, 2026-12-31). For part of one day a missed slot published
// at now + 11 minutes, so a late run went out the same evening. That was withdrawn the same day: the
// publish hour is moving to a morning slot, and with the override in place every evening run would
// see a morning target that had already passed and fire it, publishing at midnight on the night it
// ran. A missed slot stages to the next fixed slot again, which under a morning hour is the next
// morning. These tests now assert that, so the override cannot come back by accident.
test("after 16:00: stages to the next fixed slot, never off-slot", () => {
  const { value, logs } = quietly(() => computeScheduledPublishAt(at("2026-12-11T20:05:00Z")));
  assert.equal(value, "2026-12-12T16:00:00.000Z");
  // Not minutes after the run, which is the shape the override produced.
  assert.ok(Date.parse(value) > at("2026-12-11T20:05:00Z") + 15 * 60 * 1000, "staged a day out, not a quarter hour");
  assert.match(logs, /PUBLISH SLOT MISSED/);
  assert.match(logs, /Staging for .* instead of publishing off-slot/);
  assert.match(logs, /::warning title=Publish slot missed::/);
  // The assertion that matters is the value above: the next fixed slot, a day later. This one is a
  // second line of defence with a narrow meaning - the override logged exactly this phrase when it
  // published at now + 11 minutes - and it is written so that if it ever fires, the reader is sent to
  // the value assertion rather than to the string.
  assert.doesNotMatch(logs, /Publishing at \d/, "the eleven-minute override must not come back");
  // 18:00 UTC render slot, finished 22:47 - the next fixed slot, not that evening.
  assert.equal(computeScheduledPublishAt(at("2026-12-11T22:47:00Z")), "2026-12-12T16:00:00.000Z");
});

test("a day that already holds a video is not doubled", () => {
  const claimedToday = ["2026-12-11T18:00:00.000Z"];
  const { value, logs } = quietly(() => computeScheduledPublishAt(at("2026-12-11T20:05:00Z"), claimedToday));
  assert.equal(value, "2026-12-12T16:00:00.000Z");
  assert.match(logs, /PUBLISH SLOT MISSED/);
  // and it keeps walking forward if the following slot is taken too
  assert.equal(
    computeScheduledPublishAt(at("2026-12-11T20:05:00Z"), [...claimedToday, "2026-12-12T16:00:00.000Z"]),
    "2026-12-13T16:00:00.000Z"
  );
});

test("never returns null, so no pipeline can fall back to an immediate public upload", () => {
  for (const iso of ["2026-12-11T00:01:00Z", "2026-12-11T15:59:59Z", "2026-12-11T16:00:01Z", "2026-12-11T23:59:00Z"]) {
    const v = quietly(() => computeScheduledPublishAt(at(iso))).value;
    assert.equal(typeof v, "string");
    assert.ok(Date.parse(v) >= at(iso), `${iso} -> ${v} is in the future`);
    // Every answer is a fixed slot: a run that beats the clock lands on today's, a late one on the
    // next day's, and both are at the publish hour.
    assert.equal(new Date(v).getUTCHours(), 16);
    if (at(iso) > at("2026-12-11T16:00:00Z")) assert.ok(Date.parse(v) > at("2026-12-11T23:59:00Z"), `${iso} -> ${v} is not off-slot`);
  }
});

test("both pipelines wire claimed slots and hold both the long video and the Short", () => {
  const gen = readFileSync(new URL("../scripts/generate-video.js", import.meta.url), "utf8");
  const cnt = readFileSync(new URL("../scripts/countdown-video.js", import.meta.url), "utf8");
  assert.match(gen, /computeScheduledPublishAt\(Date\.now\(\), claimedPublishSlots\)/);
  assert.match(gen, /allowImmediate: !pairTarget/);
  // long + Short share the one computed slot, both non-immediate
  const shortCall = gen.slice(gen.indexOf("const shortResult = await publishVideo("));
  assert.match(shortCall.slice(0, 400), /publishAt: confirmedPublishAt \|\| pairTarget/);
  assert.match(shortCall.slice(0, 400), /lockPublishAt: Boolean\(confirmedPublishAt \|\| pairTarget\)/);
  assert.match(cnt, /computeScheduledPublishAt\(Date\.now\(\), claimedPublishSlots\)/);
  assert.match(cnt, /allowImmediate: !publishAt/);
  for (const src of [gen, cnt]) assert.doesNotMatch(src, /Publishing PUBLIC immediately/);
});
