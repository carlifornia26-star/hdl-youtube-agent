// One-off maintenance: correct ONE video's title, and nothing else.
//
// Why this exists: a title shipped with stray brace characters around it. A full pipeline run
// would spend about 2,900 neurons to regenerate a video that already exists, when all that is
// needed is a single videos.update. This script therefore has no generation, no model call and no
// other side effect.
//
// Safety rules, in order:
//   1. Read the video's current snippet first.
//   2. Write ONLY if the current title exactly matches EXPECT_TITLE (the broken string). If it
//      does not match, the script does nothing and exits 0, so a second run can never overwrite a
//      title somebody has already fixed.
//   3. videos.update replaces the whole snippet, so the payload carries every existing snippet
//      field back verbatim with only the title changed. A partial write is how descriptions get
//      lost.
//   4. Read back afterwards and print before/after title plus the description length, so the log
//      itself proves nothing else moved.
//
// Env: YT_CLIENT_ID, YT_CLIENT_SECRET, YT_REFRESH_TOKEN (the owning channel's), VIDEO_ID,
//      EXPECT_TITLE, NEW_TITLE.
import { google } from "googleapis";

function fail(msg) {
  console.error(`FIX-TITLE FAILED: ${msg}`);
  process.exit(1);
}

function requireEnv(name) {
  const v = process.env[name];
  if (!v || !v.trim()) fail(`missing env ${name}`);
  return v;
}

async function main() {
  const videoId = requireEnv("VIDEO_ID").trim();
  const expectTitle = requireEnv("EXPECT_TITLE");
  const newTitle = requireEnv("NEW_TITLE");

  const oauth2 = new google.auth.OAuth2(process.env.YT_CLIENT_ID, process.env.YT_CLIENT_SECRET);
  oauth2.setCredentials({ refresh_token: process.env.YT_REFRESH_TOKEN });
  const youtube = google.youtube({ version: "v3", auth: oauth2 });

  const before = await youtube.videos.list({ part: ["snippet", "status"], id: [videoId] });
  const item = (before.data.items || [])[0];
  if (!item) fail(`video ${videoId} not found for this channel's credentials`);

  const snippet = item.snippet || {};
  const status = item.status || {};
  const beforeTitle = snippet.title || "";
  const beforeDescLen = (snippet.description || "").length;

  console.log(`VIDEO ID: ${videoId}`);
  console.log(`BEFORE TITLE: ${JSON.stringify(beforeTitle)}`);
  console.log(`BEFORE DESCRIPTION LENGTH: ${beforeDescLen}`);
  console.log(`BEFORE PRIVACY: ${status.privacyStatus}  PUBLISH AT: ${status.publishAt || "(none)"}`);

  if (beforeTitle !== expectTitle) {
    console.log(`SKIPPED: current title does not match the expected broken title.`);
    console.log(`EXPECTED: ${JSON.stringify(expectTitle)}`);
    console.log(`ACTUAL:   ${JSON.stringify(beforeTitle)}`);
    console.log(`Nothing was written.`);
    return;
  }

  // Every snippet field goes back unchanged except the title. Undefined values are omitted so the
  // request does not clear a field that was never set.
  const payload = {
    title: newTitle,
    description: snippet.description,
    categoryId: snippet.categoryId,
  };
  if (Array.isArray(snippet.tags)) payload.tags = snippet.tags;
  if (snippet.defaultLanguage) payload.defaultLanguage = snippet.defaultLanguage;
  if (snippet.defaultAudioLanguage) payload.defaultAudioLanguage = snippet.defaultAudioLanguage;

  const updated = await youtube.videos.update({
    part: ["snippet"],
    requestBody: { id: videoId, snippet: payload },
  });
  console.log(`UPDATE RESPONSE TITLE: ${JSON.stringify(updated.data?.snippet?.title ?? null)}`);

  // YouTube's own readback can lag the accepted update by a few seconds, so poll briefly instead of
  // declaring failure on the first stale response. The update call above already returned the new
  // title; this loop is what confirms it stuck.
  let a = null;
  let afterTitle = "";
  for (let attempt = 1; attempt <= 8; attempt++) {
    const after = await youtube.videos.list({ part: ["snippet", "status"], id: [videoId] });
    a = (after.data.items || [])[0];
    if (!a) fail("readback returned no video");
    afterTitle = a.snippet?.title || "";
    if (afterTitle === newTitle) break;
    console.log(`readback stale on attempt ${attempt}: ${JSON.stringify(afterTitle)}; retrying in 5s`);
    await new Promise((r) => setTimeout(r, 5000));
  }
  const afterDescLen = (a.snippet?.description || "").length;

  console.log(`AFTER TITLE: ${JSON.stringify(afterTitle)}`);
  console.log(`AFTER DESCRIPTION LENGTH: ${afterDescLen}`);
  console.log(`AFTER PRIVACY: ${a.status?.privacyStatus}  PUBLISH AT: ${a.status?.publishAt || "(none)"}`);

  if (afterTitle !== newTitle) fail(`readback title ${JSON.stringify(afterTitle)} is not the requested title`);
  if (afterDescLen !== beforeDescLen) fail(`description length changed from ${beforeDescLen} to ${afterDescLen}`);
  if (a.status?.privacyStatus !== status.privacyStatus) fail(`privacy changed from ${status.privacyStatus} to ${a.status?.privacyStatus}`);

  console.log("OK: title corrected, description and privacy unchanged.");
}

main().catch((err) => {
  const detail = err?.errors ? JSON.stringify(err.errors) : "";
  console.error(`FIX-TITLE FAILED: ${err.message} ${detail}`);
  process.exit(1);
});
