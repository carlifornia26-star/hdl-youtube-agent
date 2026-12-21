// Read-only: print the authoritative status of videos the given channel credentials can see.
//
// Why this exists: privacy states read through a signed-in browser are owner-visible only, so a
// page that renders proves nothing about whether a viewer can find the video. This asks the API
// directly and prints one JSON line per video it can see; a video that does not appear under any
// credential set is not visible to any of them.
//
// No writes, no model calls, no other side effects.
// Env: YT_CLIENT_ID, YT_CLIENT_SECRET, YT_REFRESH_TOKEN, VIDEO_IDS (comma separated), LABEL.
import { google } from "googleapis";

async function main() {
  const label = process.env.LABEL || "?";
  const raw = String(process.env.VIDEO_IDS || "").trim();
  let ids = raw && raw !== "ALL" ? raw.split(",").map((s) => s.trim()).filter(Boolean) : [];
  const oauth2 = new google.auth.OAuth2(process.env.YT_CLIENT_ID, process.env.YT_CLIENT_SECRET);
  oauth2.setCredentials({ refresh_token: process.env.YT_REFRESH_TOKEN });
  const youtube = google.youtube({ version: "v3", auth: oauth2 });
  // "ALL" (or nothing) lists the credentials' own channel's recent uploads, so a video whose id
  // nobody recorded can still be found and asked about. Read-only, same as everything else here.
  if (!ids.length) {
    const ch = await youtube.channels.list({ part: ["snippet", "contentDetails"], mine: true });
    const item = (ch.data.items || [])[0];
    if (!item) {
      console.log(`CHANNEL_CREDS=${label} NO_CHANNEL_FOR_THESE_CREDENTIALS`);
      return;
    }
    const uploads = item.contentDetails?.relatedPlaylists?.uploads;
    const pl = await youtube.playlistItems.list({ part: ["contentDetails"], playlistId: uploads, maxResults: 12 });
    ids = (pl.data.items || []).map((i) => i.contentDetails?.videoId).filter(Boolean);
    console.log(`CHANNEL_CREDS=${label} CHANNEL=${JSON.stringify(item.snippet?.title)} RECENT_UPLOADS=${ids.length}`);
  }
  if (!ids.length) {
    console.log(`CHANNEL_CREDS=${label} NO_IDS`);
    return;
  }
  const res = await youtube.videos.list({
    part: ["snippet", "status", "statistics", "contentDetails"],
    id: ids,
  });
  const items = res.data.items || [];
  console.log(`CHANNEL_CREDS=${label} FOUND=${items.length}/${ids.length}`);
  for (const v of items) {
    console.log(
      JSON.stringify({
        creds: label,
        id: v.id,
        title: v.snippet?.title ?? null,
        privacy: v.status?.privacyStatus ?? null,
        publishAt: v.status?.publishAt ?? null,
        publishedAt: v.snippet?.publishedAt ?? null,
        views: v.statistics?.viewCount ?? null,
        duration: v.contentDetails?.duration ?? null,
        uploadStatus: v.status?.uploadStatus ?? null,
      })
    );
  }
  const seen = new Set(items.map((v) => v.id));
  const missing = ids.filter((id) => !seen.has(id));
  if (missing.length) console.log(`NOT_VISIBLE_TO_${label}=${missing.join(",")}`);
}

main().catch((err) => {
  // A permission error is a finding, not a crash: report it and let the next credential set run.
  console.error(`STATUS_READ_FAILED (${process.env.LABEL || "?"}): ${err?.message || err}`);
});
