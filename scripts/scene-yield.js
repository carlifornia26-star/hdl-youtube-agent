// Scene yield history (main, 2026-12-22).
//
// The generator does not honour the 40-55 word band it is given. Three observed runs wrote 34.4,
// 24.3 and 31.1 words a scene (the last after the repair pass had already lifted it). Deriving the
// scene count from a nominal 50 words a scene therefore planned 30 scenes for a 1,485-word budget,
// delivered 962 words, encoded 368.6s against a 480s floor, and run 51047054642 refused to publish.
//
// Main's instruction: derive from the PESSIMISTIC yield, not the mean, because the risk is
// asymmetric. Undershoot fails the run and produces nothing; overshoot is trimmed cleanly by the
// speech ceiling, and a 480-second target with a little too much script is still a video. So the
// divisor is the LOWEST per-run mean observed, it is read from a recorded history that every run
// appends to, and it drifts with the model instead of being hardcoded blind.
import fs from "node:fs/promises";

// Never divide by less than this. A pathological run that wrote two words a scene must not plan
// two hundred scenes; below the floor the divisor stops moving and the run is shaped by the budget.
export const SCENE_YIELD_FLOOR_WORDS = 20;
export const SCENE_YIELD_HISTORY_LIMIT = 20;
// Seed used only until a history exists: run 51047054642's pre-repair mean (24.3), the lowest the
// generator has been observed to produce. The first run after this change is not blind.
export const SCENE_YIELD_SEED_WORDS = 24;

// A recorded history is a JSON array. A missing or unreadable file is an empty history, never a
// failed run: a first run, or a corrupted state file, must still be able to produce a video.
export async function readYieldHistory(filePath) {
  try {
    const parsed = JSON.parse(await fs.readFile(filePath, "utf8"));
    return Array.isArray(parsed) ? parsed.filter((r) => r && Number.isFinite(Number(r.mean))) : [];
  } catch {
    return [];
  }
}

export async function writeYieldHistory(filePath, history) {
  await fs.writeFile(filePath, `${JSON.stringify(history, null, 2)}\n`);
  return history;
}

// The divisor: the lowest per-run mean the generator has actually produced, floored so one broken
// run cannot blow the plan up. No history yet means the seed.
export function pessimisticYield(history) {
  const means = (history || [])
    .map((r) => Number(r && r.mean))
    .filter((n) => Number.isFinite(n) && n > 0);
  if (!means.length) return SCENE_YIELD_SEED_WORDS;
  return Math.max(SCENE_YIELD_FLOOR_WORDS, Math.min(...means));
}

// What each run records: what the GENERATOR produced (before the repair rescues it) is the yield;
// the final numbers after repair and scene insertion are kept alongside for the log and for a
// later look at whether the instruction can be made to stick.
export function recordYieldRun(history, entry) {
  const list = Array.isArray(history) ? history.slice() : [];
  list.push({
    runId: entry.runId ?? null,
    recordedAt: entry.recordedAt || new Date().toISOString(),
    scenes: Number(entry.scenes) || 0,
    words: Number(entry.words) || 0,
    mean: Number(entry.mean) || 0,
    min: Number(entry.min) || 0,
    postRepairScenes: Number(entry.postRepairScenes) || 0,
    postRepairWords: Number(entry.postRepairWords) || 0,
    postRepairMean: Number(entry.postRepairMean) || 0,
    finalScenes: Number(entry.finalScenes) || 0,
    finalWords: Number(entry.finalWords) || 0,
    finalMean: Number(entry.finalMean) || 0,
  });
  return list.slice(-SCENE_YIELD_HISTORY_LIMIT);
}
