// Offline test for the video-lane neuron guard (main, 2026-12-24).
//
// The failure it exists for: the pool is 10,000 neurons a day for the whole account, a video run
// costs about 2,925, and a run that cannot afford itself used to die mid-render on a 429/4006.
// These tests pin the two things that make the guard trustworthy: it never guesses on a corrupt
// ledger, and it never counts yesterday's spend against today.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  DAILY_FREE_NEURONS, IMAGE_LANE_RESERVE_NEURONS, VIDEO_RUN_ESTIMATE_NEURONS,
  preflight, readLedger, recordRun, remainingForVideo,
} from "../scripts/neuron-budget.js";

async function tmpLedger() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "neuron-budget-"));
  return path.join(dir, "usage.json");
}

test("a missing ledger is a clean day", async () => {
  const ledgerPath = await tmpLedger();
  const l = await readLedger(ledgerPath);
  assert.equal(l.neurons, 0);
  assert.equal(l.corrupt, false);
  assert.equal(l.missing, true);
});

test("the image lane's reserve is subtracted before video gets anything", () => {
  assert.equal(remainingForVideo(0), DAILY_FREE_NEURONS - IMAGE_LANE_RESERVE_NEURONS);
  assert.equal(remainingForVideo(9000), 0);
});

test("a run is allowed when the pool can afford it and refused when it cannot", async () => {
  const ledgerPath = await tmpLedger();
  const fresh = await preflight({ ledgerPath });
  assert.equal(fresh.ok, true);

  await recordRun({ runId: "1", neurons: 2925, ledgerPath });
  await recordRun({ runId: "2", neurons: 2925, ledgerPath });
  const afterTwo = await preflight({ ledgerPath });
  assert.equal(afterTwo.ok, true, "two runs still leave room for a third");
  assert.equal(afterTwo.spent, 5850);

  await recordRun({ runId: "3", neurons: 2925, ledgerPath });
  const afterThree = await preflight({ ledgerPath });
  assert.equal(afterThree.ok, false);
  assert.match(afterThree.reason, /cannot afford this run/);
  assert.equal(afterThree.remaining, DAILY_FREE_NEURONS - IMAGE_LANE_RESERVE_NEURONS - 8775);
});

test("a corrupt ledger is refused, not treated as empty", async () => {
  const ledgerPath = await tmpLedger();
  await fs.writeFile(ledgerPath, "{ this is not json");
  const result = await preflight({ ledgerPath });
  assert.equal(result.ok, false);
  assert.equal(result.unknown, true);
  assert.match(result.reason, /unreadable/);
});

test("yesterday's spend does not count against today", async () => {
  const ledgerPath = await tmpLedger();
  await fs.writeFile(ledgerPath, JSON.stringify({ date: "2026-12-23", neurons: 9500, runs: [] }));
  const result = await preflight({ ledgerPath });
  assert.equal(result.ok, true);
  assert.equal(result.spent, 0);
});

test("a nonsense neuron count is refused rather than recorded", async () => {
  const ledgerPath = await tmpLedger();
  const bad = await recordRun({ neurons: NaN, ledgerPath });
  assert.equal(bad.recorded, false);
  const l = await readLedger(ledgerPath);
  assert.equal(l.neurons, 0);
});

test("recording accumulates and keeps the run ids", async () => {
  const ledgerPath = await tmpLedger();
  await recordRun({ runId: "511", neurons: 1200, ledgerPath });
  await recordRun({ runId: "512", neurons: 300.5, ledgerPath });
  const l = await readLedger(ledgerPath);
  assert.equal(l.neurons, 1500.5);
  assert.deepEqual(l.runs.map((r) => r.runId), ["511", "512"]);
});

test("the guard's own estimate is the figure the workflow comments use", () => {
  assert.equal(VIDEO_RUN_ESTIMATE_NEURONS, 2925);
});
