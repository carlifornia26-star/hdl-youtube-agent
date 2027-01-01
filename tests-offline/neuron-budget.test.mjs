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
  START_CEILING_NEURONS, COUNTDOWN_RESERVE_NEURONS, OTHER_DAILY_SPENDERS, otherDailySpend,
  addCallSpend, preflight, readLedger, recordRun, remainingForVideo,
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

  // THE START CEILING IS 7,000 NOW (main, 2026-12-27), so the third run is refused before the pool
  // arithmetic even matters: 8,775 committed against a 7,000 start ceiling.
  await recordRun({ runId: "3", neurons: 2925, ledgerPath });
  const afterThree = await preflight({ ledgerPath });
  assert.equal(afterThree.ok, false);
  assert.match(afterThree.reason, /start ceiling/);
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

test("the start ceiling is 7,000 of the 10,000 pool, and the only other spender is named", () => {
  assert.equal(START_CEILING_NEURONS, 7000);
  assert.equal(DAILY_FREE_NEURONS - START_CEILING_NEURONS, 3000, "3,000 of headroom for a miscalculation");
  // Cloud Palat's embeddings: 76 a day, hard-capped by design. Everything else on the account is ours.
  assert.deepEqual(OTHER_DAILY_SPENDERS, { cloudPalatEmbeddings: 76 });
  assert.equal(otherDailySpend(), 76);
});

test("a day at the ceiling is refused even though the pool would still serve it", async () => {
  const ledgerPath = await tmpLedger();
  await recordRun({ runId: "1", neurons: 7000 - otherDailySpend(), ledgerPath });
  const at = await preflight({ ledgerPath });
  assert.equal(at.ok, false, "7,000 committed is the ceiling, not a budget to spend up to");
  assert.match(at.reason, /Cloud Palat/);
  const below = await tmpLedger();
  await recordRun({ runId: "1", neurons: 5500, ledgerPath: below });
  assert.equal((await preflight({ ledgerPath: below })).ok, true);
});

test("spend is written per call, so a run that dies mid-way still has books", async () => {
  const ledgerPath = await tmpLedger();
  await addCallSpend({ model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast", neurons: 12.5, ledgerPath });
  await addCallSpend({ model: "@cf/meta/llama-3.1-8b-instruct-fast", neurons: 3.25, ledgerPath });
  const l = await readLedger(ledgerPath);
  // The ledger stores one decimal place, so 12.5 + 3.25 lands at 15.8; the calls keep the exact figures.
  assert.equal(l.neurons, 15.8);
  assert.equal(l.calls.length, 2);
  assert.equal(l.calls[1].model, "@cf/meta/llama-3.1-8b-instruct-fast");
  const bad = await addCallSpend({ neurons: NaN, ledgerPath });
  assert.equal(bad.recorded, false);
});

test("every AI call adds its own neurons when the lane names a ledger", async () => {
  const ledgerPath = await tmpLedger();
  const before = process.env.AI_SPEND_LEDGER;
  process.env.AI_SPEND_LEDGER = ledgerPath;
  try {
    const { recordAiCall, flushSpendWrites } = await import("../scripts/cf-ai.js");
    recordAiCall("@cf/meta/llama-3.3-70b-instruct-fp8-fast", { usage: { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500 } });
    await flushSpendWrites();
    const l = await readLedger(ledgerPath);
    // 1,000 prompt + 500 completion at the published 70B rates: 0.026668 + 0.1024025 per 1k tokens.
    assert.ok(l.neurons > 0, `recorded ${l.neurons}`);
    assert.equal(l.calls.length, 1);
  } finally {
    if (before === undefined) delete process.env.AI_SPEND_LEDGER;
    else process.env.AI_SPEND_LEDGER = before;
  }
});

test("the countdown reserve refuses the teaser at 5,000 while the countdown may still start", async () => {
  // Run #53 on 1 January: 7,634 committed against a 7,000 ceiling, so the countdown was skipped and
  // the day produced nothing, while the failed channel-2 teaser had spent 3,829.2. The reserve puts
  // the countdown share beyond the teaser reach.
  const ledgerPath = await tmpLedger();
  await recordRun({ neurons: 5_500 - otherDailySpend(), ledgerPath });
  const teaser = await preflight({ reserve: COUNTDOWN_RESERVE_NEURONS, lane: "the teaser", ledgerPath });
  assert.equal(teaser.ok, false);
  assert.match(teaser.reason, /countdown reserve/);
  assert.match(teaser.reason, /the teaser/);
  assert.equal(teaser.ceiling, START_CEILING_NEURONS - COUNTDOWN_RESERVE_NEURONS);
  const countdown = await preflight({ ledgerPath });
  assert.equal(countdown.ok, true);
  assert.equal(countdown.ceiling, START_CEILING_NEURONS);
});

test("below the reserved ceiling the teaser still starts", async () => {
  const ledgerPath = await tmpLedger();
  await recordRun({ neurons: 3_000 - otherDailySpend(), ledgerPath });
  const teaser = await preflight({ reserve: COUNTDOWN_RESERVE_NEURONS, lane: "the teaser", ledgerPath });
  assert.equal(teaser.ok, true);
});

test("the reserve is subtracted from what is left, not only from the ceiling", async () => {
  const ledgerPath = await tmpLedger();
  await recordRun({ neurons: 4_800 - otherDailySpend(), ledgerPath });
  const teaser = await preflight({ reserve: COUNTDOWN_RESERVE_NEURONS, lane: "the teaser", ledgerPath });
  assert.equal(teaser.ok, false);
  assert.match(teaser.reason, /cannot afford this run/);
});
