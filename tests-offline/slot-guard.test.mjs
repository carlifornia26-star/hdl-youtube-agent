import test from "node:test";
import assert from "node:assert/strict";

import { slotPublishAt, slotAlreadyServed, slotOnChannel } from "../scripts/slot-guard.js";

const SLOT = "2026-12-30T16:00:00Z";

test("the slot is 16:00Z on the UTC day the run falls in, whatever hour the run starts", () => {
  assert.equal(slotPublishAt(new Date("2026-12-30T02:53:00Z")), SLOT);
  assert.equal(slotPublishAt(new Date("2026-12-30T15:59:59Z")), SLOT);
  assert.equal(slotPublishAt(new Date("2026-12-30T23:30:00Z")), SLOT);
});

test("a video already recorded for today's slot closes it, and names the run", () => {
  const r = slotAlreadyServed({
    publishAt: SLOT,
    videos: [{ video_id: "c-FED_g956o", published_at: SLOT }],
    health: { runId: "52659195119", captionTracks: { videoId: "c-FED_g956o" } },
  });
  assert.equal(r.served, true);
  assert.equal(r.videoId, "c-FED_g956o");
  assert.equal(r.runId, "52659195119");
  assert.match(r.reason, /served by run 52659195119/);
  assert.match(r.reason, /c-FED_g956o/);
});

test("a video recorded for the slot with no health record still closes it, and says the run is missing", () => {
  const r = slotAlreadyServed({
    publishAt: SLOT,
    videos: [{ video_id: "abc12345678", published_at: SLOT }],
    health: { runId: "52659195119", captionTracks: { videoId: "someone-else" } },
  });
  assert.equal(r.served, true);
  assert.equal(r.runId, null);
  assert.match(r.reason, /no run recorded/);
});

test("the 30 Dec channel-4 case stays open: no video for today is not a served slot", () => {
  // channel 4's manifest on main at the time: newest entry 2026-12-27T16:00:00Z. A guard that
  // refused this would have killed the slot it was meant to protect.
  const r = slotAlreadyServed({
    publishAt: SLOT,
    videos: [{ video_id: "JHrNjwYBTJA", published_at: "2026-12-27T16:00:00Z" }],
    health: { runId: "50000000000", captionTracks: { videoId: "JHrNjwYBTJA" } },
  });
  assert.equal(r.served, false);
  assert.equal(r.videoId, null);
});

test("a different slot on the same day is not today's slot", () => {
  const r = slotAlreadyServed({
    publishAt: SLOT,
    videos: [{ video_id: "x", published_at: "2026-12-30T10:00:00Z" }],
  });
  assert.equal(r.served, false);
});

test("a real timestamp rather than the fixed slot does not close the slot", () => {
  const r = slotAlreadyServed({
    publishAt: SLOT,
    videos: [{ video_id: "b5oCLI3BpAg", published_at: "2026-12-07T11:16:33.200Z" }],
  });
  assert.equal(r.served, false);
});

test("an empty or missing manifest is an open slot, not an error", () => {
  assert.equal(slotAlreadyServed({ publishAt: SLOT, videos: [] }).served, false);
  assert.equal(slotAlreadyServed({ publishAt: SLOT }).served, false);
});

test("the guard refuses to run without a publish moment", () => {
  assert.throws(() => slotAlreadyServed({ videos: [] }), /needs a publishAt/);
});

test("the channel closes a slot the repo does not know about", () => {
  // The case that matters: a run published and lost its state push, so main has nothing.
  const r = slotOnChannel({
    publishAt: SLOT,
    videos: [{ id: "7qLlF9w8E2o", status: { publishAt: SLOT, privacyStatus: "private" } }],
  });
  assert.equal(r.served, true);
  assert.equal(r.videoId, "7qLlF9w8E2o");
  assert.match(r.reason, /7qLlF9w8E2o/);
});

test("a channel video for a different moment leaves the slot open", () => {
  const r = slotOnChannel({
    publishAt: SLOT,
    videos: [{ id: "x", status: { publishAt: "2026-12-29T16:00:00Z", privacyStatus: "public" } }],
  });
  assert.equal(r.served, false);
});

test("an already public video with no publishAt does not close today's slot", () => {
  const r = slotOnChannel({ publishAt: SLOT, videos: [{ id: "y", status: { privacyStatus: "public" } }] });
  assert.equal(r.served, false);
});
