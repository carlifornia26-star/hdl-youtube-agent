// Offline test for the publish assertion (main, 2026-12-24).
//
// The case that matters is the 22 December one: countdown run 17 recorded published_at 16:00Z for
// JWH4gIeVMT4, and YouTube had it private with no publishAt. Every gate passed because every gate
// checked our own call. These tests pin the rule that the record must match what YouTube reports.
import { test } from "node:test";
import assert from "node:assert/strict";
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
  const r = await assertPublishStuck({ videoId: "vid", expectPublishAt: "2026-12-24T16:00:00Z", youtube });
  assert.equal(r.outcome, "scheduled");
});

test("the 22 December case fails: private with no publishAt is not a scheduled publish", async () => {
  const youtube = fakeYoutube({ privacyStatus: "private", publishAt: null });
  await assert.rejects(
    () => assertPublishStuck({ videoId: "JWH4gIeVMT4", expectPublishAt: "2026-12-22T16:00:00Z", youtube }),
    /schedule did not stick/
  );
});

test("a schedule that landed at a different time fails", async () => {
  const youtube = fakeYoutube({ privacyStatus: "private", publishAt: "2026-12-24T18:00:00Z" });
  await assert.rejects(
    () => assertPublishStuck({ videoId: "vid", expectPublishAt: "2026-12-24T16:00:00Z", youtube }),
    /scheduled for/
  );
});

test("an immediate publish must be public with a publishedAt", async () => {
  const ok = await assertPublishStuck({
    videoId: "vid",
    youtube: fakeYoutube({ privacyStatus: "public", publishedAt: "2026-12-24T16:00:05Z" }),
  });
  assert.equal(ok.outcome, "public");

  await assert.rejects(
    () => assertPublishStuck({ videoId: "vid", youtube: fakeYoutube({ privacyStatus: "private", publishedAt: null }) }),
    /should be public/
  );
});

test("a video the credentials cannot see is a failure, not a pass", async () => {
  await assert.rejects(() => assertPublishStuck({ videoId: "vid", youtube: fakeYoutube(null) }), /not visible/);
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
