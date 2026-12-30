// Offline tests for scripts/merge-shared-state.mjs.
//
// These files are written by every channel's run, so a conflict here is the normal case when two
// channels publish at the same time, not an exotic one. Each case below is a shape that has either
// happened in a run log or would silently lose a run's numbers if it were handled by a plain
// "take origin" resolution.

import test from "node:test";
import assert from "node:assert/strict";

import { mergeFile, mergeValues, identityOf } from "../scripts/merge-shared-state.mjs";

test("scene-yield-history: two runs' records both survive, sorted by time", () => {
  const ours = [
    { runId: "519", recordedAt: "2026-12-30T03:50:00.000Z", finalWords: 761 },
  ];
  const theirs = [
    { runId: "518", recordedAt: "2026-12-30T03:40:00.000Z", finalWords: 902 },
    { runId: "520", recordedAt: "2026-12-30T04:10:00.000Z", finalWords: 655 },
  ];

  const { merged, conflicts } = mergeFile("scene-yield-history.json", ours, theirs);

  assert.deepEqual(
    merged.map((record) => record.runId),
    ["518", "519", "520"]
  );
  assert.equal(merged.length, 3);
  assert.equal(conflicts.length, 0);
});

test("scene-yield-history: the same runId on both sides is not duplicated", () => {
  const record = { runId: "519", recordedAt: "2026-12-30T03:50:00.000Z", finalWords: 761 };
  const { merged } = mergeFile("scene-yield-history.json", [record], [record]);
  assert.equal(merged.length, 1);
});

test("video-neuron-usage: two runs' calls both survive and the total is recomputed", () => {
  const ours = {
    date: "2026-12-30",
    neurons: 2400,
    runs: [{ runId: "519", neurons: 2400 }],
    calls: [
      { model: "m", neurons: 1400, at: "2026-12-30T03:40:00.000Z" },
      { model: "m", neurons: 1000, at: "2026-12-30T03:41:00.000Z" },
    ],
  };
  const theirs = {
    date: "2026-12-30",
    neurons: 1964,
    runs: [{ runId: "518", neurons: 1964 }],
    calls: [{ model: "m", neurons: 1964, at: "2026-12-30T03:30:00.000Z" }],
  };

  const { merged, conflicts } = mergeFile("automation-health/video-neuron-usage.json", ours, theirs);

  assert.equal(merged.calls.length, 3, "no call is lost");
  assert.equal(merged.runs.length, 2, "no run record is lost");
  assert.equal(merged.neurons, 4364, "total is the sum of the merged calls");
  assert.ok(
    conflicts.some((conflict) => conflict.path === "video-neuron-usage.neurons"),
    "the recomputed total is reported, not applied silently"
  );
});

test("video-neuron-usage: an identical total on both sides is not a conflict", () => {
  const same = {
    date: "2026-12-30",
    neurons: 1964,
    runs: [{ runId: "518", neurons: 1964 }],
    calls: [{ model: "m", neurons: 1964, at: "2026-12-30T03:30:00.000Z" }],
  };
  const { merged, conflicts } = mergeFile(
    "automation-health/video-neuron-usage.json",
    same,
    same
  );
  assert.equal(merged.neurons, 1964);
  assert.equal(conflicts.length, 0);
});

test("a scalar that differs keeps origin's value and is reported with both values", () => {
  const conflicts = [];
  const merged = mergeValues({ date: "2026-12-30", note: "ours" }, { date: "2026-12-31", note: "theirs" }, "f", conflicts);

  assert.equal(merged.date, "2026-12-31", "origin wins on a genuine scalar disagreement");
  const reported = conflicts.find((conflict) => conflict.path === "f.date");
  assert.deepEqual(reported.discarded, "2026-12-30", "the discarded value is kept in the log");
  assert.deepEqual(reported.kept, "2026-12-31");
});

test("a key present on only one side is kept", () => {
  const { merged } = mergeFile("scene-yield-history.json", [{ runId: "1", oursOnly: true }], [{ runId: "2", theirsOnly: true }]);
  assert.equal(merged.length, 2);
  assert.equal(merged.find((r) => r.runId === "1").oursOnly, true);
  assert.equal(merged.find((r) => r.runId === "2").theirsOnly, true);
});

test("a shape that is not two arrays or two objects is refused, not guessed", () => {
  assert.throws(() => mergeFile("f.json", [1], { a: 1 }), /refusing to merge/);
  assert.throws(() => mergeFile("f.json", "text", "text"), /refusing to merge/);
});

test("identity falls back to the whole record when there is no id field", () => {
  assert.equal(identityOf({ a: 1 }), 'json:{"a":1}');
  assert.equal(identityOf({ runId: "9" }), "runId:9");
});

test("a dropped scalar is written to the repo's conflict record, not only to the log", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const nodePath = await import("node:path");
  const { recordConflicts, CONFLICT_RECORD_PATH } = await import("../scripts/merge-shared-state.mjs");

  const dir = fs.mkdtempSync(nodePath.join(os.tmpdir(), "merge-record-"));
  const recordPath = nodePath.join(dir, "state-merge-conflicts.json");

  const conflicts = [{ path: "f.date", kept: "2026-12-31", discarded: "2026-12-30" }];
  const written = recordConflicts("scene-yield-history.json", conflicts, "519", recordPath);

  assert.equal(written, recordPath);
  const parsed = JSON.parse(fs.readFileSync(recordPath, "utf8"));
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].run, "519");
  assert.equal(parsed[0].file, "scene-yield-history.json");
  assert.deepEqual(parsed[0].conflicts[0].discarded, "2026-12-30", "the dropped value survives in the repo");

  // a second merge appends rather than overwriting
  recordConflicts("automation-health/video-neuron-usage.json", conflicts, "520", recordPath);
  const after = JSON.parse(fs.readFileSync(recordPath, "utf8"));
  assert.equal(after.length, 2);

  // a clean merge writes nothing
  assert.equal(recordConflicts("scene-yield-history.json", [], "521", recordPath), null);
  assert.equal(JSON.parse(fs.readFileSync(recordPath, "utf8")).length, 2);

  assert.equal(CONFLICT_RECORD_PATH, "automation-health/state-merge-conflicts.json");
});
