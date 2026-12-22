// Append a music credit to an existing video's description, keeping every other word of it.
//
// Why this exists (main, 2026-12-22): the Cloud Palat trailer and its Short both carry "Life of
// Riley" by Kevin MacLeod, CC BY 4.0, with no attribution. The licence is free for commercial use,
// so the obligation is the credit and only the credit.
//
// videos.update replaces the WHOLE snippet, so this reads the current snippet and re-sends it with
// only the description changed - title, tags, category and language carried over untouched. It is
// idempotent: a video that already carries the line is reported and left alone. Every write is read
// back, because an update that returns success and changes nothing is a failure mode this channel
// has already met once (see docs/youtube-altered-content.md).
//
// Env: YT_CLIENT_ID, YT_CLIENT_SECRET, YT_REFRESH_TOKEN, VIDEO_IDS (comma separated), LABEL,
//      CREDIT_LINE (the exact line to append), WRITE=true to actually write.
import { google } from "googleapis";

async function main() {
  const label = process.env.LABEL || "?";
  const ids = String(process.env.VIDEO_IDS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!ids.length) throw new Error("VIDEO_IDS is required.");
  const credit = String(process.env.CREDIT_LINE || "").trim();
  if (!credit) throw new Error("CREDIT_LINE is required - refusing to write an empty credit.");
  const write = String(process.env.WRITE || "").toLowerCase() === "true";

  const oauth2 = new google.auth.OAuth2(process.env.YT_CLIENT_ID, process.env.YT_CLIENT_SECRET);
  oauth2.setCredentials({ refresh_token: process.env.YT_REFRESH_TOKEN });
  const youtube = google.youtube({ version: "v3", auth: oauth2 });

  for (const id of ids) {
    const before = await youtube.videos.list({ part: ["snippet"], id: [id] });
    const item = (before.data.items || [])[0];
    if (!item) {
      console.log(`CHANNEL_CREDS=${label} ${id}: not visible to these credentials - skipping`);
      continue;
    }
    const sn = item.snippet || {};
    const raw = String(sn.description || "");
    // Fix the glued sentence boundary while we are here (main, 2026-12-22): both trailer
    // descriptions read "...cloud-palat.pages.devBuilt by HDL Group...", a URL with the next
    // sentence run into it. That is a visible formatting error on a public post, so the script
    // inserts a blank line before "Built by HDL Group" wherever a non-space character precedes it.
    // Idempotent: text that already has whitespace there is left exactly as it is.
    const current = raw.replace(/(\S)(Built by HDL Group)/g, "$1\n\n$2");
    const spacingFixed = current !== raw;
    if (spacingFixed) console.log(`CHANNEL_CREDS=${label} ${id}: inserting a blank line before "Built by HDL Group" (${raw.length} -> ${current.length} chars)`);
    const already = current.includes(credit);
    console.log(`CHANNEL_CREDS=${label} ${id}: title=${JSON.stringify(sn.title)} description_chars=${current.length} credit_present=${already}`);
    if (already && !spacingFixed) {
      console.log(`CHANNEL_CREDS=${label} ${id}: credit already present and spacing already correct - nothing to write`);
    } else if (write) {
      // Only the description changes. Everything else in the snippet is carried over verbatim: an
      // update that drops tags or the category would be a silent edit to the video's metadata.
      const snippet = {
        title: sn.title,
        description: already ? current : `${current.replace(/\s+$/, "")}\n\n${credit}`,
        categoryId: sn.categoryId,
      };
      if (sn.tags) snippet.tags = sn.tags;
      if (sn.defaultLanguage) snippet.defaultLanguage = sn.defaultLanguage;
      if (sn.defaultAudioLanguage) snippet.defaultAudioLanguage = sn.defaultAudioLanguage;
      await youtube.videos.update({ part: ["snippet"], requestBody: { id, snippet } });
      console.log(`CHANNEL_CREDS=${label} ${id}: write sent (${current.length} -> ${snippet.description.length} chars)`);
    }

    const after = await youtube.videos.list({ part: ["snippet"], id: [id] });
    const a = (after.data.items || [])[0]?.snippet || {};
    const text = String(a.description || "");
    console.log(`CHANNEL_CREDS=${label} ${id}: credit_present_after=${text.includes(credit)} chars_after=${text.length}`);
    console.log(`CHANNEL_CREDS=${label} ${id}: FINAL_DESCRIPTION_BEGIN>>>${text}<<<FINAL_DESCRIPTION_END`);
    if (!text.includes(credit)) {
      console.error(`CHANNEL_CREDS=${label} ${id}: CREDIT NOT PRESENT after the write - the description did not change`);
      process.exitCode = 1;
    }
  }
}

main().catch((err) => {
  console.error("append-description-credit failed:", err.message);
  process.exit(1);
});
