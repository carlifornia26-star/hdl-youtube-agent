// Offline test for the manifest write-back (instinct, 2026-12-24).
//
// The fault this covers: JWH4gIeVMT4 was held by the hold-video workflow on 22 December and the
// manifest still says it published at 16:00Z. Read cold that looks like a pipeline that invents
// publishes. These tests pin the two properties that make the record readable again: a hold keeps
// the entry but stops it claiming a publish time and records a human reason; a delete removes it.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { markHeld, markDeleted, manifestPathFor } from "../scripts/manifest-writeback.js";

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "manifest-writeback-"));
  const file = manifestPathFor(3, root);
  await fs.writeFile(file, JSON.stringify({
    videos: [
      { video_id: "JWH4gIeVMT4", title: "Top 10 Best Series", published_at: "2026-12-22T16:00:00Z", duration_seconds: 812 },
      { video_id: "oVPdhHwxwQ4", title: "Top 10 (eight entries)", published_at: "2026-12-24T16:00:00Z", duration_seconds: 556 },
    ],
    updated_at: "2026-12-22T00:52:10Z",
  }, null, 2));
  return { root, file };
}

test("a hold keeps the entry, clears the publish time and records the human reason and run", async () => {
  const { root, file } = await fixture();
  const result = await markHeld({
    channel: 3,
    videoId: "JWH4gIeVMT4",
    reason: "812s countdown predates the seconds ceiling",
    runUrl: "https://github.com/o/r/actions/runs/50946819097",
    at: "2026-12-22T01:40:35Z",
    root,
  });
  assert.equal(result.changed, true);
  assert.equal(result.previousPublishedAt, "2026-12-22T16:00:00Z");

  const after = JSON.parse(await fs.readFile(file, "utf8"));
  const entry = after.videos.find((v) => v.video_id === "JWH4gIeVMT4");
  assert.equal(entry.published_at, null, "a held video must not still claim a publish time");
  assert.equal(entry.held_at, "2026-12-22T01:40:35Z");
  assert.equal(entry.held_reason, "812s countdown predates the seconds ceiling");
  assert.equal(entry.held_by_run, "https://github.com/o/r/actions/runs/50946819097");
  assert.equal(entry.title, "Top 10 Best Series", "nothing else about the entry changes");
  assert.equal(after.videos.length, 2, "the video still exists, so the entry stays");
});

test("a hold with no reason is refused, because that is the silence this fixes", async () => {
  const { root, file } = await fixture();
  await assert.rejects(() => markHeld({ channel: 3, videoId: "JWH4gIeVMT4", reason: "   ", root }), /needs a human reason/);
  const after = JSON.parse(await fs.readFile(file, "utf8"));
  assert.equal(after.videos[0].published_at, "2026-12-22T16:00:00Z", "a refused hold must not half-write");
});

test("a delete removes the entry", async () => {
  const { root, file } = await fixture();
  const result = await markDeleted({ channel: 3, videoId: "oVPdhHwxwQ4", reason: "published with eight entries", root });
  assert.equal(result.changed, true);
  const after = JSON.parse(await fs.readFile(file, "utf8"));
  assert.equal(after.videos.length, 1);
  assert.equal(after.videos.find((v) => v.video_id === "oVPdhHwxwQ4"), undefined);
});

test("an id that is not in the manifest is reported, not invented", async () => {
  const { root } = await fixture();
  const held = await markHeld({ channel: 3, videoId: "notInManifest", reason: "testing", root });
  assert.equal(held.changed, false);
  assert.equal(held.found, false);
  const deleted = await markDeleted({ channel: 3, videoId: "notInManifest", reason: "testing", root });
  assert.equal(deleted.changed, false);
});

test("each channel maps to its own manifest", () => {
  assert.match(manifestPathFor(1), /videos-manifest\.json$/);
  assert.match(manifestPathFor(2), /videos-manifest-2\.json$/);
  assert.match(manifestPathFor(3), /videos-manifest-3\.json$/);
  assert.match(manifestPathFor(4), /videos-manifest-4\.json$/);
  assert.throws(() => manifestPathFor(9), /No manifest known/);
});
