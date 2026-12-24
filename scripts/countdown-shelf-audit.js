// Read-only shelf audit for the countdown channel (main, 2026-12-24).
//
// Why it exists: every gate added on 23-24 Dec protects future runs. Nothing looked at what was
// already published, and the first look found a live "10 New Series" video with eight entries and
// a "Top 10" with four of its ten ranks unstated. The lesson is main's: when a gate changes, the
// first question is what it says about work already published, and that question should be one
// dispatch away rather than a rebuild of the method.
//
// It reads the channel's recent uploads, keeps the ones whose title looks like a countdown
// ("Top 10 ...", "10 New Series ...", "N Best ..."), and for each one reads the English caption
// track and reports:
//   - the count the title claims,
//   - how many distinct ranks the narration states,
//   - which ranks are stated, in the order they are said,
//   - which ranks are missing.
// It never writes, edits, unlists or deletes anything.
//
// Env: YT_CLIENT_ID, YT_CLIENT_SECRET, YT_REFRESH_TOKEN, LIMIT (recent uploads, default 25), LABEL.
import { google } from "googleapis";
import { pathToFileURL } from "node:url";

const RANK_MARKER = /^\s*(?:#\s*)?(\d{1,2})\s*[.):\-]|^\s*(?:at\s+|coming\s+in\s+at\s+)?number\s+(\d{1,2})\b|^\s*(\d{1,2})\s+[a-z]/i;
const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

function parseSrt(srt) {
  const cues = [];
  for (const block of String(srt).replace(/\r/g, "").split(/\n\n+/)) {
    const lines = block.split("\n").filter((l) => l.trim());
    const timeLine = lines.find((l) => /\d\d:\d\d:\d\d[,.]\d\d\d\s*-->/.test(l));
    if (!timeLine) continue;
    const text = lines.slice(lines.indexOf(timeLine) + 1).join(" ").trim();
    if (text) cues.push(text);
  }
  return cues;
}

// The count a title claims, or null when the title makes no numeric claim.
export function claimedCount(title) {
  const t = String(title || "");
  const patterns = [/\btop\s+(\d{1,2})\b/i, /^\s*(\d{1,2})\s+(?:new|best|series)\b/i, /\b(\d{1,2})\s+(?:new|best)\s+series\b/i];
  for (const p of patterns) {
    const m = t.match(p);
    if (m) return Number(m[1]);
  }
  return null;
}

// Ranks stated in the narration, in the order they are said. A cue that is just "10 cupertino"
// states a rank; a cue that says "number six on our list" states one too.
export function statedRanks(cues) {
  const ranks = [];
  for (const cue of cues) {
    const text = String(cue || "");
    const direct = text.match(RANK_MARKER);
    if (direct) {
      const n = Number(direct[1] || direct[2] || direct[3]);
      if (n >= 1 && n <= 30) ranks.push(n);
      continue;
    }
    const spoken = text.match(/\bnumber\s+(\d{1,2})\b/i) || text.match(/\bnumber\s+(one|two|three|four|five|six|seven|eight|nine|ten)\b/i);
    if (spoken) {
      const n = Number(spoken[1]) || NUMBER_WORDS[String(spoken[1]).toLowerCase()];
      if (n >= 1 && n <= 30) ranks.push(n);
    }
  }
  return ranks;
}

// Pure summary, so the judgement can be tested without a channel.
export function auditReport({ id, title, privacy, cues }) {
  const claimed = claimedCount(title);
  const ranks = statedRanks(cues);
  const unique = [...new Set(ranks)];
  const top = claimed || Math.max(...unique, 0);
  const missing = [];
  for (let n = 1; n <= top; n++) if (!unique.includes(n)) missing.push(n);
  const descending = ranks.every((r, i) => i === 0 || ranks[i - 1] >= r);
  // The captions alone cannot tell an entry that was never written from an entry that was written
  // without its number - both look like a missing rank. The report says how many ranks were stated
  // and which are missing, and leaves the distinction to whoever reads the list with the manifest
  // open. Claiming "missing entries" from captions alone would be a guess dressed as a finding.
  return {
    id,
    title,
    privacy,
    claimed,
    ranksStatedCount: unique.length,
    ranksStated: ranks,
    ranksMissing: missing,
    descending,
    verdict: claimed && unique.length < claimed ? "RANKS MISSING" : claimed ? "OK" : "NO CLAIM IN TITLE",
  };
}

async function main() {
  const label = process.env.LABEL || "?";
  const limit = Number(process.env.LIMIT || 25);
  const oauth2 = new google.auth.OAuth2(process.env.YT_CLIENT_ID, process.env.YT_CLIENT_SECRET);
  oauth2.setCredentials({ refresh_token: process.env.YT_REFRESH_TOKEN });
  const youtube = google.youtube({ version: "v3", auth: oauth2 });

  const ch = await youtube.channels.list({ part: ["snippet", "contentDetails"], mine: true });
  const item = (ch.data.items || [])[0];
  if (!item) {
    console.log(`SHELF_AUDIT creds=${label} NO_CHANNEL_FOR_THESE_CREDENTIALS`);
    return;
  }
  const uploads = item.contentDetails?.relatedPlaylists?.uploads;
  const pl = await youtube.playlistItems.list({ part: ["contentDetails"], playlistId: uploads, maxResults: Math.min(limit, 50) });
  const ids = (pl.data.items || []).map((i) => i.contentDetails?.videoId).filter(Boolean);
  console.log(`SHELF_AUDIT creds=${label} CHANNEL=${JSON.stringify(item.snippet?.title)} RECENT_UPLOADS=${ids.length}`);
  if (!ids.length) return;

  const res = await youtube.videos.list({ part: ["snippet", "status"], id: ids });
  const videos = (res.data.items || []).filter((v) => claimedCount(v.snippet?.title));
  console.log(`SHELF_AUDIT creds=${label} COUNTDOWN_TITLED=${videos.length}`);

  for (const v of videos) {
    const id = v.id;
    const title = v.snippet?.title || "";
    const privacy = v.status?.privacyStatus || "?";
    let cues = [];
    try {
      const caps = await youtube.captions.list({ part: ["snippet"], videoId: id });
      const en = (caps.data.items || []).find((c) => (c.snippet?.language || "").toLowerCase().startsWith("en"));
      if (en) {
        const dl = await youtube.captions.download({ id: en.id, tfmt: "srt" }, { responseType: "text" });
        cues = parseSrt(typeof dl.data === "string" ? dl.data : String(dl.data || ""));
      }
    } catch (err) {
      console.log(`SHELF_AUDIT ${id} CAPTIONS_FAILED ${JSON.stringify(err.message).slice(0, 120)}`);
    }
    const report = auditReport({ id, title, privacy, cues });
    console.log(`SHELF_AUDIT ${JSON.stringify(report)}`);
  }
}

// Only run when executed, not when imported: the pure helpers above are unit-tested, and a test
// import must not reach for a channel.
const direct = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (direct) {
  main().catch((err) => {
    console.error("countdown-shelf-audit failed:", err.message);
    process.exit(1);
  });
}
