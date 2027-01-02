// Which channel's captions is this record about? (main, 2027-01-01)
//
// The fault: daily-video.yml built every channel's health record from captions-status.json, one
// shared file with no channel field, written by whichever run last did captions. So channel 2's
// health record carried channel 3's caption status for ktPaHkUBEtA, and channels 1 and 4 were right
// by coincidence rather than by design - the shared file happened to hold their own record when
// each was written. The green was luck, which is worse than a red.
//
// The rule this module keeps: a health record must be able to say "I did not look". A null caption
// block with a reason is visibly absent. Another channel's numbers filed under this one are not -
// they read exactly like a pass, which is how this sat unnoticed.
export function manifestIds(manifest) {
  const ids = new Set();
  for (const v of manifest?.videos || []) {
    if (v.video_id) ids.add(v.video_id);
    if (v.short_video_id) ids.add(v.short_video_id);
  }
  return ids;
}

/**
 * @param {object|null} input.record   captions-status.json as the run left it, or null
 * @param {string|number} input.channel the channel this health record is being written for
 * @param {object|null} input.manifest  this channel's manifest, for the no-channel-field case
 * @returns {{caption: object|null, reason: string}}
 */
export function attributeCaptionRecord({ record, channel, manifest } = {}) {
  if (!record) return { caption: null, reason: "no-record" };
  const mine = String(channel);
  const owner = record.channel === undefined || record.channel === null ? null : String(record.channel);
  // A writer that names its channel settles it outright, in both directions.
  if (owner !== null) {
    if (owner === mine) return { caption: record, reason: "own-run" };
    return { caption: null, reason: `other-channel:${owner}` };
  }
  // No channel field (older writers, and countdown-video.js until the repair lane hands it back):
  // attribute by the video, which the manifest can settle.
  const videoId = record.videoId || null;
  if (!videoId) return { caption: null, reason: "unattributable:no-video-id" };
  if (manifestIds(manifest).has(videoId)) return { caption: record, reason: "own-run-by-manifest" };
  return { caption: null, reason: `unattributable:${videoId}` };
}
