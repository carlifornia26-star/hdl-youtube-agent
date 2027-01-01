// Workers AI allowance guard for the video lanes.
//
// The free pool is 10,000 neurons a day for the whole account and it resets at 00:00 UTC. A video
// run costs about 2,925. Two runs a day leaves 1.4 runs of slack, which is why one retry used to
// take out a later slot (9 published of 21 expected in the week to 13 December).
//
// The image lane already protects video by reserving 9,000 up front (VIDEO_RESERVE_NEURONS in
// image-lane.js). This module is the other half: it records what the video runs actually spent, and
// lets a run that cannot afford itself stop cleanly with a notice instead of dying mid-render on a
// 429/4006.
//
// The ledger is a repo file because GitHub runners are ephemeral and the pool is account-wide, and
// it is a DIFFERENT file from the image lane's, so neither lane can corrupt the other's count.
//
// A missing ledger is a clean day. A corrupt one is not: it means today's spend is unknown, and
// guessing in either direction is worse than saying so - a guard that waves a run through on a
// corrupt ledger is the failure it exists to prevent.
import fs from "node:fs/promises";
import path from "node:path";

export const DAILY_FREE_NEURONS = 10_000;
export const IMAGE_LANE_RESERVE_NEURONS = 1_000;
export const VIDEO_RUN_ESTIMATE_NEURONS = 2_925;

// THE START CEILING IS 7,000, NOT THE POOL (main, 2026-12-27). A guard that lets a run start at
// 9,000 committed neurons is a guard that has already spent the day's margin: one wrong estimate and
// the account is over the line, and once over it everything stops for about a day - error 4006 does
// not lift at midnight. Refusing to start above 7,000 of the 10,000 leaves 3,000 of headroom for the
// day something is miscalculated.
export const START_CEILING_NEURONS = 7_000;

// THE COUNTDOWN HOLDS HEADROOM (main, 2027-01-01). The countdown is the flagship and it runs LAST in
// the UTC day, at 18:00Z, after the teasers - so a day the teasers spent heavily is a day the
// countdown is refused. Run #53 on 1 January was skipped with 7,634 neurons committed against the
// 7,000 ceiling and produced nothing, while the day failed channel-2 teaser had spent 3,829.2.
// Reserving the countdown share turns the priority into arithmetic: a non-countdown lane is refused
// at 7,000 less this reserve, and the countdown itself is still refused only at 7,000.
export const COUNTDOWN_RESERVE_NEURONS = 2_000;

// THE ONLY OTHER SPENDER WE KNOW OF (main, 2026-12-27): Cloud Palat's embeddings, 76 neurons a day,
// hard-capped by design. Everything else on this account is ours. It is a named constant rather than
// a number folded into the threshold so the next spender is added here, in one place, with a comment.
export const OTHER_DAILY_SPENDERS = { cloudPalatEmbeddings: 76 };
export function otherDailySpend() {
  return Object.values(OTHER_DAILY_SPENDERS).reduce((a, b) => a + b, 0);
}
export const DEFAULT_LEDGER_PATH = "automation-health/video-neuron-usage.json";

