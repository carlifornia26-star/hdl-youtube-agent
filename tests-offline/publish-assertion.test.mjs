// Offline test for the publish assertion (main, 2026-12-24).
//
// The case that matters is the 22 December one: countdown run 17 recorded published_at 16:00Z for
// JWH4gIeVMT4, and YouTube had it private with no publishAt. Every gate passed because every gate
// checked our own call. These tests pin the rule that the record must match what YouTube reports.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { assertPublishStuck, assertWentLive, readVideoState } from "../scripts/publish-assertion.js";

function fakeYoutube(status) {
  return {
    videos: {
      list: async () => ({ data: { items: status === null ? [] : [{ id: "vid", status }] } }),
    },
  };
}

test("a schedule that stuck is accepted", async () => {
  const youtube = fakeYoutube({ privacyStatus: "private", publishAt: "2026-12-24T16:00:00Z" });
  const r = await assertPublishStuck({ videoId: "vid", expectPublishAt: "2026-12-24T16:00:00Z", youtube, attempts: 1 });
  assert.equal(r.outcome, "scheduled");
});

test("the 22 December case fails: private with no publishAt is not a scheduled publish", async () => {
  const youtube = fakeYoutube({ privacyStatus: "private", publishAt: null });
  await assert.rejects(
    () => assertPublishStuck({ videoId: "JWH4gIeVMT4", expectPublishAt: "2026-12-22T16:00:00Z", youtube, attempts: 1 }),
    /schedule did not stick/
  );
});

test("a schedule that landed at a different time fails", async () => {
  const youtube = fakeYoutube({ privacyStatus: "private", publishAt: "2026-12-24T18:00:00Z" });
  await assert.rejects(
    () => assertPublishStuck({ videoId: "vid", expectPublishAt: "2026-12-24T16:00:00Z", youtube, attempts: 1 }),
    /scheduled for/
  );
});

test("an immediate publish must be public with a publishedAt", async () => {
  const ok = await assertPublishStuck({
    videoId: "vid",
    youtube: fakeYoutube({ privacyStatus: "public", publishedAt: "2026-12-24T16:00:05Z" }),
    attempts: 1,
  });
  assert.equal(ok.outcome, "public");

  await assert.rejects(
    () => assertPublishStuck({ videoId: "vid", youtube: fakeYoutube({ privacyStatus: "private", publishedAt: null }), attempts: 1 }),
    /should be public/
  );
});

test("a video the credentials cannot see is a failure, not a pass", async () => {
  await assert.rejects(() => assertPublishStuck({ videoId: "vid", youtube: fakeYoutube(null), attempts: 1 }), /not visible/);
});

test("readVideoState reports what YouTube actually has", async () => {
  const s = await readVideoState({ videoId: "vid", youtube: fakeYoutube({ privacyStatus: "private", publishAt: "2026-12-24T16:00:00Z", publishedAt: null }) });
  assert.equal(s.privacyStatus, "private");
  assert.equal(s.publishAt, "2026-12-24T16:00:00Z");
  assert.equal(s.publishedAt, null);
});

test("the sweep only calls a video late once its slot and grace have passed", async () => {
  const youtube = fakeYoutube({ privacyStatus: "private", publishAt: null });
  const future = new Date(Date.now() + 6 * 3600_000).toISOString();
  const notDue = await assertWentLive({ videoId: "vid", scheduledFor: future, youtube });
  assert.equal(notDue.live, false);
  assert.match(notDue.reason, /not due yet/);

  const past = new Date(Date.now() - 6 * 3600_000).toISOString();
  const missed = await assertWentLive({ videoId: "vid", scheduledFor: past, youtube });
  assert.equal(missed.live, false);
  assert.match(missed.reason, /should have published/);

  const live = await assertWentLive({
    videoId: "vid",
    scheduledFor: past,
    youtube: fakeYoutube({ privacyStatus: "public", publishedAt: past }),
  });
  assert.equal(live.live, true);
});

test("a schedule that settles within the retry window passes", async () => {
  let reads = 0;
  const youtube = {
    videos: {
      list: async () => {
        reads++;
        const status = reads < 3 ? { privacyStatus: "private", publishAt: null } : { privacyStatus: "private", publishAt: "2026-12-24T16:00:00Z" };
        return { data: { items: [{ id: "vid", status }] } };
      },
    },
  };
  const r = await assertPublishStuck({ videoId: "vid", expectPublishAt: "2026-12-24T16:00:00Z", youtube, attempts: 6, delayMs: 1 });
  assert.equal(r.outcome, "scheduled");
  assert.equal(reads, 3);
});

test("a state that never settles still fails after the retries", async () => {
  let reads = 0;
  const youtube = { videos: { list: async () => { reads++; return { data: { items: [{ id: "vid", status: { privacyStatus: "private", publishAt: null } }] } }; } } };
  await assert.rejects(
    () => assertPublishStuck({ videoId: "vid", expectPublishAt: "2026-12-24T16:00:00Z", youtube, attempts: 3, delayMs: 1 }),
    /schedule did not stick/
  );
  assert.equal(reads, 3);
});

test("a public video with no publishedAt is live, not a missed publish", async () => {
  // Sweep run #9 on 2027-01-01 called l2Uan0N1sNg a MISSED PUBLISH while privacyStatus was public
  // and the channel /videos tab showed it. A missing publishedAt is a gap in YouTube's field, not
  // evidence about the video.
  const past = new Date(Date.now() - 6 * 3600_000).toISOString();
  const r = await assertWentLive({ videoId: "vid", scheduledFor: past, youtube: fakeYoutube({ privacyStatus: "public", publishAt: null, publishedAt: null }) });
  assert.equal(r.live, true);
  assert.equal(r.pending, false);
});

test("inside the grace window the outcome is pending, and pending is not a miss", async () => {
  const future = new Date(Date.now() + 6 * 3600_000).toISOString();
  const r = await assertWentLive({ videoId: "vid", scheduledFor: future, youtube: fakeYoutube({ privacyStatus: "private", publishAt: future }) });
  assert.equal(r.live, false);
  assert.equal(r.pending, true);
  assert.match(r.reason, /not due yet/);
});

test("the sweep covers Shorts as well as long videos", async () => {
  const src = readFileSync(new URL("../scripts/status-sweep.js", import.meta.url), "utf8");
  assert.match(src, /short_video_id/, "the sweep must check the manifest short_video_id, not only video_id");
  assert.match(src, /NOT DUE YET/);
});

