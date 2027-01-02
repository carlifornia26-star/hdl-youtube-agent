// Which slots had a run, and which had none (main, 2026-12-25).
//
// The status sweep answers "did the video we scheduled go live". This answers the other question,
// the one that cost the owner 24 December: "did a run even get created for that slot". GitHub's
// scheduler is best effort and silently drops fires under load - the teaser's 22:20Z slot on
// 24 December produced no run at all, and nothing in the repo noticed.
//
// One line per expected slot, for the last SLOT_DAYS UTC days: the run id that served it and how
// late it was created, or "NO RUN". A slot counts as served by any run of that workflow created
// inside its grace window, whatever its conclusion - a run that failed is a failed run, which the
// alert workflow already reports, not a dropped slot. Exit code 1 when a slot in the last two days
// had no run, so the job is red rather than merely informative.
import fs from "node:fs/promises";

// Grace is per slot (main, 2026-12-25). The countdown has landed 3h, 4.5h, 4.7h and 6h late, so its
// window is 9 hours - an hour of margin over the worst night observed, and a late upload is better
// than a wasted run refused at the slot claim. The teaser has never been observed late at all: it
// was dropped outright on 24 December, so 7 hours is generous for it.
const GRACE_HOURS = 7;
const ALERT_DAYS = 2;

// THE WINDOW OPENS BEFORE THE SLOT (main, 2027-01-02). A run dispatched early is not a miss: the
// 1 January countdown was dispatched at 17:17:44Z for an 18:00Z slot, 43 minutes early, and the old
// rule counted it for nothing because it required created_at >= the slot time. That made the report
// assert "no run created" about a slot that had one. Two hours of lead is generous for a dispatch
// somebody starts by hand, and it cannot swallow a neighbouring slot: the slots are 3h40m and 6h apart.
const EARLY_MINUTES = 120;

export const SLOTS = [
  { key: "countdown", workflow: "HDL Series Countdown (channel 3)", workflowFile: "series-countdown.yml", hourUtc: 18, minuteUtc: 0, graceHours: 9, earlyMinutes: EARLY_MINUTES },
  { key: "teaser", workflow: "HDL Daily YouTube Teaser", workflowFile: "daily-video.yml", hourUtc: 22, minuteUtc: 20, earlyMinutes: EARLY_MINUTES },
  { key: "teaser-localized", workflow: "HDL Daily YouTube Teaser", workflowFile: "daily-video.yml", hourUtc: 4, minuteUtc: 0, sundaysOnly: true, earlyMinutes: EARLY_MINUTES },
];


// THE CRON AND THE SLOT TABLE MUST AGREE (main, 2027-01-02). The slot table is a second copy of a
// fact that already lives in the workflow's cron line, and a second copy can drift: the report then
// goes red about a slot nothing was ever going to serve. This reads the cron lines out of the
// workflow files and names any slot whose time they do not carry, so the disagreement is a line in
// the report rather than a puzzle in the red.
export function cronsIn(workflowText) {
  const found = [];
  for (const line of String(workflowText || "").split("\n")) {
    const m = line.match(/^\s*-?\s*cron:\s*["']([^"']+)["']/);
    if (m) found.push(m[1].trim());
  }
  return found;
}

export function cronAgreement({ workflows = {}, slots = SLOTS } = {}) {
  const problems = [];
  for (const slot of slots) {
    const file = slot.workflowFile;
    if (!file) continue;
    const crons = cronsIn(workflows[file]);
    const wanted = `${slot.minuteUtc} ${slot.hourUtc} `;
    const hit = crons.find((c) => c.startsWith(wanted));
    if (!hit) {
      problems.push(
        `${slot.key}: the slot table says ${String(slot.hourUtc).padStart(2, "0")}:${String(slot.minuteUtc).padStart(2, "0")}Z ` +
          `but ${file} carries ${crons.length ? crons.join(" | ") : "no cron line"}`
      );
    }
  }
  return problems;
}

function slotStart(day, slot) {
  return Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), slot.hourUtc, slot.minuteUtc, 0);
}

// Pure: give it runs ({name, id, created_at, conclusion, event}) and a now, get one row per slot.
export function slotReport({ runs, days = 7, now = new Date(), slots = SLOTS, graceHours = GRACE_HOURS, earlyMinutes = EARLY_MINUTES }) {
  const rows = [];
  const startOfToday = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  for (let d = days - 1; d >= 0; d -= 1) {
    const day = new Date(startOfToday - d * 86400_000);
    for (const slot of slots) {
      if (slot.sundaysOnly && day.getUTCDay() !== 0) continue;
      const due = slotStart(day, slot);
      const from = due - (slot.earlyMinutes ?? earlyMinutes) * 60_000;
      const to = due + (slot.graceHours ?? graceHours) * 3600_000;
      if (from > now.getTime()) continue; // the window has not opened: not due yet
      const serving = runs
        .filter((r) => r.name === slot.workflow && r.created_at)
        .map((r) => ({ ...r, t: Date.parse(r.created_at) }))
        .filter((r) => r.t >= from && r.t <= to)
        .sort((a, b) => a.t - b.t);
      rows.push({
        day: day.toISOString().slice(0, 10),
        slot: slot.key,
        workflow: slot.workflow,
        dueAt: new Date(due).toISOString(),
        served: serving.length > 0,
        runId: serving[0]?.id ?? null,
        conclusion: serving[0]?.conclusion ?? null,
        // Measured from the SLOT, not from the window: -42 means 42 minutes early, +324 means 5h24m late.
        lateMinutes: serving.length ? Math.round((serving[0].t - due) / 60000) : null,
        extraRuns: Math.max(0, serving.length - 1),
        graceOpen: now.getTime() <= to, // still inside the window: absence is not yet a fault
      });
    }
  }
  return rows;
}

