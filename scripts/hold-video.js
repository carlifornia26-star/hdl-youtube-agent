// Maintenance script: take a scheduled video back to private-and-unscheduled, and prove it.
//
// Why this exists (main, 2026-12-22): the 812s countdown (JWH4gIeVMT4) was rendered before the
// seconds ceiling existed, narrated by a voice we had never measured. It was private with a
// publishAt set, so the schedule would have published it with nobody deciding to. Holding it is
// reversible; publishing it is not.
//
// It NEVER touches a public video: unpublishing something viewers can already see is a different,
// bigger decision and this script refuses it outright. It only ever moves private -> private with
// no publishAt, preserving every other status field, and then reads the status back to prove the
// schedule is gone rather than trusting the write.
//
// Env: YT_CLIENT_ID, YT_CLIENT_SECRET, YT_REFRESH_TOKEN, VIDEO_IDS (comma separated), LABEL.
import { google } from "googleapis";
import { markHeld } from "./manifest-writeback.js";

async function main() {
  const label = process.env.LABEL || "?";
  const ids = String(process.env.VIDEO_IDS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!ids.length) throw new Error("VIDEO_IDS is required - refusing to touch unspecified videos.");

  const oauth2 = new google.auth.OAuth2(process.env.YT_CLIENT_ID, process.env.YT_CLIENT_SECRET);
  oauth2.setCredentials({ refresh_token: process.env.YT_REFRESH_TOKEN });
  const youtube = google.youtube({ version: "v3", auth: oauth2 });

  // Write the hold back into the manifest (instinct, 2026-12-24). Without this the record still
  // says the video publishes at 16:00Z, and three weeks later that reads as a pipeline that
  // invented a publish. The reason is required: a hold with no reason is the same silence.
  async function writeBack(id) {
    try {
      const result = await markHeld({
        channel: label,
        videoId: id,
        reason: process.env.HOLD_REASON,
        runUrl: process.env.RUN_URL || null,
      });
      console.log(
        `CHANNEL_CREDS=${label} ${id}: manifest ${result.found ? "updated" : "has no entry for this video"}` +
          (result.found ? ` (published_at was ${result.previousPublishedAt ?? "already null"})` : "")
      );
    } catch (e) {
      console.error(`CHANNEL_CREDS=${label} ${id}: manifest write-back FAILED (${e.message}) - the video is held, the record is not`);
      process.exitCode = 1;
    }
  }

  for (const id of ids) {
    const before = await youtube.videos.list({ part: ["status", "snippet"], id: [id] });
    const item = (before.data.items || [])[0];
    if (!item) {
      console.log(`CHANNEL_CREDS=${label} ${id}: not visible to these credentials - skipping`);
      continue;
    }
    const st = item.status || {};
    console.log(
      `CHANNEL_CREDS=${label} ${id}: before privacy=${st.privacyStatus ?? "?"} publishAt=${st.publishAt ?? "none"} title=${JSON.stringify(item.snippet?.title ?? null)}`
    );
    if (st.privacyStatus === "public") {
      console.error(`CHANNEL_CREDS=${label} ${id}: already PUBLIC - refusing to unpublish a live video`);
      process.exitCode = 1;
      continue;
    }
    if (st.privacyStatus === "private" && !st.publishAt) {
      // Already held on YouTube - but the manifest may still claim a publish time, which is the
      // exact state that made three private videos read as phantom publishes. Fall through to the
      // write-back instead of returning early (instinct, 2026-12-24).
      console.log(`CHANNEL_CREDS=${label} ${id}: already private and unscheduled - nothing to change on YouTube, checking the record`);
      await writeBack(id);
      continue;
    }
    // Clearing the schedule: omitting publishAt does NOT do it (run 50946819097 and again 51044124053 -
    // the update returns success and the schedule stays). The documented way is to set it to null, so
    // this sends an explicit null. HOLD_UNTIL is the fallback for a video whose schedule still will
    // not clear: pushing publishAt far into the future at least stops it publishing today, and it is
    // reversible, which an accidental publish is not.
    const holdUntil = String(process.env.HOLD_UNTIL || "").trim();
    const status = {
      privacyStatus: "private",
      embeddable: st.embeddable ?? true,
      license: st.license ?? "youtube",
      publicStatsViewable: st.publicStatsViewable ?? true,
      selfDeclaredMadeForKids: st.selfDeclaredMadeForKids ?? false,
      publishAt: holdUntil || null,
    };
    if (holdUntil) console.log(`CHANNEL_CREDS=${label} ${id}: HOLD_UNTIL=${holdUntil} - pushing the schedule out instead of clearing it`);
    await youtube.videos.update({ part: ["status"], requestBody: { id, status } });

    const after = await youtube.videos.list({ part: ["status"], id: [id] });
    const a = (after.data.items || [])[0]?.status || {};
    const held = a.privacyStatus === "private" && !a.publishAt;
    console.log(`CHANNEL_CREDS=${label} ${id}: after privacy=${a.privacyStatus ?? "?"} publishAt=${a.publishAt ?? "none"} HELD=${held}`);
    if (!held) {
      console.error(`CHANNEL_CREDS=${label} ${id}: HOLD FAILED - the schedule is still set`);
      process.exitCode = 1;
      continue;
    }
    await writeBack(id);
  }
}

main().catch((err) => {
  console.error("hold-video failed:", err.message);
  process.exit(1);
});
