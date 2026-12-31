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

// THE RULE CHANGED ON 2026-12-31, DELIBERATELY. From 2026-12-11 the rule was "never out the door":
// a late countdown staged to the next fixed slot rather than publishing off-slot. Main replaced it
// on 2026-12-31 - "a countdown entry a few hours late is worth more than a countdown entry a day
// late" - because with a 16:00Z target and an 18:00Z slot every countdown was publishing a day after
// it was built. The anti-double-up rule below still wins over it.
test("after 16:00: publishes soon rather than a day late", () => {
  const { value, logs } = quietly(() => computeScheduledPublishAt(at("2026-12-11T20:05:00Z")));
  const valueMs = Date.parse(value);
  assert.ok(valueMs > at("2026-12-11T20:05:00Z"), "publishAt is in the future");
  assert.ok(valueMs <= at("2026-12-11T20:20:00Z"), "within a quarter of an hour");
  assert.match(logs, /PUBLISH SLOT MISSED/);
  assert.match(logs, /Publishing at .* rather than staging a countdown a day late/);
  assert.match(logs, /::warning title=Publish slot missed::/);
  // 18:00 UTC render slot, finished 22:47 - still published that evening, not the next day.
  const late = computeScheduledPublishAt(at("2026-12-11T22:47:00Z"));
  assert.ok(Date.parse(late) < at("2026-12-12T00:00:00Z"), `finished 22:47 published at ${late}, not the next day`);
});

test("a day that already holds a video is not doubled", () => {
  // The anti-double-up rule survives the 2026-12-31 change: publishing soon is fine, publishing a
  // second video on a day that already has one is not.
  const claimedToday = ["2026-12-11T18:00:00.000Z"];
  const { value, logs } = quietly(() => computeScheduledPublishAt(at("2026-12-11T20:05:00Z"), claimedToday));
  assert.equal(value, "2026-12-12T16:00:00.000Z");
  assert.match(logs, /already holds another video/);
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
    // A run that beats the clock lands on the 16:00 slot; a late one publishes soon after itself.
    if (at(iso) <= at("2026-12-11T16:00:00Z")) assert.equal(new Date(v).getUTCHours(), 16);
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
