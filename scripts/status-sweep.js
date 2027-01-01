// Daily sweep: did the videos we recorded as publishing actually go public?
//
// Why this exists (main, 2026-12-24): the manifest records what the pipeline scheduled, and until
// 2d81e40 nothing checked the result. The publish assertion now catches a schedule that does not
// stick at upload time; this catches the other half - a video that was correctly scheduled and then
// did not go live, which is what three private videos on channel 3 looked like from outside.
//
// It reads each channel's manifest, takes the entries whose publish moment has passed within the
// last few days, and asks YouTube what each one actually is. A video that should be public and is
// not is reported by id with the state it has. Exit code 1 when anything is late, so the run is red
// and a person sees it.
//
// Env: C1_ID/C1_SEC/C1_TOK ... C4_ID/C4_SEC/C4_TOK, SWEEP_DAYS (default 3), LABEL prefix optional.
import { google } from "googleapis";
import fs from "node:fs/promises";
import { manifestPathFor, MANIFEST_BY_CHANNEL } from "./manifest-writeback.js";
import { assertWentLive } from "./publish-assertion.js";
import { classifyMiss, latenessMinutes } from "./sweep-classify.js";
import { findRecordGaps, newestManifestPublish, PUBLISH_SLOTS_UTC } from "./manifest-gap.js";

function clientFor(ch) {
  const id = process.env[`C${ch}_ID`];
  const sec = process.env[`C${ch}_SEC`];
  const tok = process.env[`C${ch}_TOK`];
  if (!id || !sec || !tok) return null;
  const oauth2 = new google.auth.OAuth2(id, sec);
  oauth2.setCredentials({ refresh_token: tok });
  return google.youtube({ version: "v3", auth: oauth2 });
}

