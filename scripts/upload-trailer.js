// One-off: upload a finished render to a channel with that channel's credentials.
//
// Why it exists: the trailer is a finished render made outside the pipeline, and the only thing that
// can publish to @Highdefinitionlearning is the channel-1 credential set, which lives in Actions
// secrets. The daily pipeline cannot carry an arbitrary file, so this takes a local path and uploads
// it, printing the video id and URL.
//
// It does not generate, render, trim or otherwise modify the file. It sets a title, a description, a
// category and a privacy status, and nothing else.
//
// Env: YT_CLIENT_ID, YT_CLIENT_SECRET, YT_REFRESH_TOKEN, VIDEO_PATH, TITLE, DESCRIPTION, PRIVACY
//      (default public), CATEGORY_ID (default 28), TAGS (comma separated, optional), MADE_FOR_KIDS
//      (default false).
import fs from "node:fs";
import { google } from "googleapis";
// The same fail-closed format check the teaser and countdown paths run through uploadVideo
// (main, 2026-12-22). This path used to call videos.insert with no probe at all, which is how a
// 30 fps master could publish against the owner's standing rule of 1080p at 60 fps or above
// (2026-11-25). One implementation, imported rather than re-written, so the two cannot drift.
import { ensureOutputQuality } from "./render.js";

function requireEnv(name) {
  const v = process.env[name];
  if (!v || !String(v).trim()) {
    console.error(`UPLOAD FAILED: missing env ${name}`);
    process.exit(1);
  }
  return String(v).trim();
}

async function main() {
  const videoPath = requireEnv("VIDEO_PATH");
  const title = requireEnv("TITLE");
  const description = process.env.DESCRIPTION || "";
  const privacy = (process.env.PRIVACY || "public").trim();
  const categoryId = (process.env.CATEGORY_ID || "28").trim();
  const madeForKids = String(process.env.MADE_FOR_KIDS || "false").toLowerCase() === "true";
  const tags = String(process.env.TAGS || "").split(",").map((t) => t.trim()).filter(Boolean);

  const size = fs.statSync(videoPath).size;
  console.log(`UPLOAD file=${videoPath} bytes=${size}`);

  // Fail closed, before any remote call: the file that ships must measure 1080p at 60 fps or above.
  // ensureOutputQuality re-encodes the video stream once to exact CFR 60 if the probe is short and
  // re-probes; if it still fails, it throws and nothing is uploaded. The 480-second duration gate
  // is deliberately NOT applied here - a trailer is legitimately short (main, 2026-12-22).
  const orientation = process.env.ORIENTATION === "vertical" ? "vertical" : process.env.ORIENTATION === "landscape" ? "landscape" : null;
  await ensureOutputQuality(videoPath, { orientation });
  console.log(`UPLOAD title=${JSON.stringify(title)} privacy=${privacy} category=${categoryId}`);

  const oauth2 = new google.auth.OAuth2(process.env.YT_CLIENT_ID, process.env.YT_CLIENT_SECRET);
  oauth2.setCredentials({ refresh_token: process.env.YT_REFRESH_TOKEN });
  const youtube = google.youtube({ version: "v3", auth: oauth2 });

  // Say which channel these credentials authenticate as, every time. Uploading to the wrong channel
  // is the one mistake this job must not make.
  const who = await youtube.channels.list({ part: ["snippet"], mine: true });
  const me = (who.data.items || [])[0];
  if (!me) {
    console.error("UPLOAD FAILED: these credentials authenticate to no channel");
    process.exit(1);
  }
  console.log(
    `UPLOAD AUTHENTICATED AS channel=${JSON.stringify(me.snippet?.title)} id=${me.id} handle=${me.snippet?.customUrl || "(none)"}`
  );

  const res = await youtube.videos.insert({
    part: ["snippet", "status"],
    requestBody: {
      snippet: { title, description, categoryId, tags },
      status: { privacyStatus: privacy, selfDeclaredMadeForKids: madeForKids },
    },
    media: { body: fs.createReadStream(videoPath) },
  });

  const id = res.data?.id;
  if (!id) {
    console.error("UPLOAD FAILED: no video id returned");
    process.exit(1);
  }
  console.log(`UPLOADED id=${id} url=https://www.youtube.com/watch?v=${id} privacy=${res.data?.status?.privacyStatus}`);
  console.log(`UPLOADED title=${JSON.stringify(res.data?.snippet?.title)}`);
}

main().catch((err) => {
  const detail = err?.errors ? JSON.stringify(err.errors) : "";
  console.error(`UPLOAD FAILED: ${err?.message || err} ${detail}`);
  process.exit(1);
});
