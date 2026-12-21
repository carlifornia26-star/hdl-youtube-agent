// Read-only hygiene pass: page through one channel's uploads and report every title that carries a
// template artefact - a brace, a JavaScript value ("null", "undefined"), "[object ...]", or an empty
// title. Writes nothing; fixes nothing. The owner authorises repairs separately.
//
// Why it exists: a public title reading "}Traditional Pet Care Methods Meet Modern Best Practices{"
// sat on a channel for a fortnight. The last-12 check that found it cannot see older uploads.
//
// Env: YT_CLIENT_ID, YT_CLIENT_SECRET, YT_REFRESH_TOKEN, LABEL, MAX_VIDEOS (optional safety cap).
import { google } from "googleapis";

// Case-SENSITIVE on purpose: with /i, "NaN" matches the "nan" inside "finance" and "Binance", which
// turned the first run of this audit into a list of innocent titles. JavaScript prints these values
// in exactly this casing, so exact casing is also the more precise test.
const ARTEFACT = /[{}]|\[object |\$\{|\bnull\b|\bundefined\b|\bNaN\b|%s|%d/;

async function main() {
  const label = process.env.LABEL || "?";
  const cap = Number(process.env.MAX_VIDEOS || 2000);
  const oauth2 = new google.auth.OAuth2(process.env.YT_CLIENT_ID, process.env.YT_CLIENT_SECRET);
  oauth2.setCredentials({ refresh_token: process.env.YT_REFRESH_TOKEN });
  const youtube = google.youtube({ version: "v3", auth: oauth2 });

  const ch = await youtube.channels.list({ part: ["snippet", "contentDetails"], mine: true });
  const item = (ch.data.items || [])[0];
  if (!item) {
    console.log(`AUDIT_CHANNEL=${label} NO_CHANNEL_FOR_THESE_CREDENTIALS`);
    return;
  }
  const uploads = item.contentDetails?.relatedPlaylists?.uploads;
  console.log(`AUDIT_CHANNEL=${label} NAME=${JSON.stringify(item.snippet?.title)}`);

  const ids = [];
  let pageToken = undefined;
  let pages = 0;
  do {
    const page = await youtube.playlistItems.list({
      part: ["contentDetails"],
      playlistId: uploads,
      maxResults: 50,
      pageToken,
    });
    pages++;
    for (const it of page.data.items || []) {
      const id = it.contentDetails?.videoId;
      if (id) ids.push(id);
    }
    pageToken = page.data.nextPageToken || undefined;
  } while (pageToken && ids.length < cap);
  console.log(`AUDIT_CHANNEL=${label} UPLOADS=${ids.length} PAGES=${pages}`);

  let scanned = 0;
  let artefacts = 0;
  for (let i = 0; i < ids.length; i += 50) {
    const batch = ids.slice(i, i + 50);
    const res = await youtube.videos.list({
      part: ["snippet", "status", "statistics"],
      id: batch,
      maxResults: 50,
    });
    for (const v of res.data.items || []) {
      scanned++;
      const title = v.snippet?.title ?? "";
      if (!ARTEFACT.test(title) && title.trim()) continue;
      artefacts++;
      console.log(
        `ARTEFACT_CHANNEL=${label} ` +
          JSON.stringify({
            id: v.id,
            title,
            privacy: v.status?.privacyStatus ?? null,
            publishedAt: v.snippet?.publishedAt ?? null,
            views: v.statistics?.viewCount ?? null,
          })
      );
    }
  }
  console.log(`AUDIT_CHANNEL=${label} SCANNED=${scanned} ARTEFACTS=${artefacts}`);
}

main().catch((err) => {
  console.error(`AUDIT_FAILED (${process.env.LABEL || "?"}): ${err?.message || err}`);
});