async function main() {
  const days = Number(process.env.SWEEP_DAYS || 3);
  // A sweep that started hours late is measuring a window that moved (main, 2026-12-25): the 06:00Z
  // cron fired at 12:52Z on 24 Dec, so a "last three days" sweep run then is not the sweep that was
  // scheduled. Printed rather than fixed, because the lateness is GitHub's, not ours.
  const lateMinutes = latenessMinutes(Date.now(), Number(process.env.SWEEP_SCHEDULE_HOUR_UTC || 6));
  console.log(`Sweep start: ${lateMinutes} minute(s) after the ${process.env.SWEEP_SCHEDULE_HOUR_UTC || 6}:00Z slot`);
  const cutoff = Date.now() - days * 86400_000;
  const horizon = Date.now() + 60_000; // ignore entries scheduled in the future
  const misses = [];
  const checked = [];
  const recordGaps = [];

  for (const ch of Object.keys(MANIFEST_BY_CHANNEL)) {
    const youtube = clientFor(ch);
    if (!youtube) {
      console.log(`channel ${ch}: no credentials in this environment - skipped`);
      continue;
    }
    let manifest;
    try {
      manifest = JSON.parse(await fs.readFile(manifestPathFor(ch), "utf8"));
    } catch (e) {
      console.log(`channel ${ch}: no manifest (${e.message}) - skipped`);
      continue;
    }
    const due = (manifest.videos || []).filter((v) => {
      const at = v.published_at ? new Date(v.published_at).getTime() : NaN;
      return Number.isFinite(at) && at >= cutoff && at <= horizon;
    });
    // Shorts too (main, 2027-01-01): the sweep read only video_id, so a Short that never went public
    // had no line at all. WlhGs2iiEt0 was invisible to it while it was being asked about.
    const entries = [];
    for (const v of due) {
      if (v.video_id) entries.push({ id: v.video_id, kind: "video", scheduledFor: v.published_at });
      if (v.short_video_id) entries.push({ id: v.short_video_id, kind: "short", scheduledFor: v.published_at });
    }
    console.log(`channel ${ch}: ${due.length} manifest entri(ies) due in the last ${days} day(s), ${entries.length} item(s) including Shorts`);
    for (const e of entries) {
      const result = await assertWentLive({ videoId: e.id, scheduledFor: e.scheduledFor, youtube });
      checked.push(result);
      // Three outcomes, not two (main, 2027-01-01): LIVE, NOT DUE YET (passes), NOT LIVE (fails).
      const verdict = result.live ? "LIVE" : result.pending ? `NOT DUE YET - ${result.reason}` : `NOT LIVE - ${result.reason}`;
      console.log(`channel ${ch} ${e.kind} ${e.id} scheduled ${e.scheduledFor}: ${verdict}`);
      if (!result.live && !result.pending) {
        misses.push({ channel: ch, videoId: e.id, scheduledFor: e.scheduledFor, state: result });
      }
    }

    // A publish with no record (main, 2027-01-01). The sweep reads the manifest, so a publish that
    // never landed in it is invisible to the check that exists to find publishes - ktPaHkUBEtA went
    // public at 16:00:30Z on 31 December while videos-manifest-3.json stayed at 24 December. The
    // channel's own recent uploads complete the input. Only a publish at a slot moment counts; an
    // off-grid upload is another route and is printed as such rather than failing the run.
    try {
      const me = await youtube.channels.list({ part: "contentDetails", mine: true });
      const uploads = me.data.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
      if (!uploads) throw new Error("no uploads playlist");
      const items = await youtube.playlistItems.list({ part: "contentDetails", playlistId: uploads, maxResults: 15 });
      const ids = (items.data.items || []).map((i) => i.contentDetails.videoId).filter(Boolean);
      const served = await youtube.videos.list({ part: "status,snippet", id: ids.join(",") });
      const channelVideos = (served.data.items || []).map((v) => ({
        id: v.id,
        privacyStatus: v.status?.privacyStatus,
        publishedAt: v.status?.publishAt || v.snippet?.publishedAt || null,
      }));
      const slots = (process.env.PUBLISH_SLOTS_UTC || PUBLISH_SLOTS_UTC.join(","))
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const { gaps, outsideSlots } = findRecordGaps({ channelVideos, manifest, now: Date.now(), sinceMs: cutoff, slots });
      for (const o of outsideSlots) {
        console.log(
          `channel ${ch}: ${o.id} public since ${o.publishedAt} has no entry and is off the publish grid - another route, not a record gap`
        );
      }
      for (const g of gaps) {
        console.error(
          `RECORD GAP: channel ${ch} ${g.id} public since ${g.publishedAt} has no entry in ${MANIFEST_BY_CHANNEL[ch]} ` +
            `(newest recorded ${newestManifestPublish(manifest) || "none"})`
        );
        recordGaps.push({ channel: ch, ...g });
      }
    } catch (e) {
      // A check that cannot run is not a pass: say so and fail the run, or a broken read becomes the
      // silence this check was added to end.
      console.error(`RECORD CHECK DID NOT RUN: channel ${ch} - ${e.message}`);
      recordGaps.push({ channel: ch, id: null, publishedAt: null, unread: e.message });
    }
  }

  // A known miss is still printed and still counted - it only stops the run going red (main,
  // 2026-12-25). The check must be able to tell "expected to be absent" from "failed to publish
  // tonight"; it must never be silenced, and an expired record cannot hide a real failure.
  let knownMisses = [];
  try {
    knownMisses = JSON.parse(await fs.readFile("known-misses.json", "utf8"));
    if (!Array.isArray(knownMisses)) knownMisses = [];
  } catch {
    knownMisses = [];
  }
  const classified = misses.map((m) => ({ ...m, ...classifyMiss(m, knownMisses, Date.now()) }));
  const unexpected = classified.filter((m) => !m.known);
  console.log(
    `\nSweep: ${checked.length} checked, ${classified.length} not live (${unexpected.length} unexpected, ` +
      `${classified.length - unexpected.length} recorded as known misses).`
  );
  for (const m of classified) {
    const line =
      `MISSED PUBLISH${m.known ? " (KNOWN)" : ""}: channel ${m.channel} ${m.videoId} scheduled ${m.scheduledFor} ` +
      `is privacy=${m.state.privacyStatus ?? "?"} publishAt=${m.state.publishAt ?? "none"}` +
      (m.known ? ` - ${m.reason}` : "");
    if (m.known) console.warn(line);
    else console.error(line);
  }
  if (unexpected.length) process.exitCode = 1;
  if (recordGaps.length) {
    console.error(`\nRecord gaps: ${recordGaps.length} publish(es) on a slot with no manifest entry, or a channel the check could not read.`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error("status-sweep failed:", err.message);
  process.exit(1);
});
