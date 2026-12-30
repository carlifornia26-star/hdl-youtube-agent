#!/usr/bin/env node
// Merge the two state files that every channel's run writes, after a rebase conflict.
//
// Why this exists: automation-health/video-neuron-usage.json and scene-yield-history.json are
// shared across channels. Two runs on different channels are both allowed to publish (the slot
// guard is per channel, and rightly so), but both append to these files. When their pushes land
// close together the second one rebases onto a file it also changed, and `git rebase` stops with
// a conflict. The old behaviour was to exit 1 and lose that run's state.
//
// These files are accumulate-only, so they can be merged without guessing:
//   - arrays are unioned by their identity key (runId, id, or the whole record)
//   - objects are merged key by key, recursing
//   - a scalar that differs on both sides keeps origin's value, and the discarded value is written
//     to automation-health/state-merge-conflicts.json in the repo. A note in a workflow log that
//     nobody reads is not a record: that file is committed with the state, so the next report can
//     name it and a person can see what was dropped and why.
//   - video-neuron-usage.json's `neurons` total is recomputed from its own `calls` after the
//     merge, because two runs' calls are disjoint and the total is their sum
//
// Usage inside a conflicted rebase:
//   node scripts/merge-shared-state.mjs <path>
// It reads stage 2 (ours) and stage 3 (theirs) from the index, writes the merged file into the
// working tree, and exits 0. It does not run `git add` or `git rebase --continue`.

import { execFileSync } from "node:child_process";
import fs from "node:fs";

const IDENTITY_KEYS = ["runId", "id", "messageId", "video_id", "key"];
const TIME_KEYS = ["recordedAt", "at", "ts", "date"];

export function identityOf(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const key of IDENTITY_KEYS) {
      if (value[key] !== undefined && value[key] !== null) {
        return `${key}:${value[key]}`;
      }
    }
  }
  return `json:${JSON.stringify(value)}`;
}

function timeOf(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const key of TIME_KEYS) {
      if (typeof value[key] === "string") {
        return value[key];
      }
    }
  }
  return "";
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function unionArrays(ours, theirs, path, conflicts) {
  const byIdentity = new Map();
  for (const item of theirs) {
    byIdentity.set(identityOf(item), item);
  }
  for (const item of ours) {
    const key = identityOf(item);
    if (!byIdentity.has(key)) {
      byIdentity.set(key, item);
    } else {
      const existing = byIdentity.get(key);
      if (JSON.stringify(existing) !== JSON.stringify(item)) {
        byIdentity.set(key, mergeValues(item, existing, `${path}[${key}]`, conflicts));
      }
    }
  }
  const merged = [...byIdentity.values()];
  if (merged.every((item) => timeOf(item))) {
    merged.sort((a, b) => (timeOf(a) < timeOf(b) ? -1 : timeOf(a) > timeOf(b) ? 1 : 0));
  }
  return merged;
}

export function mergeValues(ours, theirs, path, conflicts) {
  if (JSON.stringify(ours) === JSON.stringify(theirs)) {
    return theirs;
  }
  if (Array.isArray(ours) && Array.isArray(theirs)) {
    return unionArrays(ours, theirs, path, conflicts);
  }
  if (isPlainObject(ours) && isPlainObject(theirs)) {
    const merged = {};
    for (const key of new Set([...Object.keys(theirs), ...Object.keys(ours)])) {
      const inOurs = Object.prototype.hasOwnProperty.call(ours, key);
      const inTheirs = Object.prototype.hasOwnProperty.call(theirs, key);
      if (inOurs && !inTheirs) {
        merged[key] = ours[key];
      } else if (!inOurs && inTheirs) {
        merged[key] = theirs[key];
      } else {
        merged[key] = mergeValues(ours[key], theirs[key], `${path}.${key}`, conflicts);
      }
    }
    return merged;
  }
  conflicts.push({ path, kept: theirs, discarded: ours });
  return theirs;
}

