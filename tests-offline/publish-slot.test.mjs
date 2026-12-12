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

test("after 16:00: goes to the next slot and never out the door", () => {
  const { value, logs } = quietly(() => computeScheduledPublishAt(at("2026-12-11T20:05:00Z")));
  assert.equal(value, "2026-12-12T16:00:00.000Z");
  assert.match(logs, /PUBLISH SLOT MISSED/);
  assert.match(logs, /Staging for the next fixed slot 2026-12-12T16:00:00.000Z instead of publishing now/);
  assert.match(logs, /::warning title=Publish slot missed::/);
  // 18:00 UTC render slot, finished 22:47 - the case that would have gone public off-slot.
  assert.equal(computeScheduledPublishAt(at("2026-12-11T22:47:00Z")), "2026-12-12T16:00:00.000Z");
});

test("a next slot that already holds a video is not doubled", () => {
  const claimed = ["2026-12-12T16:00:00.000Z"];
  const { value, logs } = quietly(() => computeScheduledPublishAt(at("2026-12-11T20:05:00Z"), claimed));
  assert.equal(value, "2026-12-13T16:00:00.000Z");
  assert.match(logs, /PUBLISH SLOT ALREADY CLAIMED/);
  // and it keeps walking forward if the following slot is taken too
  assert.equal(
    computeScheduledPublishAt(at("2026-12-11T20:05:00Z"), [...claimed, "2026-12-13T16:00:00.000Z"]),
    "2026-12-14T16:00:00.000Z"
  );
});

test("never returns null, so no pipeline can fall back to an immediate public upload", () => {
  for (const iso of ["2026-12-11T00:01:00Z", "2026-12-11T15:59:59Z", "2026-12-11T16:00:01Z", "2026-12-11T23:59:00Z"]) {
    const v = quietly(() => computeScheduledPublishAt(at(iso))).value;
    assert.equal(typeof v, "string");
    assert.ok(Date.parse(v) >= at(iso), `${iso} -> ${v} is in the future`);
    assert.equal(new Date(v).getUTCHours(), 16);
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
