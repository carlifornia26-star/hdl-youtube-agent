// Proves the write path can never send a past publishAt: a past timestamp makes YouTube publish
// immediately, so the target is re-checked at the moment of every write and every retry, and a slot
// inside the ten-minute lead time is skipped for the next one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { nextSafePublishTarget, revalidatePublishAt, publishVideo, MIN_PUBLISH_LEAD_MS } from "../scripts/youtube.js";

process.env.PUBLISH_HOUR_UTC = "16";
process.env.PUBLISH_MINUTE_UTC = "0";
delete process.env.DRY_RUN_PRIVATE;

const now = new Date();
const todaySlot = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 16, 0, 0);
const DAY = 24 * 60 * 60 * 1000;
const iso = (ms) => new Date(ms).toISOString();

function fakeYoutube(sent, { failFirstUpdate = false } = {}) {
  let current = null;
  let updates = 0;
  return {
    videos: {
      list: async () => ({ data: { items: [{ status: current ? { privacyStatus: "private", publishAt: current } : { privacyStatus: "private" } }] } }),
      update: async ({ requestBody }) => {
        updates++;
        if (failFirstUpdate && updates === 1) {
          const e = new Error("Precondition check failed");
          e.response = { status: 400, data: { error: { errors: [{ reason: "failedPrecondition" }] } } };
          throw e;
        }
        sent.push(requestBody.status.publishAt || null);
        current = requestBody.status.publishAt || null;
        return {};
      },
    },
  };
}

test("a slot inside the ten-minute lead time is skipped for the next one", () => {
  assert.equal(MIN_PUBLISH_LEAD_MS, 10 * 60 * 1000);
  assert.equal(nextSafePublishTarget(todaySlot - 5 * 60 * 1000), iso(todaySlot + DAY));
  assert.equal(nextSafePublishTarget(todaySlot - 9 * 60 * 1000), iso(todaySlot + DAY));
  assert.equal(nextSafePublishTarget(todaySlot - 11 * 60 * 1000), iso(todaySlot));
});

test("revalidate moves a past or near-past target forward, never keeps it", () => {
  const past = iso(Date.now() - 60 * 1000);
  const fresh = revalidatePublishAt(past);
  assert.ok(Date.parse(fresh) - Date.now() >= MIN_PUBLISH_LEAD_MS, `${fresh} must be at least the lead time ahead`);
  const near = iso(Date.now() + 2 * 60 * 1000);
  assert.ok(Date.parse(revalidatePublishAt(near)) - Date.now() >= MIN_PUBLISH_LEAD_MS);
  // a claimed slot is skipped too
  const claimedNext = nextSafePublishTarget(Date.now());
  assert.notEqual(revalidatePublishAt(past, Date.now(), [claimedNext]), claimedNext);
});

test("publishVideo sends a future timestamp even when handed a past one", async () => {
  const sent = [];
  await publishVideo({ videoId: "vid1", publishAt: iso(Date.now() - 5 * 60 * 1000), youtubeClient: fakeYoutube(sent) });
  assert.equal(sent.length, 1);
  assert.ok(Date.parse(sent[0]) - Date.now() >= MIN_PUBLISH_LEAD_MS, `sent ${sent[0]}`);
  assert.equal(new Date(sent[0]).getUTCHours(), 16);
});

test("publishVideo skips a slot that is only minutes away", async () => {
  const sent = [];
  const nineMin = iso(Date.now() + 9 * 60 * 1000);
  await publishVideo({ videoId: "vid2", publishAt: nineMin, youtubeClient: fakeYoutube(sent) });
  assert.equal(sent.length, 1);
  assert.notEqual(sent[0], nineMin);
  assert.ok(Date.parse(sent[0]) - Date.now() >= MIN_PUBLISH_LEAD_MS);
});

test("a retried write still carries a safe timestamp", async () => {
  const sent = [];
  await publishVideo({ videoId: "vid3", publishAt: iso(Date.now() + 3 * 60 * 1000), youtubeClient: fakeYoutube(sent, { failFirstUpdate: true }) });
  assert.equal(sent.length, 1);
  for (const s of sent) assert.ok(Date.parse(s) - Date.now() >= MIN_PUBLISH_LEAD_MS, `sent ${s}`);
});

test("with no fixed slot configured it stays private instead of publishing now", async () => {
  const hour = process.env.PUBLISH_HOUR_UTC;
  delete process.env.PUBLISH_HOUR_UTC;
  const sent = [];
  try {
    await assert.rejects(
      publishVideo({ videoId: "vid4", publishAt: iso(Date.now() - 1000), youtubeClient: fakeYoutube(sent) }),
      /leaving vid4 private/
    );
    assert.equal(sent.length, 0);
  } finally {
    process.env.PUBLISH_HOUR_UTC = hour;
  }
});

test("every upload path is wired to the safe target", () => {
  const yt = readFileSync(new URL("../scripts/youtube.js", import.meta.url), "utf8");
  const gen = readFileSync(new URL("../scripts/generate-video.js", import.meta.url), "utf8");
  const cnt = readFileSync(new URL("../scripts/countdown-video.js", import.meta.url), "utf8");
  const repair = readFileSync(new URL("../scripts/fix-private-videos.js", import.meta.url), "utf8");
  // re-checked at the top of publishVideo and again before every write
  assert.equal((yt.match(/revalidatePublishAt\([a-zA-Z]+, Date\.now\(\), claimedSlots\)/g) || []).length, 2);
  // insert-time scheduling only when the slot is at least the lead time ahead
  assert.match(yt, /getTime\(\) - Date\.now\(\) >= MIN_PUBLISH_LEAD_MS \? \{ publishAt \}/);
  // long + Short both pass the claimed slots
  assert.equal((gen.match(/claimedSlots: claimedPublishSlots/g) || []).length, 2);
  assert.match(cnt, /claimedSlots: claimedPublishSlots/);
  // repair path uses the same lead-time rule and rejects a near-past PUBLISH_AT
  assert.match(repair, /nextSafePublishTarget\(Date\.now\(\), \[\]\)/);
  assert.match(repair, /MIN_PUBLISH_LEAD_MS/);
});
