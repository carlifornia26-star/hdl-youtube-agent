// Offline test for the record gap check (main, 2027-01-01).
//
// The case that matters is 31 December: run 51 published ktPaHkUBEtA at 16:00:30Z, the run failed
// before the state commit, and videos-manifest-3.json stayed at its 24 December entry. The sweep
// read the manifest, so the publish was invisible to the check that exists to find publishes.
// These tests pin the two rules that make the gap visible without turning every off-grid upload
// into a red run.
import { test } from "node:test";
import assert from "node:assert/strict";
import { findRecordGaps, isPublishSlot, knownIds, newestManifestPublish } from "../scripts/manifest-gap.js";

const NOW = Date.parse("2027-01-01T18:00:00Z");
const SINCE = NOW - 3 * 86400_000;

function manifestWith(entries) {
  return { videos: entries };
}

test("a public video at the publish slot with no entry is a record gap", () => {
  // The 31 December shape: public at 16:00:30Z, absent from a manifest whose newest entry is a week old.
  const { gaps, outsideSlots } = findRecordGaps({
    channelVideos: [{ id: "ktPaHkUBEtA", privacyStatus: "public", publishedAt: "2026-12-31T16:00:30Z" }],
    manifest: manifestWith([{ video_id: "JWH4gIeVMT4", published_at: "2026-12-24T16:00:00Z" }]),
    now: NOW,
    sinceMs: SINCE,
  });
  assert.deepEqual(gaps.map((g) => g.id), ["ktPaHkUBEtA"]);
  assert.deepEqual(outsideSlots, []);
});

test("a public video off the publish grid is not a gap - it is another route", () => {
  // c8O2YH99pig, the repost lane, went public at 05:59:26Z and was never meant to be in the manifest.
  const { gaps, outsideSlots } = findRecordGaps({
    channelVideos: [{ id: "c8O2YH99pig", privacyStatus: "public", publishedAt: "2026-12-31T05:59:26Z" }],
    manifest: manifestWith([{ video_id: "JWH4gIeVMT4", published_at: "2026-12-24T16:00:00Z" }]),
    now: NOW,
    sinceMs: SINCE,
  });
  assert.deepEqual(gaps, []);
  assert.deepEqual(outsideSlots.map((o) => o.id), ["c8O2YH99pig"]);
});

test("a recorded video is never a gap, and a Short counts as recorded", () => {
  const { gaps, outsideSlots, checked } = findRecordGaps({
    channelVideos: [
      { id: "l2Uan0N1sNg", privacyStatus: "public", publishedAt: "2027-01-01T16:00:12Z" },
      { id: "WlhGs2iiEt0", privacyStatus: "public", publishedAt: "2027-01-01T16:00:40Z" },
    ],
    manifest: manifestWith([{ video_id: "l2Uan0N1sNg", short_video_id: "WlhGs2iiEt0", published_at: "2027-01-01T16:00:00Z" }]),
    now: NOW,
    sinceMs: SINCE,
  });
  assert.deepEqual(gaps, []);
  assert.deepEqual(outsideSlots, []);
  assert.equal(checked, 2);
});

test("a private or scheduled video is not a publish and cannot be a gap", () => {
  // OWOGk8o5yxM and q7PB67oLq1Q are run 50's review hold: private, no publishAt, no entry.
  const { gaps, outsideSlots, checked } = findRecordGaps({
    channelVideos: [
      { id: "OWOGk8o5yxM", privacyStatus: "private", publishedAt: "2026-12-31T03:07:07Z" },
      { id: "q7PB67oLq1Q", privacyStatus: "private", publishedAt: "2026-12-31T03:15:41Z" },
    ],
    manifest: manifestWith([]),
    now: NOW,
    sinceMs: SINCE,
  });
  assert.deepEqual(gaps, []);
  assert.deepEqual(outsideSlots, []);
  assert.equal(checked, 0);
});

test("the slot window is fifteen minutes wide, and it can fail", () => {
  assert.equal(isPublishSlot("2027-01-01T16:00:30Z"), true);
  assert.equal(isPublishSlot("2027-01-01T16:15:00Z"), true);
  assert.equal(isPublishSlot("2027-01-01T16:20:00Z"), false);
  assert.equal(isPublishSlot("2027-01-01T15:45:00Z"), true);
  assert.equal(isPublishSlot("2027-01-01T15:44:00Z"), false);
  assert.equal(isPublishSlot("not a date"), false);
});

test("a publish older than the sweep window is left alone", () => {
  const { gaps, checked } = findRecordGaps({
    channelVideos: [{ id: "oldOne", privacyStatus: "public", publishedAt: "2026-12-20T16:00:30Z" }],
    manifest: manifestWith([]),
    now: NOW,
    sinceMs: SINCE,
  });
  assert.deepEqual(gaps, []);
  assert.equal(checked, 0);
});

test("knownIds and newestManifestPublish read the record as it is written", () => {
  const manifest = manifestWith([
    { video_id: "a", short_video_id: "as", published_at: "2026-12-30T16:00:00Z" },
    { video_id: "b", published_at: null, held_reason: "ceiling" },
    { video_id: "c", published_at: "2027-01-01T16:00:00Z" },
  ]);
  assert.deepEqual([...knownIds(manifest)].sort(), ["a", "as", "b", "c"]);
  assert.equal(newestManifestPublish(manifest), "2027-01-01T16:00:00Z");
  assert.equal(newestManifestPublish(manifestWith([])), null);
});
