// Slot guard (2026-12-30): one publish moment, one video, per channel.
//
// The teaser has two ways to start: the GitHub schedule (a cron per slot) and the slot trigger
// outside GitHub, which dispatches the workflow when the schedule drops a slot. Both are correct
// on their own; together they can serve the same channel twice, and two videos on one channel at
// the same 16:00Z moment is worse than a wasted render. This module answers one question, before
// any render starts: has this channel's publish moment for today already been served, and by which
// run. It is a pure function so the answer can be tested without a runner, a token or a channel.

const PUBLISH_HOUR_UTC = 16;
const PUBLISH_MINUTE_UTC = 0;

/** The publish moment for the UTC day that `now` falls in, as `YYYY-MM-DDTHH:MM:SSZ`. */
export function slotPublishAt(now = new Date()) {
  const day = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), PUBLISH_HOUR_UTC, PUBLISH_MINUTE_UTC, 0)
  );
  return normalise(day.toISOString());
}

/**
 * Decide whether today's slot on this channel is already served.
 *
 * @param {object} input
 * @param {Array}  input.videos    entries from the channel's videos-manifest, as committed on main
 * @param {string} input.publishAt the publish moment to test, from slotPublishAt()
 * @param {object} [input.health]  automation-health/daily-channel-N.json, for naming the run
 * @returns {{served: boolean, videoId: string|null, runId: string|null, reason: string}}
 */
export function slotAlreadyServed({ videos, publishAt, health } = {}) {
  const wanted = normalise(publishAt);
  if (!wanted) throw new Error("slotAlreadyServed needs a publishAt");

  const list = Array.isArray(videos) ? videos : [];
  const hit = list.find((v) => v && normalise(v.published_at) === wanted);
  if (!hit) {
    return { served: false, videoId: null, runId: null, reason: `no video recorded for ${wanted}` };
  }

  const videoId = hit.video_id ? String(hit.video_id) : null;
  const healthVideoId =
    (health && health.captionTracks && health.captionTracks.videoId) || (health && health.videoId) || null;
  const runId = health && health.runId ? String(health.runId) : null;

  // The health record is written by the run that uploaded, so it names the serving run only when it
  // is about the same video. A manifest entry with no matching health record still closes the slot -
  // the video exists either way - but the log says plainly that no run is recorded against it.
  if (videoId && healthVideoId && videoId === String(healthVideoId) && runId) {
    return { served: true, videoId, runId, reason: `served by run ${runId} (video ${videoId})` };
  }
  return {
    served: true,
    videoId,
    runId: null,
    reason: `video ${videoId || "(unknown id)"} is recorded for this slot, with no run recorded against it`,
  };
}

/**
 * Decide whether the CHANNEL already has a video for this publish moment.
 *
 * The repo can be wrong in one direction that matters: a run whose state push failed leaves a video
 * on the channel and nothing on main. So the channel is asked directly, and when the two disagree
 * the channel wins - it is what actually publishes.
 *
 * @param {object} input
 * @param {Array}  input.videos    items from videos.list (part=status), as returned by the API
 * @param {string} input.publishAt the publish moment to test
 */
export function slotOnChannel({ videos, publishAt } = {}) {
  const wanted = normalise(publishAt);
  if (!wanted) throw new Error("slotOnChannel needs a publishAt");
  const list = Array.isArray(videos) ? videos : [];
  const hit = list.find((v) => v && v.status && normalise(v.status.publishAt) === wanted);
  if (!hit) {
    return { served: false, videoId: null, reason: `no video on the channel has publishAt ${wanted}` };
  }
  const privacy = hit.status && hit.status.privacyStatus ? hit.status.privacyStatus : "unknown";
  return {
    served: true,
    videoId: hit.id,
    reason: `channel video ${hit.id} has publishAt ${wanted} (${privacy})`,
  };
}

function normalise(value) {
  if (value === null || value === undefined) return "";
  const raw = String(value).trim();
  if (!raw) return "";
  const ms = Date.parse(raw);
  if (Number.isNaN(ms)) return raw;
  return new Date(ms).toISOString().replace(/\.000Z$/, "Z");
}
