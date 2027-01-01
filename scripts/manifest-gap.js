// A publish with no record (main, 2027-01-01).
//
// Why this exists: on 31 December the channel got a public video at 16:00:30Z (ktPaHkUBEtA) and
// videos-manifest-3.json was never updated - its newest channel 3 entry stayed at 24 December. The
// run that published it (run 51) failed later in the run and never reached the state commit, and
// the manifest append is deliberately best-effort, so nothing asked the record again.
//
// The sweep is the check that exists to find publishes, and it reads the manifest: a publish that
// never landed in the manifest is invisible to it. This module completes the input. It takes what
// the channel actually serves and the record the repository holds, and names the videos that are
// public at a publish slot with no entry behind them.
//
// Only a publish at a slot moment counts. A video published at another time - the repost lane, a
// Studio upload, the owner - is printed as outside the grid and does not fail the sweep: the
// pipeline publishes on the grid, so a public video on the grid with no record is a record gap,
// and one off the grid is a different route that the manifest was never meant to hold.
export const PUBLISH_SLOTS_UTC = ["16:00"];
export const SLOT_WINDOW_MINUTES = 15;

export function slotMinutes(hhmm) {
  const m = String(hhmm).match(/^(\d{1,2}):(\d{2})$/);
  if (!m) throw new Error(`publish slot ${JSON.stringify(hhmm)} is not HH:MM`);
  return Number(m[1]) * 60 + Number(m[2]);
}

// The publish moment in UTC minutes-of-day, or null when the timestamp is unreadable.
export function utcMinutes(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  const d = new Date(t);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

export function isPublishSlot(iso, { slots = PUBLISH_SLOTS_UTC, windowMinutes = SLOT_WINDOW_MINUTES } = {}) {
  const at = utcMinutes(iso);
  if (at === null) return false;
  return slots.some((s) => Math.abs(at - slotMinutes(s)) <= windowMinutes);
}

// Every id the record holds, videos and Shorts, so a Short's publish is not read as unrecorded.
export function knownIds(manifest) {
  const ids = new Set();
  for (const v of manifest?.videos || []) {
    if (v.video_id) ids.add(v.video_id);
    if (v.short_video_id) ids.add(v.short_video_id);
  }
  return ids;
}

export function newestManifestPublish(manifest) {
  let newest = null;
  for (const v of manifest?.videos || []) {
    if (!v.published_at) continue;
    const t = Date.parse(v.published_at);
    if (!Number.isFinite(t)) continue;
    if (newest === null || t > Date.parse(newest)) newest = v.published_at;
  }
  return newest;
}

/**
 * @param {Array}  input.channelVideos  [{id, privacyStatus, publishedAt}] as the channel serves them
 * @param {Object} input.manifest       the channel's manifest, as committed on main
 * @param {number} input.now            ms since epoch
 * @param {number} input.sinceMs        ignore anything published before this (the sweep window)
 * @param {string[]} input.slots        publish slots, HH:MM UTC
 * @param {number} input.windowMinutes  how far from a slot still counts as the slot
 * @returns {{gaps: Array, outsideSlots: Array, checked: number}}
 */
export function findRecordGaps({
  channelVideos,
  manifest,
  now = Date.now(),
  sinceMs = now - 3 * 86400_000,
  slots = PUBLISH_SLOTS_UTC,
  windowMinutes = SLOT_WINDOW_MINUTES,
} = {}) {
  const known = knownIds(manifest);
  const gaps = [];
  const outsideSlots = [];
  let checked = 0;
  for (const v of channelVideos || []) {
    if (!v?.id) continue;
    if (v.privacyStatus !== "public") continue; // a held or scheduled video is not a publish
    const at = v.publishedAt;
    const t = Date.parse(at);
    if (!Number.isFinite(t) || t < sinceMs || t > now) continue;
    checked += 1;
    if (known.has(v.id)) continue;
    const row = { id: v.id, publishedAt: at };
    if (isPublishSlot(at, { slots, windowMinutes })) gaps.push(row);
    else outsideSlots.push(row);
  }
  return { gaps, outsideSlots, checked };
}