function todayUtc(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

export async function readLedger(ledgerPath = DEFAULT_LEDGER_PATH, now = new Date()) {
  const date = todayUtc(now);
  let text;
  try {
    text = await fs.readFile(ledgerPath, "utf8");
  } catch {
    return { date, neurons: 0, runs: [], corrupt: false, missing: true };
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { date, neurons: 0, runs: [], corrupt: true, missing: false };
  }
  if (data.date !== date) return { date, neurons: 0, runs: [], corrupt: false, missing: false };
  const neurons = Number(data.neurons);
  if (!Number.isFinite(neurons) || neurons < 0) return { date, neurons: 0, runs: [], corrupt: true, missing: false };
  return { date, neurons, runs: Array.isArray(data.runs) ? data.runs : [], calls: Array.isArray(data.calls) ? data.calls : [], corrupt: false, missing: false };
}

export async function writeLedger({ date, neurons, runs, calls }, ledgerPath = DEFAULT_LEDGER_PATH) {
  await fs.mkdir(path.dirname(ledgerPath), { recursive: true });
  const body = { date, neurons: Number(neurons.toFixed(1)), runs };
  // The per-call audit trail rides along when the caller keeps one (main, 2026-12-27).
  if (Array.isArray(calls)) body.calls = calls;
  await fs.writeFile(ledgerPath, JSON.stringify(body, null, 2) + "\n");
}

// What the pool has left for video today, after the image lane's reserve.
export function remainingForVideo(spentToday) {
  return Math.max(0, DAILY_FREE_NEURONS - IMAGE_LANE_RESERVE_NEURONS - spentToday);
}

export async function preflight({ required = VIDEO_RUN_ESTIMATE_NEURONS, reserve = 0, lane = "this lane", ledgerPath = DEFAULT_LEDGER_PATH, now = new Date() } = {}) {
  const ledger = await readLedger(ledgerPath, now);
  const committed = ledger.neurons + otherDailySpend();
  const heldBack = Math.max(0, Number(reserve) || 0);
  const ceiling = START_CEILING_NEURONS - heldBack;
  const remaining = Math.max(0, remainingForVideo(committed) - heldBack);
  if (ledger.corrupt) {
    return {
      ok: false,
      unknown: true,
      remaining,
      spent: ledger.neurons,
      required,
      reason: `${ledgerPath} is unreadable, so today's video spend is unknown - refusing to spend rather than guess`,
    };
  }
  if (committed >= ceiling) {
    const held = heldBack ? ` (${START_CEILING_NEURONS} less the ${heldBack}-neuron countdown reserve)` : "";
    return {
      ok: false,
      unknown: false,
      remaining,
      spent: ledger.neurons,
      required,
      ceiling,
      reason: `${committed.toFixed(0)} neurons committed today (${ledger.neurons.toFixed(0)} ours + ${otherDailySpend()} Cloud Palat embeddings) against a ${ceiling}-neuron start ceiling${held} of the ${DAILY_FREE_NEURONS} pool - refusing to start ${lane}`,
    };
  }
  if (remaining < required) {
    return {
      ok: false,
      unknown: false,
      remaining,
      ceiling,
      spent: ledger.neurons,
      required,
      reason: `${remaining} neurons left for video today against a ${required}-neuron run - the pool cannot afford this run`,
    };
  }
  return { ok: true, unknown: false, remaining, spent: ledger.neurons, required, ceiling, reason: `${remaining} neurons left, run needs about ${required}` };
}

export async function recordRun({ runId = null, neurons, ledgerPath = DEFAULT_LEDGER_PATH, now = new Date() } = {}) {
  const value = Number(neurons);
  if (!Number.isFinite(value) || value < 0) return { recorded: false, reason: `refusing to record ${JSON.stringify(neurons)} neurons` };
  const ledger = await readLedger(ledgerPath, now);
  const runs = ledger.runs.concat([{ runId: runId ? String(runId) : null, neurons: Number(value.toFixed(1)), at: new Date().toISOString() }]);
  await writeLedger({ date: todayUtc(now), neurons: ledger.neurons + value, runs }, ledgerPath);
  return { recorded: true, total: ledger.neurons + value };
}

// PER-CALL SPEND, NOT PER-RUN (main, 2026-12-27). A total written at the end of a run is a total that
// vanishes with the process, and the run that dies mid-way is exactly the case that matters: six
// vendor-daily-content runs failed between 05:31 and 06:53Z on 27 December having already spent about
// 800 neurons, and the ledger recorded none of it because it only ever counted the run that finished.
// Every call adds its own neurons as it completes, so a crash leaves the books complete.
export async function addCallSpend({ model = null, neurons, ledgerPath = DEFAULT_LEDGER_PATH, now = new Date() } = {}) {
  const value = Number(neurons);
  if (!Number.isFinite(value) || value < 0) return { recorded: false, reason: `refusing to record ${JSON.stringify(neurons)} neurons` };
  const ledger = await readLedger(ledgerPath, now);
  const calls = (ledger.calls || []).concat([{ model, neurons: Number(value.toFixed(4)), at: new Date().toISOString() }]);
  // The call list is the audit trail; the total is what the guard reads. Keep the list bounded so a
  // translation-heavy day cannot grow the file without limit, and never let the cap touch the total.
  const kept = calls.slice(-500);
  await writeLedger({ date: todayUtc(now), neurons: ledger.neurons + value, runs: ledger.runs || [], calls: kept }, ledgerPath);
  return { recorded: true, total: ledger.neurons + value };
}
