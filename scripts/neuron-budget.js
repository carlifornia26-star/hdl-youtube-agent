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
  return { date, neurons, runs: Array.isArray(data.runs) ? data.runs : [], corrupt: false, missing: false };
}

export async function writeLedger({ date, neurons, runs }, ledgerPath = DEFAULT_LEDGER_PATH) {
  await fs.mkdir(path.dirname(ledgerPath), { recursive: true });
  await fs.writeFile(ledgerPath, JSON.stringify({ date, neurons: Number(neurons.toFixed(1)), runs }, null, 2) + "\n");
}

// What the pool has left for video today, after the image lane's reserve.
export function remainingForVideo(spentToday) {
  return Math.max(0, DAILY_FREE_NEURONS - IMAGE_LANE_RESERVE_NEURONS - spentToday);
}

export async function preflight({ required = VIDEO_RUN_ESTIMATE_NEURONS, ledgerPath = DEFAULT_LEDGER_PATH, now = new Date() } = {}) {
  const ledger = await readLedger(ledgerPath, now);
  const remaining = remainingForVideo(ledger.neurons);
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
  if (remaining < required) {
    return {
      ok: false,
      unknown: false,
      remaining,
      spent: ledger.neurons,
      required,
      reason: `${remaining} neurons left for video today against a ${required}-neuron run - the pool cannot afford this run`,
    };
  }
  return { ok: true, unknown: false, remaining, spent: ledger.neurons, required, reason: `${remaining} neurons left, run needs about ${required}` };
}

export async function recordRun({ runId = null, neurons, ledgerPath = DEFAULT_LEDGER_PATH, now = new Date() } = {}) {
  const value = Number(neurons);
  if (!Number.isFinite(value) || value < 0) return { recorded: false, reason: `refusing to record ${JSON.stringify(neurons)} neurons` };
  const ledger = await readLedger(ledgerPath, now);
  const runs = ledger.runs.concat([{ runId: runId ? String(runId) : null, neurons: Number(value.toFixed(1)), at: new Date().toISOString() }]);
  await writeLedger({ date: todayUtc(now), neurons: ledger.neurons + value, runs }, ledgerPath);
  return { recorded: true, total: ledger.neurons + value };
}
