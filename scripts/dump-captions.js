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
  const describe = (c) => `${c.snippet?.language || "?"}/${c.snippet?.status || "?"}${c.snippet?.isDraft ? "/draft" : ""}${c.snippet?.trackKind === "ASR" ? "/asr" : ""}`;
  console.log(`CAPTIONS ${videoId}: ${items.length} track(s): ${items.map(describe).join(", ") || "none"}`);
  const en = items.find((c) => (c.snippet?.language || "").toLowerCase().startsWith("en") && c.snippet?.status === "serving" && !c.snippet?.isDraft);
  if (!en) {
    console.error(`CAPTIONS ${videoId}: no serving standard English track to read`);
    process.exitCode = 1;
    return;
  }
  const dl = await yt.captions.download({ id: en.id, tfmt: "srt" }, { responseType: "text" });
  const text = typeof dl.data === "string" ? dl.data : String(dl.data || "");
  console.log(`CAPTION_TEXT_BEGIN ${videoId} track=${en.id} chars=${text.length}`);
  console.log(text);
  console.log(`CAPTION_TEXT_END ${videoId}`);
}

main().catch((err) => {
  console.error(`dump-captions failed: ${String(err?.message || err).slice(0, 300)}`);
  process.exitCode = 1;
});
