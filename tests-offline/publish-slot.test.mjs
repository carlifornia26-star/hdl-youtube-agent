// Missed publish slot -> stages for the next 16:00 UTC (never publishes on completion, never null);
// on-time -> today's slot unchanged.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { computeScheduledPublishAt } from "../scripts/countdown-video.js";

process.env.PUBLISH_HOUR_UTC = "16";
process.env.PUBLISH_MINUTE_UTC = "0";
const at = (iso) => Date.parse(iso);

test("on time: returns today's 16:00 UTC slot exactly as before", () => {
  assert.equal(computeScheduledPublishAt(at("2026-12-10T07:23:00Z")), "2026-12-10T16:00:00.000Z");
});

test("missed slot: stages for the next 16:00 UTC and logs the miss loudly", () => {
  const logs = [];
  const w = console.warn, l = console.log;
  console.warn = (...a) => logs.push(a.join(" ")); console.log = (...a) => logs.push(a.join(" "));
  let got;
  try {
    got = computeScheduledPublishAt(at("2026-12-09T22:47:00Z"));
  } finally { console.warn = w; console.log = l; }
  assert.equal(got, "2026-12-10T16:00:00.000Z");
  const text = logs.join("\n");
  assert.match(text, /PUBLISH SLOT MISSED/);
  assert.match(text, /passed 407 min/);
  assert.match(text, /Staging for the next fixed slot 2026-12-10T16:00:00.000Z/);
  assert.match(text, /::warning title=Publish slot missed::/);
});

test("exactly at the slot counts as missed and stages for tomorrow", () => {
  assert.equal(computeScheduledPublishAt(at("2026-12-10T16:00:00Z")), "2026-12-11T16:00:00.000Z");
});

test("a render finishing after today's slot never publishes immediately", () => {
  // 18:00 UTC countdown slot, render finished 20:05 UTC: tomorrow 16:00, not "now".
  assert.equal(computeScheduledPublishAt(at("2026-12-11T20:05:00Z")), "2026-12-12T16:00:00.000Z");
  for (const f of ["generate-video.js", "countdown-video.js"]) {
    const src = readFileSync(new URL(`../scripts/${f}`, import.meta.url), "utf8");
    assert.match(src, /allowImmediate: !publishAt/);
    assert.doesNotMatch(src, /return null; \/\/ missed/);
  }
});
