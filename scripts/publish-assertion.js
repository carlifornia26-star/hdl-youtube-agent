// Read the publish state back from YouTube and fail if it is not what we just recorded.
//
// Why this exists (main, 2026-12-24): on 22 December countdown run 17 reported success and commit
// 97c8dc1 wrote published_at 16:00Z for JWH4gIeVMT4. The video was private, had no publishAt and
// never went public. Every gate passed because every gate was checking our own call rather than
// the result. Until this exists, "published" in the manifest means only "we called the API".
//
// Two shapes, because the pipeline legitimately does two things:
//   scheduled  - the video is private with publishAt set. The assertion is that the schedule
//                actually stuck, which is precisely what failed on 22 December.
//   immediate  - the video is public and YouTube has stamped publishedAt.
// A scheduled video that has not reached its publish moment is NOT a failure; whether it went live
// on time is a later question, and assertWentLive answers it for the status sweep.
// Loaded lazily so this module (and its tests) do not need the whole YouTube client, and the
// googleapis dependency, just to check a status object.
async function defaultClient() {
  const { getYoutubeClient } = await import("./youtube.js");
  return getYoutubeClient();
}

function sameInstant(a, b, toleranceMs = 60_000) {
  if (!a || !b) return false;
  const ta = new Date(a).getTime();
  const tb = new Date(b).getTime();
  if (!Number.isFinite(ta) || !Number.isFinite(tb)) return false;
  return Math.abs(ta - tb) <= toleranceMs;
}

export async function readVideoState({ videoId, youtube = null }) {
  const yt = youtube || (await defaultClient());
  const res = await yt.videos.list({ part: ["status"], id: [videoId] });
  const item = (res.data.items || [])[0];
  if (!item) return { found: false, videoId };
  const st = item.status || {};
  return {
    found: true,
    videoId,
    privacyStatus: st.privacyStatus ?? null,
    publishAt: st.publishAt ?? null,
    publishedAt: st.publishedAt ?? null,
    uploadStatus: st.uploadStatus ?? null,
  };
}

// A caption record is a claim that a video exists (main, 2026-12-25). captions-status.json named
// oVPdhHwxwQ4 for two days after that video was deleted on 23 December, so anything reading the file
// saw a video that was not there. Cleaning the file up fixes one day; refusing to write the claim
// fixes the fault. Bounded re-read first, because a video uploaded seconds ago can take a moment to
// appear, then a loud refusal instead of a record nobody can trust.
export async function assertVideoExistsForRecord({
  videoId,
  youtube = null,
  attempts = 3,
  delayMs = 4000,
  wait = (ms) => new Promise((r) => setTimeout(r, ms)),
}) {
  let last = null;
  for (let attempt = 1; attempt <= Math.max(1, attempts); attempt += 1) {
    last = await readVideoState({ videoId, youtube });
    if (last.found) return last;
    if (attempt < attempts) await wait(delayMs);
  }
  throw new Error(
    `Refusing to write a caption record for ${videoId}: YouTube returns no such video after ${attempts} reads ` +
      `(deleted, or never uploaded). A record naming a missing video is worse than no record.`
  );
}

// Called immediately after publishVideo(). Throws when the state YouTube reports disagrees with
// what we are about to record, so the run fails instead of writing a publish that did not happen.
export async function assertPublishStuck({
  videoId,
  expectPublishAt = null,
  youtube = null,
  attempts = 6,
  delayMs = 6000,
  wait = (ms) => new Promise((r) => setTimeout(r, ms)),
}) {
  // Bounded re-read (main, 2026-12-24): YouTube can take a moment to reflect a schedule it has
  // just accepted, and a false alarm on a run that would have been fine is not acceptable either.
  // Poll a few times over about thirty seconds and only fail if it is still wrong. The check itself
  // is not negotiable - the retry is for latency, never for a state that stays wrong.
  let lastError = null;
  for (let attempt = 1; attempt <= Math.max(1, attempts); attempt++) {
    try {
      return await assertPublishStuckOnce({ videoId, expectPublishAt, youtube });
    } catch (e) {
      lastError = e;
      if (attempt < attempts) {
        console.warn(`Publish assertion attempt ${attempt}/${attempts} not satisfied yet (${e.message}); re-reading in ${delayMs}ms`);
        await wait(delayMs);
      }
    }
  }
  throw lastError;
}

async function assertPublishStuckOnce({ videoId, expectPublishAt = null, youtube = null }) {
  const state = await readVideoState({ videoId, youtube });
  if (!state.found) {
    throw new Error(`Publish assertion failed: ${videoId} is not visible to these credentials after upload.`);
  }
  if (expectPublishAt) {
    if (state.privacyStatus === "public") {
      // Published early is not the failure this asserts against, but it is not what we asked for
      // either, so say so loudly and let the caller decide.
      console.warn(`Publish assertion: ${videoId} is already PUBLIC although ${expectPublishAt} was requested.`);
      return { ...state, outcome: "public-early" };
    }
    if (state.privacyStatus !== "private" || !state.publishAt) {
      throw new Error(
        `Publish assertion failed: ${videoId} should be private with publishAt ${expectPublishAt}, but YouTube reports ` +
          `privacy=${state.privacyStatus ?? "?"} publishAt=${state.publishAt ?? "none"}. The schedule did not stick; ` +
          `refusing to record a publish that will not happen.`
      );
    }
    if (!sameInstant(state.publishAt, expectPublishAt)) {
      throw new Error(
        `Publish assertion failed: ${videoId} is scheduled for ${state.publishAt} but ${expectPublishAt} was recorded. ` +
          `A record that disagrees with YouTube makes the next run's collision check wrong.`
      );
    }
    return { ...state, outcome: "scheduled" };
  }
  if (state.privacyStatus !== "public" || !state.publishedAt) {
    throw new Error(
      `Publish assertion failed: ${videoId} should be public with a publishedAt, but YouTube reports ` +
        `privacy=${state.privacyStatus ?? "?"} publishedAt=${state.publishedAt ?? "none"}.`
    );
  }
  return { ...state, outcome: "public" };
}

// For the status sweep: a video we recorded as publishing at <at> should be public by now.
export async function assertWentLive({ videoId, scheduledFor, graceMinutes = 90, youtube = null }) {
  const state = await readVideoState({ videoId, youtube });
  if (!state.found) return { ...state, live: false, pending: false, reason: "not visible to these credentials" };
  // public is public (main, 2027-01-01). A public video whose publishedAt is missing is a gap in
  // YouTube's own field, not evidence that it never published: sweep run #9 called l2Uan0N1sNg a
  // MISSED PUBLISH while privacyStatus was "public", and the watch page and the channel's /videos
  // tab both showed it. Requiring publishedAt made the check red on a video that was live.
  if (state.privacyStatus === "public") return { ...state, live: true, pending: false };
  const due = new Date(scheduledFor).getTime() + graceMinutes * 60_000;
  if (Number.isFinite(due) && Date.now() < due) {
    // Not due yet is its own outcome, not a failure (main, 2027-01-01). Inside the grace window the
    // sweep cannot know anything about this video, so it says how and passes. Treating it as a miss
    // is why the sweep was red on 7 of 8 runs since 25 December, which hid every real miss.
    return { ...state, live: false, pending: true, reason: `not due yet (${scheduledFor} + ${graceMinutes}m)` };
  }
  return {
    ...state,
    live: false,
    pending: false,
    reason: `should have published at ${scheduledFor} and did not (privacy=${state.privacyStatus ?? "?"}, publishAt=${state.publishAt ?? "none"})`,
  };
}
