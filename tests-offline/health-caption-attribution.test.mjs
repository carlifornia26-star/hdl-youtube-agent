// Offline test for the caption attribution in the health record (main, 2027-01-01).
//
// The case that matters: daily-channel-2.json carried ktPaHkUBEtA's caption status, and that video
// is channel 3's. The health step read one shared captions-status.json and filed it under whichever
// channel was writing, so a green on channels 1 and 4 was luck. These tests pin the rule that a
// record which is not this channel's becomes a visible null rather than a plausible neighbour.
import { test } from "node:test";
import assert from "node:assert/strict";
import { attributeCaptionRecord, manifestIds } from "../scripts/health-caption-attribution.js";

const manifest3 = { videos: [{ video_id: "ktPaHkUBEtA", short_video_id: null }] };
const manifest2 = { videos: [{ video_id: "somethingElse", short_video_id: "shortTwo" }] };

test("a record that names another channel is not filed under this one", () => {
  const record = { videoId: "ktPaHkUBEtA", channel: "3", allLanguagesPresent: false };
  const { caption, reason } = attributeCaptionRecord({ record, channel: "2", manifest: manifest2 });
  assert.equal(caption, null);
  assert.equal(reason, "other-channel:3");
});

test("a record that names this channel is kept", () => {
  const record = { videoId: "ktPaHkUBEtA", channel: 3, allLanguagesPresent: false };
  const { caption, reason } = attributeCaptionRecord({ record, channel: "3", manifest: manifest3 });
  assert.equal(caption, record);
  assert.equal(reason, "own-run");
});

test("with no channel field, the manifest settles it - the video decides", () => {
  const own = attributeCaptionRecord({ record: { videoId: "ktPaHkUBEtA" }, channel: "3", manifest: manifest3 });
  assert.equal(own.reason, "own-run-by-manifest");
  assert.notEqual(own.caption, null);
  const crossed = attributeCaptionRecord({ record: { videoId: "ktPaHkUBEtA" }, channel: "2", manifest: manifest2 });
  assert.equal(crossed.caption, null);
  assert.match(crossed.reason, /^unattributable:/);
});

test("a Short in the manifest counts as this channel's", () => {
  const { reason } = attributeCaptionRecord({ record: { videoId: "shortTwo" }, channel: "2", manifest: manifest2 });
  assert.equal(reason, "own-run-by-manifest");
});

test("nothing recorded, or nothing identifiable, is a visible null and never an inherited answer", () => {
  assert.deepEqual(attributeCaptionRecord({ record: null, channel: "2", manifest: manifest2 }), { caption: null, reason: "no-record" });
  assert.equal(attributeCaptionRecord({ record: {}, channel: "2", manifest: manifest2 }).reason, "unattributable:no-video-id");
  assert.equal(attributeCaptionRecord({ record: { videoId: "x" }, channel: "2", manifest: null }).caption, null);
});

test("manifestIds reads videos and Shorts", () => {
  assert.deepEqual([...manifestIds(manifest2)].sort(), ["shortTwo", "somethingElse"]);
  assert.equal(manifestIds(null).size, 0);
});
