// What we persist must be what YouTube actually holds, the long and its Short must share one slot,
// and the next run's collision check must read those persisted schedules - including the countdown
// crossing midnight and a teaser rolled forward past its slot.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { publishVideo, MIN_PUBLISH_LEAD_MS } from "../scripts/youtube.js";
import { computeScheduledPublishAt } from "../scripts/countdown-video.js";

process.env.PUBLISH_HOUR_UTC = "16";
process.env.PUBLISH_MINUTE_UTC = "0";
delete process.env.DRY_RUN_PRIVATE;

const now = new Date();
const todaySlot = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 16, 0, 0);
const DAY = 24 * 60 * 60 * 1000;
const iso = (ms) => new Date(ms).toISOString();

function fakeYoutube(sent) {
  const state = new Map();
  return {
    videos: {
      list: async ({ id }) => {
        const p = state.get(id[0]);
        return { data: { items: [{ status: p ? { privacyStatus: "private", publishAt: p } : { privacyStatus: "private" } }] } };
      },
      update: async ({ requestBody }) => {
        const p = requestBody.status.publishAt || null;
        sent.push({ id: requestBody.id, publishAt: p });
        state.set(requestBody.id, p);
        return {};
      },
    },
  };
}

test("publishVideo returns the target YouTube confirmed, not the one it was handed", async () => {
  const sent = [];
  const handed = iso(Date.now() - 5 * 60 * 1000);
  const r = await publishVideo({ videoId: "long", publishAt: handed, youtubeClient: fakeYoutube(sent) });
  assert.equal(r.scheduled, true);
  assert.equal(r.confirmed, true);
  assert.equal(r.publishAt, sent[0].publishAt);
  assert.notEqual(r.publishAt, handed);
});

test("a locked pair lands on one slot, or neither is placed", async () => {
  const target = iso(todaySlot + DAY);
  const sent = [];
  const yt = fakeYoutube(sent);
  const long = await publishVideo({ videoId: "long", publishAt: target, claimedSlots: [], lockPublishAt: true, youtubeClient: yt });
  const short = await publishVideo({ videoId: "short", publishAt: long.publishAt, claimedSlots: [], lockPublishAt: true, youtubeClient: yt });
  assert.deepEqual(sent.map((s) => s.publishAt), [target, target]);
  assert.equal(short.publishAt, long.publishAt);

  // A locked slot that is inside the lead time is refused for both, and nothing is written.
  const sent2 = [];
  const bad = iso(Date.now() + 2 * 60 * 1000);
  await assert.rejects(publishVideo({ videoId: "long", publishAt: bad, lockPublishAt: true, youtubeClient: fakeYoutube(sent2) }), /stays private/);
  assert.equal(sent2.length, 0);
  assert.ok(MIN_PUBLISH_LEAD_MS === 10 * 60 * 1000);
});

test("collision check reads persisted schedules, countdown state and manifest alike", () => {
  // A LATE RUN PUBLISHES SOON (main, 2026-12-31): a missed slot no longer stages a countdown a day
  // late, so the collision that matters is today's, not tomorrow's.
  const todayClaim = iso(todaySlot + 60 * 1000);
  const countdownState = [{ videoId: "v1", publishAt: todayClaim }];
  assert.equal(
    computeScheduledPublishAt(todaySlot + 60 * 1000, countdownState.map((v) => v.publishAt)),
    iso(todaySlot + DAY)
  );
  const manifest = [{ video_id: "v2", published_at: todayClaim }];
  assert.equal(
    computeScheduledPublishAt(todaySlot + 60 * 1000, manifest.map((v) => v.published_at)),
    iso(todaySlot + DAY)
  );
});

test("a countdown that misses its slot stages to the next fixed slot, never minutes later", () => {
  // The eleven-minute override that published a late run the same evening was withdrawn on
  // 2026-12-31, the same day it was added: the publish hour is moving to a morning slot, and with
  // the override in place every evening run would see a morning target already passed and publish
  // at midnight on the night it ran. A missed slot stages to the next fixed slot again.
  const late = computeScheduledPublishAt(todaySlot + 90 * 60 * 1000, []);
  assert.equal(late, iso(todaySlot + DAY));
  assert.ok(Date.parse(late) > todaySlot + 90 * 60 * 1000 + 15 * 60 * 1000, "not minutes after the run");
});

test("countdown run that crosses midnight does not double up the next day", () => {
  // Slot was 18:00Z on day N, the run finished 00:20Z on day N+1: today's 16:00 is still ahead, but
  // day N's video was already staged there, so it moves on.
  const crossingNow = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 20, 0);
  assert.equal(computeScheduledPublishAt(crossingNow, []), iso(todaySlot));
  assert.equal(computeScheduledPublishAt(crossingNow, [iso(todaySlot)]), iso(todaySlot + DAY));
});

test("a run past its slot with today already held takes the next free day", () => {
  // The anti-double-up rule still wins: today's slot holds a video, so the run stages to tomorrow.
  const rolledNow = todaySlot + 90 * 60 * 1000;
  assert.equal(computeScheduledPublishAt(rolledNow, [iso(rolledNow - 60 * 1000)]), iso(todaySlot + DAY));
});

test("both pipelines persist the confirmed value and lock the pair", () => {
  const gen = readFileSync(new URL("../scripts/generate-video.js", import.meta.url), "utf8");
  const cnt = readFileSync(new URL("../scripts/countdown-video.js", import.meta.url), "utf8");
  assert.match(gen, /published_at: confirmedPublishAt,/);
  assert.match(gen, /lockPublishAt: Boolean\(confirmedPublishAt \|\| pairTarget\)/);
  assert.match(gen, /const longResult = await publishVideo\(/);
  assert.doesNotMatch(gen, /published_at: new Date\(\)\.toISOString\(\)/);
  assert.match(cnt, /published_at: confirmedPublishAt,/);
  assert.match(cnt, /publishAt: confirmedPublishAt, shows:/);
  assert.doesNotMatch(cnt, /publishAt \|\| new Date\(\)\.toISOString\(\)/);
});
