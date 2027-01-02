// The per-channel health record (main, 2027-01-02).
//
// Two faults made this a module instead of a heredoc inside one workflow. First, channel 3 had no
// writer at all: series-countdown.yml never wrote a record, and daily-channel-3.json could only be
// written by the teaser running AS channel 3, which stopped when the countdown lane took the channel
// over - so the file sat at 8 December while the lane published every day. Second, a timestamp alone
// cannot say which of three things is true: nothing is wrong, nobody looked, or this channel is only
// looked at weekly. Channel 4 is written by the Sunday localized teaser and nothing else, so a
// week-old file is the design, not a stalled writer - and a reader had no way to tell.
//
// So the record carries its own cadence and its next expected write, and the caption block is
// attributed rather than inherited from the one shared captions-status.json.
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { attributeCaptionRecord } from "./health-caption-attribution.js";

export const HEALTH_DIR = "automation-health";

// Which slot writes this channel's record, and when the next one is due. Channel 4 is the Sunday
// localized teaser; every other channel is written by its daily run.
export function healthCadence({ channel, now = new Date() } = {}) {
  const at = now instanceof Date ? now : new Date(now);
  if (String(channel) === "4") {
    const next = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate(), 4, 0, 0));
    const daysAhead = (7 - next.getUTCDay()) % 7;
    next.setUTCDate(next.getUTCDate() + daysAhead);
    if (next.getTime() <= at.getTime()) next.setUTCDate(next.getUTCDate() + 7);
    return {
      period: "weekly",
      slot: "Sunday 04:00Z, the localized teaser",
      nextExpectedWrite: next.toISOString(),
      note: "This file is written by the Sunday localized teaser only. A week-old record here is the cadence, not a stalled writer.",
    };
  }
  const next = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate(), 16, 0, 0));
  if (next.getTime() <= at.getTime()) next.setUTCDate(next.getUTCDate() + 1);
  return {
    period: "daily",
    slot: "every day after the 16:00Z publish slot",
    nextExpectedWrite: next.toISOString(),
    note: "Written by this channel's daily run. A record older than its nextExpectedWrite means the writer did not run.",
  };
}

export function manifestPathForChannel(channel) {
  return String(channel) === "1" ? "videos-manifest.json" : `videos-manifest-${channel}.json`;
}

export function buildHealthRecord({
  channel,
  status,
  commitSha = "",
  captionsRecord = null,
  manifest = null,
  keywordData = null,
  workflow = null,
  runId = null,
  runNumber = null,
  eventName = null,
  now = new Date(),
} = {}) {
  const attributed = attributeCaptionRecord({ record: captionsRecord, channel, manifest });
  return {
    channel: String(channel),
    status,
    checkedAt: (now instanceof Date ? now : new Date(now)).toISOString(),
    repositoryCommitSha: commitSha,
    captionTracks: attributed.caption,
    captionTracksAttribution: attributed.reason,
    keywordFile: { updatedAt: keywordData?.updatedAt || null, week: keywordData?.week || keywordData?.weekStart || null },
    cadence: healthCadence({ channel, now }),
    workflow,
    runId,
    runNumber,
    eventName,
  };
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

export function writeHealthRecord({ channel, status, root = process.cwd(), env = process.env, now = new Date() } = {}) {
  let commitSha = "";
  try {
    commitSha = execSync("git rev-parse HEAD", { encoding: "utf8", cwd: root }).trim();
  } catch {}
  const record = buildHealthRecord({
    channel,
    status,
    commitSha,
    captionsRecord: readJson(path.join(root, "captions-status.json")),
    manifest: readJson(path.join(root, manifestPathForChannel(channel))),
    keywordData: readJson(path.join(root, "keywords-weekly.json")),
    workflow: env.GITHUB_WORKFLOW || null,
    runId: env.GITHUB_RUN_ID || null,
    runNumber: env.GITHUB_RUN_NUMBER || null,
    eventName: env.GITHUB_EVENT_NAME || null,
    now,
  });
  const dir = path.join(root, HEALTH_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `daily-channel-${channel}.json`);
  fs.writeFileSync(file, JSON.stringify(record, null, 2) + "\n");
  return { file, record };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const channel = process.env.CHANNEL || process.argv[2];
  if (!channel) {
    console.error("health-record needs CHANNEL (1-4)");
    process.exit(1);
  }
  const status = process.env.JOB_STATUS || "unknown";
  const { file, record } = writeHealthRecord({ channel, status });
  console.log(`Health record written: ${file}`);
  console.log(JSON.stringify(record, null, 2));
}
