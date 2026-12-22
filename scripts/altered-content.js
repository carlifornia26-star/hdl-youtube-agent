// Read and set YouTube's "altered or synthetic content" disclosure on specific videos.
//
// Why this exists (main, 2026-12-22): the Cloud Palat trailer was assembled with AI-assisted tools.
// The footage is real product screens and real food photography, so nothing in it is synthetic, but
// the owner's standing instruction (18 Dec) is to disclose altered content on YouTube and use the AI
// toggle on TikTok. Being over-inclusive costs nothing here; being under-inclusive risks a strike.
//
// The field is status.containsSyntheticMedia. It is not in the googleapis 140 type definitions, so
// this script sends it through the request body and then READS THE STATUS BACK: if the API silently
// ignores an unknown field, the read-back is what proves it, not the write's exit code.
//
// Env: YT_CLIENT_ID, YT_CLIENT_SECRET, YT_REFRESH_TOKEN, VIDEO_IDS (comma separated), LABEL,
//      SET_DISCLOSURE=true to actually write (otherwise read-only).
import { google } from "googleapis";

function authClient() {
  const oauth2 = new google.auth.OAuth2(process.env.YT_CLIENT_ID, process.env.YT_CLIENT_SECRET);
  oauth2.setCredentials({ refresh_token: process.env.YT_REFRESH_TOKEN });
  return oauth2;
}

async function main() {
  const label = process.env.LABEL || "?";
  const ids = String(process.env.VIDEO_IDS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!ids.length) throw new Error("VIDEO_IDS is required - refusing to touch unspecified videos.");
  const shouldSet = String(process.env.SET_DISCLOSURE || "").toLowerCase() === "true";

  const youtube = google.youtube({ version: "v3", auth: authClient() });

  for (const id of ids) {
    const before = await youtube.videos.list({ part: ["status", "snippet"], id: [id] });
    const item = (before.data.items || [])[0];
    if (!item) {
      console.log(`CHANNEL_CREDS=${label} ${id}: not visible to these credentials - skipping`);
      continue;
    }
    const st = item.status || {};
    const known = "containsSyntheticMedia" in st;
    console.log(
      `CHANNEL_CREDS=${label} ${id}: title=${JSON.stringify(item.snippet?.title ?? null)} privacy=${st.privacyStatus ?? "?"} ` +
        `publishAt=${st.publishAt ?? "none"} containsSyntheticMedia=${known ? JSON.stringify(st.containsSyntheticMedia) : "FIELD_ABSENT"}`
    );

    if (!shouldSet) continue;
    if (st.containsSyntheticMedia === true) {
      console.log(`CHANNEL_CREDS=${label} ${id}: already disclosed - nothing to write`);
      continue;
    }
    // Carry every existing status field over: videos.update replaces the whole status object, and a
    // partial one would reset the audience declaration, embedding or licensing.
    const status = {
      privacyStatus: st.privacyStatus ?? "private",
      embeddable: st.embeddable ?? true,
      license: st.license ?? "youtube",
      publicStatsViewable: st.publicStatsViewable ?? true,
      selfDeclaredMadeForKids: st.selfDeclaredMadeForKids ?? false,
      containsSyntheticMedia: true,
    };
    if (st.publishAt) status.publishAt = st.publishAt;
    await youtube.videos.update({ part: ["status"], requestBody: { id, status } });

    const after = await youtube.videos.list({ part: ["status"], id: [id] });
    const a = (after.data.items || [])[0]?.status || {};
    const set = a.containsSyntheticMedia === true;
    console.log(
      `CHANNEL_CREDS=${label} ${id}: after containsSyntheticMedia=${"containsSyntheticMedia" in a ? JSON.stringify(a.containsSyntheticMedia) : "FIELD_ABSENT"} ` +
        `privacy=${a.privacyStatus ?? "?"} publishAt=${a.publishAt ?? "none"} DISCLOSED=${set}`
    );
    if (!set) {
      console.error(
        `CHANNEL_CREDS=${label} ${id}: DISCLOSURE NOT SET - the API accepted the request but the field did not change. ` +
          `Set it in Studio (video details, Show more, Altered content).`
      );
      process.exitCode = 1;
    }
  }
}

main().catch((err) => {
  console.error("altered-content failed:", err.message);
  process.exit(1);
});
