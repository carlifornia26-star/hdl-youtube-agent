// Irreversible maintenance script: delete videos from a channel.
//
// Written for one case (main, 2026-12-24): oVPdhHwxwQ4, the countdown that went out as a "Top 10"
// with eight entries and three rank numbers in it. A broken video held private forever is a thing to
// trip over; deleting it is the clean end. Reuse the footage in a future build rather than treating
// the file as salvage.
//
// Deletion cannot be undone, so the guard is deliberately loud: CONFIRM must be exactly "delete",
// the ids must be listed explicitly, and a video that is already PUBLIC is refused - a public video
// has viewers and comments, and taking that away is a different decision from removing a private
// file. Every video is read before and after so the log proves what happened rather than asserting
// it.
//
// Env: YT_CLIENT_ID, YT_CLIENT_SECRET, YT_REFRESH_TOKEN, VIDEO_IDS, CONFIRM, LABEL.
import { google } from "googleapis";
import { markDeleted } from "./manifest-writeback.js";

async function main() {
  const label = process.env.LABEL || "?";
  const confirm = String(process.env.CONFIRM || "").trim();
  const ids = String(process.env.VIDEO_IDS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!ids.length) throw new Error("VIDEO_IDS is required - refusing to delete unspecified videos.");
  if (confirm !== "delete") {
    throw new Error(`CONFIRM must be exactly "delete" (got ${JSON.stringify(confirm)}) - refusing an irreversible action without it.`);
  }

  const oauth2 = new google.auth.OAuth2(process.env.YT_CLIENT_ID, process.env.YT_CLIENT_SECRET);
  oauth2.setCredentials({ refresh_token: process.env.YT_REFRESH_TOKEN });
  const youtube = google.youtube({ version: "v3", auth: oauth2 });

  for (const id of ids) {
    const before = await youtube.videos.list({ part: ["status", "snippet"], id: [id] });
    const item = (before.data.items || [])[0];
    if (!item) {
      console.log(`CHANNEL_CREDS=${label} ${id}: not visible to these credentials - skipping`);
      continue;
    }
    const st = item.status || {};
    console.log(
      `CHANNEL_CREDS=${label} ${id}: before privacy=${st.privacyStatus ?? "?"} publishAt=${st.publishAt ?? "none"} ` +
        `title=${JSON.stringify(item.snippet?.title ?? null)}`
    );
    if (st.privacyStatus === "public") {
      console.error(`CHANNEL_CREDS=${label} ${id}: PUBLIC - refusing to delete a video viewers can see`);
      process.exitCode = 1;
      continue;
    }
    await youtube.videos.delete({ id });
    const after = await youtube.videos.list({ part: ["status"], id: [id] });
    const gone = (after.data.items || []).length === 0;
    console.log(`CHANNEL_CREDS=${label} ${id}: after items=${(after.data.items || []).length} DELETED=${gone}`);
    if (!gone) {
      console.error(`CHANNEL_CREDS=${label} ${id}: DELETE FAILED - the video is still listed`);
      process.exitCode = 1;
      continue;
    }
    // Remove the entry (instinct, 2026-12-24): a deleted video left in the manifest is how
    // oVPdhHwxwQ4 kept a published_at after it no longer existed.
    try {
      const writeBack = await markDeleted({
        channel: label,
        videoId: id,
        reason: process.env.DELETE_REASON,
        runUrl: process.env.RUN_URL || null,
      });
      console.log(
        `CHANNEL_CREDS=${label} ${id}: manifest ${writeBack.found ? "entry removed" : "has no entry for this video"}`
      );
    } catch (e) {
      console.error(`CHANNEL_CREDS=${label} ${id}: manifest write-back FAILED (${e.message}) - the video is deleted, the record is not`);
      process.exitCode = 1;
    }
  }
}

main().catch((err) => {
  console.error("delete-video failed:", err.message);
  process.exit(1);
});