export function renderReport(rows) {
  const lines = ["| day (UTC) | slot | due | run | created | state |", "| --- | --- | --- | --- | --- | --- |"];
  for (const r of rows) {
    const state = r.served ? (r.conclusion || "in progress") : r.graceOpen ? "grace window open" : "NO RUN";
    const created = r.served ? (r.lateMinutes < 0 ? `${r.lateMinutes}m (early)` : `+${r.lateMinutes}m`) : "-";
    lines.push(`| ${r.day} | ${r.slot} | ${r.dueAt.slice(11, 16)}Z | ${r.runId ?? "-"} | ${created} | ${state} |`);
  }
  // Three outcomes, named (main, 2027-01-02). "Not yet due" is its own answer and never a failure:
  // a monitor that calls an open window a miss is the fault this report exists to find, one layer up.
  const notYetDue = rows.filter((r) => !r.served && r.graceOpen);
  const missing = rows.filter((r) => !r.served && !r.graceOpen);
  const served = rows.filter((r) => r.served);
  lines.push(
    "",
    `Slots checked: ${rows.length}. Served: ${served.length}. Not yet due (window open): ${notYetDue.length}. Missed (window closed): ${missing.length}.`
  );
  if (notYetDue.length) {
    lines.push("", "Still inside the window, so not a miss yet: " + notYetDue.map((r) => `${r.day} ${r.slot}`).join(", ") + ".");
  }
  if (missing.length) {
    lines.push("", "No run was created for: " + missing.map((r) => `${r.day} ${r.slot}`).join(", ") + ".");
  }
  const recentMissing = missing.filter((r) => Date.now() - Date.parse(r.dueAt) <= ALERT_DAYS * 86400_000);
  return { text: lines.join("\n"), missing, recentMissing };
}

async function fetchRuns({ repo, token, days }) {
  const since = new Date(Date.now() - (days + 1) * 86400_000).toISOString();
  const runs = [];
  for (let page = 1; page <= 5; page += 1) {
    const url = `https://api.github.com/repos/${repo}/actions/runs?per_page=100&created=%3E%3D${since}&page=${page}`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "User-Agent": "hdl-slot-report" },
    });
    if (!res.ok) throw new Error(`GitHub API ${res.status} for ${url}: ${(await res.text()).slice(0, 200)}`);
    const body = await res.json();
    runs.push(...(body.workflow_runs || []).map((r) => ({ id: r.id, name: r.name, created_at: r.created_at, conclusion: r.conclusion, event: r.event })));
    if (!body.workflow_runs || body.workflow_runs.length < 100) break;
  }
  return runs;
}

async function main() {
  const repo = process.env.REPO || process.env.GITHUB_REPOSITORY;
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  const days = Number(process.env.SLOT_DAYS || 7);
  if (!repo || !token) throw new Error("slot-report needs REPO and GH_TOKEN (or GITHUB_TOKEN)");
  const runs = await fetchRuns({ repo, token, days });
  // Say what this report was proved on (main, 2027-01-02): a monitor proved on a sample must not
  // read like one that saw everything, or a truncated history looks like a finding.
  console.log(`Runs read: ${runs.length} from the GitHub API, covering the last ${days} day(s) (paged up to 500).`);
  const rows = slotReport({ runs, days });
  const { text, missing, recentMissing } = renderReport(rows);
  console.log(text);
  const workflows = {};
  for (const file of new Set(SLOTS.map((s) => s.workflowFile).filter(Boolean))) {
    try {
      workflows[file] = await fs.readFile(`.github/workflows/${file}`, "utf8");
    } catch (e) {
      workflows[file] = "";
      console.warn(`slot report: could not read .github/workflows/${file} (${e.message}) - the cron agreement check cannot run`);
    }
  }
  const drift = cronAgreement({ workflows });
  if (drift.length) {
    console.error(`SLOT_REPORT: the cron and the slot table disagree:\n  ${drift.join("\n  ")}`);
    process.exitCode = 1;
  } else {
    console.log("\nCron agreement: every slot in the table matches a cron line in its workflow file.");
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    await fs.appendFile(process.env.GITHUB_STEP_SUMMARY, `\n### Slot report\n\n${text}\n`);
  }
  if (missing.length) console.warn(`SLOT_REPORT: ${missing.length} slot(s) with no run in the last ${days} days.`);
  if (recentMissing.length) process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => { console.error(`slot-report failed: ${e.message}`); process.exitCode = 1; });
}
