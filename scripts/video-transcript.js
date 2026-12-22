// Read-only: pull a video's English caption track and print a shape report - not the whole script,
// but the numbers needed to judge whether a long video is genuinely long or padded.
//
// Why it exists: a 982-second teaser published against a 500-second budget, and the run's state
// commit failed, so the script file itself never landed in the repository. The caption track is the
// narration text, which is the closest thing to the script that still exists.
//
// It prints: total words and duration, words per minute, a per-section table (sections split on
// caption gaps, which is a proxy for scene boundaries - labelled as such), the most repeated
// sentences, and the opening and closing sentences so an intro that restates itself is visible.
//
// Env: YT_CLIENT_ID, YT_CLIENT_SECRET, YT_REFRESH_TOKEN, VIDEO_ID, GAP_SECONDS (default 1.0).
import { google } from "googleapis";

function parseSrt(srt) {
  const cues = [];
  const blocks = String(srt).replace(/\r/g, "").split(/\n\n+/);
  for (const b of blocks) {
    const lines = b.split("\n").filter((l) => l.trim());
    const timeLine = lines.find((l) => /\d\d:\d\d:\d\d[,.]\d\d\d\s*-->/.test(l));
    if (!timeLine) continue;
    const m = timeLine.match(/(\d\d):(\d\d):(\d\d)[,.](\d\d\d)\s*-->\s*(\d\d):(\d\d):(\d\d)[,.](\d\d\d)/);
    if (!m) continue;
    const start = +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4] / 1000;
    const end = +m[5] * 3600 + +m[6] * 60 + +m[7] + +m[8] / 1000;
    const text = lines.slice(lines.indexOf(timeLine) + 1).join(" ").trim();
    if (text) cues.push({ start, end, text });
  }
  return cues;
}

