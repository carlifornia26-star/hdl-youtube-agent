// Read-only: print one video's English caption track verbatim (main, 2026-12-27).
//
// Why this exists: the script text a run narrates is not kept. build/script.json is not written, the
// run artifact carries only build/qc/ stills and captions-status.json, the log prints per-call word
// counts rather than prose, and the committed state and manifest keep titles and show names only. The
// one complete verbatim copy of what was narrated is the English caption track the run uploaded, and
// the channel's own OAuth can read it back with captions.download. That is what this does: no writes,
// no generation, no upload - it lists the tracks and prints the serving English one as SRT.
import { getYoutubeClient } from "./youtube.js";

async function main() {
  const videoId = process.argv[2] || process.env.VIDEO_ID || "";
  if (!videoId) {
    console.error("dump-captions needs a video id (argv[2] or VIDEO_ID)");
    process.exitCode = 1;
    return;
  }
  const yt = getYoutubeClient();
  const caps = await yt.captions.list({ part: ["snippet"], videoId });
  const items = caps.data.items || [];
  // TWO ENGLISH TRACKS EXIST ON THIS VIDEO (main, 2026-12-27), and the first one read back like a
  // transcription rather than the script: "Hash 10 War", "2026 to 10 to 01", names mangled. A track
  // that was uploaded from the script and a track the platform generated can both sit under en, so
  // every English track is described and every one is dumped, with its kind and name, rather than
  // taking the first match and reporting a degraded copy as the script.
  for (const c of items) {
    console.log(`TRACK id=${c.id} lang=${c.snippet?.language || "?"} kind=${c.snippet?.trackKind || "?"} status=${c.snippet?.status || "?"} draft=${Boolean(c.snippet?.isDraft)} name=${JSON.stringify(c.snippet?.name || "")}`);
  }
  const english = items.filter((c) => (c.snippet?.language || "").toLowerCase().startsWith("en"));
  if (!english.length) {
    console.error(`CAPTIONS ${videoId}: no English track to read`);
    process.exitCode = 1;
    return;
  }
  for (const track of english) {
    try {
      const dl = await yt.captions.download({ id: track.id, tfmt: "srt" }, { responseType: "text" });
      const text = typeof dl.data === "string" ? dl.data : String(dl.data || "");
      console.log(`CAPTION_TEXT_BEGIN ${videoId} track=${track.id} kind=${track.snippet?.trackKind || "?"} name=${JSON.stringify(track.snippet?.name || "")} chars=${text.length}`);
      console.log(text);
      console.log(`CAPTION_TEXT_END ${videoId} track=${track.id}`);
    } catch (err) {
      console.log(`CAPTION_TEXT_FAILED ${videoId} track=${track.id} ${String(err?.message || err).slice(0, 160)}`);
    }
  }
}

main().catch((err) => {
  console.error(`dump-captions failed: ${String(err?.message || err).slice(0, 300)}`);
  process.exitCode = 1;
});