export function mergeNeuronUsage(ours, theirs, conflicts) {
  const merged = mergeValues(ours, theirs, "video-neuron-usage", conflicts);
  if (isPlainObject(merged) && Array.isArray(merged.calls)) {
    const total = merged.calls.reduce((sum, call) => sum + (Number(call?.neurons) || 0), 0);
    const rounded = Math.round(total * 10) / 10;
    if (Number(merged.neurons) !== rounded) {
      conflicts.push({
        path: "video-neuron-usage.neurons",
        kept: rounded,
        discarded: merged.neurons,
        note: "recomputed as the sum of the merged calls; two runs' calls are disjoint",
      });
      merged.neurons = rounded;
    }
  }
  return merged;
}

export function mergeFile(path, ours, theirs) {
  const conflicts = [];
  let merged;
  if (Array.isArray(ours) && Array.isArray(theirs)) {
    merged = unionArrays(ours, theirs, path, conflicts);
  } else if (isPlainObject(ours) && isPlainObject(theirs)) {
    merged =
      path.endsWith("video-neuron-usage.json")
        ? mergeNeuronUsage(ours, theirs, conflicts)
        : mergeValues(ours, theirs, path, conflicts);
  } else {
    throw new Error(
      `${path}: refusing to merge values that are not both arrays or both objects (ours ${typeof ours}, theirs ${typeof theirs})`
    );
  }
  return { merged, conflicts };
}

function readStage(stage, path) {
  try {
    const text = execFileSync("git", ["show", `:${stage}:${path}`], { encoding: "utf8" });
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${path}: could not read index stage ${stage}: ${error.message}`);
  }
}

export const CONFLICT_RECORD_PATH = "automation-health/state-merge-conflicts.json";
const CONFLICT_RECORD_LIMIT = 50;

// Append this merge to the repo's conflict record. Written into the working tree so the workflow
// can stage it with the merged file; it lands on main with the state, not only in the run log.
export function recordConflicts(path, conflicts, runId, filePath = CONFLICT_RECORD_PATH) {
  if (conflicts.length === 0) {
    return null;
  }
  let existing = [];
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (Array.isArray(parsed)) {
      existing = parsed;
    }
  } catch {
    existing = [];
  }
  existing.push({
    at: new Date().toISOString(),
    run: runId || process.env.GITHUB_RUN_ID || null,
    workflow: process.env.GITHUB_WORKFLOW || null,
    file: path,
    conflicts,
    note: "a value on one side of a rebase was dropped. The kept value is origin's; the discarded value is recorded here rather than lost.",
  });
  const trimmed = existing.slice(-CONFLICT_RECORD_LIMIT);
  fs.mkdirSync(filePath.split("/").slice(0, -1).join("/") || ".", { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(trimmed, null, 2) + "\n");
  return filePath;
}

function main(argv) {
  const path = argv[2];
  if (!path) {
    console.error("usage: node scripts/merge-shared-state.mjs <path>");
    process.exit(2);
  }

  let ours;
  let theirs;
  try {
    ours = readStage(2, path);
    theirs = readStage(3, path);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }

  let result;
  try {
    result = mergeFile(path, ours, theirs);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }

  fs.writeFileSync(path, JSON.stringify(result.merged, null, 2) + "\n");

  const recordPath = recordConflicts(path, result.conflicts, process.env.GITHUB_RUN_ID);

  for (const conflict of result.conflicts) {
    console.error(`merge conflict resolved: ${JSON.stringify(conflict)}`);
  }
  if (recordPath) {
    console.error(`recorded in ${recordPath} - commit it with the merged file`);
  }
  console.log(
    `${path}: merged ${result.conflicts.length === 0 ? "cleanly" : `with ${result.conflicts.length} recorded conflict(s)`}`
  );
}

if (process.argv[1] && process.argv[1].endsWith("merge-shared-state.mjs")) {
  main(process.argv);
}
