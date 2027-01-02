// Offline test for the per-channel health record (main, 2027-01-02).
//
// Two faults behind it: channel 3 had no writer at all, and a bare timestamp could not say whether a
// week-old file meant nothing was wrong, nobody looked, or the channel is only looked at weekly. The
// record now states its cadence and attributes its caption block.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildHealthRecord, healthCadence, manifestPathForChannel } from "../scripts/health-record.js";

const saturday = new Date("2027-01-02T04:00:00Z");

test("channel 4 is weekly and names the next Sunday write", () => {
  const cadence = healthCadence({ channel: "4", now: saturday });
  assert.equal(cadence.period, "weekly");
  assert.equal(cadence.nextExpectedWrite, "2027-01-03T04:00:00.000Z");
  assert.match(cadence.note, /weekly|Sunday/);
});

test("every other channel is daily and names the next 16:00Z write", () => {
  const cadence = healthCadence({ channel: "1", now: saturday });
  assert.equal(cadence.period, "daily");
  assert.equal(cadence.nextExpectedWrite, "2027-01-02T16:00:00.000Z");
  // After the slot, the next write is tomorrow's.
  const afterSlot = healthCadence({ channel: "1", now: new Date("2027-01-02T17:00:00Z") });
  assert.equal(afterSlot.nextExpectedWrite, "2027-01-03T16:00:00.000Z");
});

test("the record carries the cadence, the attribution and the run that wrote it", () => {
  const record = buildHealthRecord({
    channel: "3",
    status: "success",
    commitSha: "abc123",
    captionsRecord: { videoId: "ktPaHkUBEtA", channel: "3", allLanguagesPresent: true },
    manifest: { videos: [{ video_id: "ktPaHkUBEtA" }] },
    workflow: "HDL Series Countdown (channel 3)",
    runId: "53215915628",
    runNumber: "54",
    eventName: "schedule",
    now: saturday,
  });
  assert.equal(record.channel, "3");
  assert.equal(record.captionTracksAttribution, "own-run");
  assert.equal(record.captionTracks.videoId, "ktPaHkUBEtA");
  assert.equal(record.cadence.period, "daily");
  assert.equal(record.runNumber, "54");
});

test("a caption record from another channel is a null with the reason, never filed as this one", () => {
  const record = buildHealthRecord({
    channel: "2",
    status: "success",
    captionsRecord: { videoId: "ktPaHkUBEtA", channel: "3" },
    manifest: { videos: [{ video_id: "somethingElse" }] },
    now: saturday,
  });
  assert.equal(record.captionTracks, null);
  assert.equal(record.captionTracksAttribution, "other-channel:3");
});

test("each channel maps to its own manifest", () => {
  assert.equal(manifestPathForChannel(1), "videos-manifest.json");
  assert.equal(manifestPathForChannel("3"), "videos-manifest-3.json");
});
