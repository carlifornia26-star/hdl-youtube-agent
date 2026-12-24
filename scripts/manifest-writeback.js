// Write a manual action back into the video manifest, so the repository's record stops
// disagreeing with the channel.
//
// Why this exists (instinct, 2026-12-24): the manifest records what the pipeline SCHEDULED, not
// what is live. When a video is held or deleted afterwards, nothing updated the manifest, so
// JWH4gIeVMT4 still carries published_at 16:00Z while being private and unscheduled, and
// oVPdhHwxwQ4 left an entry behind after it was deleted. Read cold, that looks like a pipeline
// that invents publishes. It is not: it is a record that was never told about a later decision.
//
// The rule this module keeps: a hold is written as a hold with the human reason and the run that
// did it, never as a silent disappearance. "held_reason: ceiling" would be useless in three
// weeks; "the 812s countdown predates the seconds ceiling" is what a person needs.
import fs from "node:fs/promises";
import path from "node:path";

export const MANIFEST_BY_CHANNEL = {
  1: "videos-manifest.json",
  2: "videos-manifest-2.json",
  3: "videos-manifest-3.json",
  4: "videos-manifest-4.json",
};

export function manifestPathFor(channel, root = process.cwd()) {
  const file = MANIFEST_BY_CHANNEL[String(channel)];
  if (!file) throw new Error(`No manifest known for channel ${JSON.stringify(String(channel))}`);
  return path.join(root, file);
}

async function readManifest(file) {
  const raw = await fs.readFile(file, "utf8");
  const data = JSON.parse(raw);
  if (!Array.isArray(data.videos)) throw new Error(`${file} has no videos array`);
  return data;
}

async function writeManifest(file, data) {
  data.updated_at = new Date().toISOString();
  await fs.writeFile(file, JSON.stringify(data, null, 2) + "\n");
}

// A hold: the entry stays (the video still exists and may be published later), but it no longer
// claims a publish time, and it says who held it and why.
export async function markHeld({ channel, videoId, reason, runUrl = null, at = null, root = process.cwd() }) {
  const why = String(reason || "").trim();
  if (!why) throw new Error("markHeld needs a human reason - a hold with no reason is the same silence this fixes");
  const file = manifestPathFor(channel, root);
  const data = await readManifest(file);
  const entry = data.videos.find((v) => v.video_id === videoId);
  if (!entry) return { changed: false, found: false, file };
  const before = entry.published_at ?? null;
  entry.published_at = null;
  entry.held_at = at || new Date().toISOString();
  entry.held_reason = why;
  entry.held_by_run = runUrl;
  await writeManifest(file, data);
  return { changed: true, found: true, file, previousPublishedAt: before };
}

// A deletion: the entry goes, because the video no longer exists.
export async function markDeleted({ channel, videoId, reason, runUrl = null, at = null, root = process.cwd() }) {
  const why = String(reason || "").trim();
  if (!why) throw new Error("markDeleted needs a human reason - an entry that vanishes without one is unreadable later");
  const file = manifestPathFor(channel, root);
  const data = await readManifest(file);
  const index = data.videos.findIndex((v) => v.video_id === videoId);
  if (index === -1) return { changed: false, found: false, file };
  const [removed] = data.videos.splice(index, 1);
  await writeManifest(file, data);
  return { changed: true, found: true, file, removedPublishedAt: removed.published_at ?? null, reason: why, at: at || new Date().toISOString() };
}
