// The yield history that decides the divisor (main, 2026-12-22): the lowest per-run mean the
// generator has actually produced, carried forward from run to run rather than hardcoded.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  pessimisticYield,
  recordYieldRun,
  readYieldHistory,
  writeYieldHistory,
  SCENE_YIELD_SEED_WORDS,
  SCENE_YIELD_HISTORY_LIMIT,
} from "../scripts/scene-yield.js";

test("with no history the seed stands", () => {
  assert.equal(pessimisticYield([]), SCENE_YIELD_SEED_WORDS);
  assert.equal(pessimisticYield(null), SCENE_YIELD_SEED_WORDS);
  assert.equal(pessimisticYield([{ mean: 0 }, { mean: "x" }]), SCENE_YIELD_SEED_WORDS);
});

test("the divisor is the lowest observed mean, not the average", () => {
  // The two real observations: 34.4 on 21 Dec, 24.3 on 22 Dec. The 24 is the divisor.
  assert.equal(pessimisticYield([{ mean: 34.4 }, { mean: 24.3 }]), 24.3);
  assert.equal(pessimisticYield([{ mean: 24.3 }, { mean: 31.1 }, { mean: 28 }]), 24.3);
});

test("there is no floor under the divisor, only a guard against zero", () => {
  // main, 2026-12-22: a floor of 20 was a hard stop at the bottom of the band's spiral. The guard
  // against an absurd plan is a cap on the scene count, not a floor under the yield.
  assert.equal(pessimisticYield([{ mean: 3 }]), 3);
  assert.equal(pessimisticYield([{ mean: 0.4 }]), 1);
});

test("a run appends what the generator produced and keeps the recent window", () => {
  let history = [];
  for (let i = 0; i < SCENE_YIELD_HISTORY_LIMIT + 5; i += 1) {
    history = recordYieldRun(history, { runId: String(i), scenes: 30, words: 900, mean: 24 + i, min: 11 });
  }
  assert.equal(history.length, SCENE_YIELD_HISTORY_LIMIT);
  assert.equal(history[history.length - 1].runId, String(SCENE_YIELD_HISTORY_LIMIT + 4));
  // The oldest means have rolled out, so the divisor follows the recent window.
  assert.equal(pessimisticYield(history), 24 + 5);
});

test("a missing history file is an empty history, not a failed run", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "yield-"));
  try {
    assert.deepEqual(await readYieldHistory(path.join(dir, "nope.json")), []);
    const broken = path.join(dir, "broken.json");
    await writeFile(broken, "{not json");
    assert.deepEqual(await readYieldHistory(broken), []);
    const file = path.join(dir, "scene-yield-history.json");
    const written = await writeYieldHistory(file, recordYieldRun([], { runId: "1", mean: 24.3, min: 11, scenes: 30, words: 728 }));
    const back = await readYieldHistory(file);
    assert.equal(back.length, 1);
    assert.equal(back[0].mean, 24.3);
    assert.equal(written[0].runId, "1");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("two yields are kept per run, before and after repair", () => {
  // main, 2026-12-22: the generator's own mean is the evidence of whether the model can follow an
  // instruction at all; the post-repair mean is what the run was built from. One without the other
  // hides the question.
  const [entry] = recordYieldRun([], {
    runId: "51047054642",
    scenes: 30,
    words: 728,
    mean: 24.3,
    min: 11,
    postRepairScenes: 29,
    postRepairWords: 934,
    postRepairMean: 31.1,
    finalScenes: 31,
    finalWords: 962,
    finalMean: 31.0,
  });
  assert.equal(entry.mean, 24.3);
  assert.equal(entry.min, 11);
  assert.equal(entry.postRepairMean, 31.1);
  assert.equal(entry.finalMean, 31.0);
  // The divisor still comes from the generator's own mean, not the repaired one.
  assert.equal(pessimisticYield([entry]), 24.3);
});
