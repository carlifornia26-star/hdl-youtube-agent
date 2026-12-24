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
  const cutoff = Date.now() - days * 86400_000;
  const horizon = Date.now() + 60_000; // ignore entries scheduled in the future
  const misses = [];
  const checked = [];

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
    console.log(`channel ${ch}: ${due.length} video(s) due in the last ${days} day(s)`);
    for (const v of due) {
      const result = await assertWentLive({ videoId: v.video_id, scheduledFor: v.published_at, youtube });
      checked.push(result);
      const line = `channel ${ch} ${v.video_id} scheduled ${v.published_at}: ${
        result.live ? "LIVE" : `NOT LIVE - ${result.reason}`
      }`;
      console.log(line);
      if (!result.live) {
        misses.push({ channel: ch, videoId: v.video_id, scheduledFor: v.published_at, state: result });
      }
    }
  }

  console.log(`\nSweep: ${checked.length} checked, ${misses.length} not live.`);
  if (misses.length) {
    for (const m of misses) {
      console.error(
        `MISSED PUBLISH: channel ${m.channel} ${m.videoId} scheduled ${m.scheduledFor} is privacy=${m.state.privacyStatus ?? "?"} publishAt=${m.state.publishAt ?? "none"}`
      );
    }
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error("status-sweep failed:", err.message);
  process.exit(1);
});