const words = (s) => (s.match(/[A-Za-z0-9'’]+/g) || []).length;
const norm = (s) => s.toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();

async function main() {
  const videoId = String(process.env.VIDEO_ID || "").trim();
  if (!videoId) {
    console.log("NO_VIDEO_ID");
    return;
  }
  const gap = Number(process.env.GAP_SECONDS || 1.0);
  const oauth2 = new google.auth.OAuth2(process.env.YT_CLIENT_ID, process.env.YT_CLIENT_SECRET);
  oauth2.setCredentials({ refresh_token: process.env.YT_REFRESH_TOKEN });
  const youtube = google.youtube({ version: "v3", auth: oauth2 });

  const list = await youtube.captions.list({ part: ["snippet"], videoId });
  const items = list.data.items || [];
  console.log(`TRANSCRIPT video=${videoId} TRACKS=${items.map((i) => i.snippet?.language).join(",")}`);
  const en = items.find((i) => (i.snippet?.language || "").toLowerCase().startsWith("en"));
  if (!en) {
    console.log("TRANSCRIPT NO_ENGLISH_TRACK");
    return;
  }
  // googleapis returns a stream unless a text responseType is requested; the first attempt got an
  // empty parse for exactly that reason.
  const dl = await youtube.captions.download({ id: en.id, tfmt: "srt" }, { responseType: "text" });
  const cues = parseSrt(typeof dl.data === "string" ? dl.data : String(dl.data || ""));
  if (!cues.length) {
    console.log("TRANSCRIPT EMPTY_OR_UNPARSEABLE");
    return;
  }
  const totalWords = cues.reduce((n, c) => n + words(c.text), 0);
  const duration = cues[cues.length - 1].end;
  // Speech against span (main, 2026-12-22): run 50930706040 encoded 812s from 1,342 words, which is
  // far more runtime than the words need. If the caption track is contiguous the extra is inside the
  // cues (padding between sentences); if there are gaps, the extra is silence between cues. This
  // prints both so the cause is measured rather than guessed.
  const speechSeconds = cues.reduce((n, c) => n + Math.max(0, c.end - c.start), 0);
  const gaps = [];
  for (let i = 1; i < cues.length; i++) {
    const g = cues[i].start - cues[i - 1].end;
    if (g > 0.05) gaps.push({ at: cues[i - 1].end, seconds: g });
  }
  const gapSeconds = gaps.reduce((n, g) => n + g.seconds, 0);
  console.log(
    `TRANSCRIPT speechSeconds=${speechSeconds.toFixed(1)} spanSeconds=${duration.toFixed(1)} ` +
      `gapSeconds=${gapSeconds.toFixed(1)} nonSpeechPercent=${(((duration - speechSeconds) / duration) * 100).toFixed(1)}`
  );
  const biggest = gaps.sort((a, b) => b.seconds - a.seconds).slice(0, 8);
  for (const g of biggest) console.log(`GAP at ${g.at.toFixed(1)}s lasts ${g.seconds.toFixed(2)}s`);
  console.log(`TRANSCRIPT totalWords=${totalWords} speechSeconds=${duration.toFixed(1)} wpm=${((totalWords / duration) * 60).toFixed(1)} cues=${cues.length}`);

  // Sections: split where the gap between cues exceeds GAP_SECONDS. Proxy for scene boundaries.
  const sections = [];
  let cur = { start: cues[0].start, text: [] };
  for (let i = 0; i < cues.length; i++) {
    cur.text.push(cues[i].text);
    const next = cues[i + 1];
    // gap <= 0 means "one section per cue": caption cues here are one per narration block, so this
    // is the per-scene word-count shape the owner asked for when no gaps separate the scenes.
    if (!next || gap <= 0 || next.start - cues[i].end > gap) {
      sections.push({ start: cur.start, end: cues[i].end, text: cur.text.join(" ") });
      if (next) cur = { start: next.start, text: [] };
    }
  }
  console.log(`TRANSCRIPT sections=${sections.length} (split on gaps > ${gap}s - a proxy for scene boundaries)`);
  sections.forEach((s, i) => {
    console.log(`SECTION ${i + 1} start=${s.start.toFixed(1)}s words=${words(s.text)} | ${norm(s.text).slice(0, 90)}`);
  });

  // Repetition: identical normalised sentences, and near-duplicates by first 8 words.
  const sentences = sections
    .flatMap((s) => s.text.split(/(?<=[.!?])\s+/))
    .map((s) => norm(s))
    .filter((s) => s.split(" ").length >= 6);
  const counts = new Map();
  for (const s of sentences) counts.set(s, (counts.get(s) || 0) + 1);
  const dupes = [...counts.entries()].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]);
  console.log(`REPEAT exactDuplicateSentences=${dupes.length}`);
  for (const [s, n] of dupes.slice(0, 8)) console.log(`REPEAT x${n} | ${s.slice(0, 110)}`);

  const openers = new Map();
  for (const s of sentences) {
    const k = s.split(" ").slice(0, 8).join(" ");
    openers.set(k, (openers.get(k) || 0) + 1);
  }
  const near = [...openers.entries()].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]);
  console.log(`REPEAT repeatedOpenings=${near.length}`);
  for (const [s, n] of near.slice(0, 8)) console.log(`REPEAT x${n} opening | ${s.slice(0, 110)}`);

  // Sampled openings across the whole cut: five evenly spaced points let a reader judge whether the
  // video keeps saying the same thing in different words, which word counts alone cannot show.
  const step = Math.max(1, Math.floor(sections.length / 6));
  sections.forEach((s, i) => {
    if (i % step !== 0) return;
    console.log(`SAMPLE ${i + 1}/${sections.length} @${Math.round(s.start)}s | ${norm(s.text).slice(0, 120)}`);
  });

  console.log(`FIRST_SENTENCE | ${sentences[0]?.slice(0, 160)}`);
  console.log(`SECOND_SENTENCE | ${sentences[1]?.slice(0, 160)}`);
  console.log(`LAST_SENTENCE | ${sentences[sentences.length - 1]?.slice(0, 160)}`);
}

main().catch((err) => {
  console.error(`TRANSCRIPT_FAILED: ${err?.message || err}`);
});
