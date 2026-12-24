// A workflow that references a script which does not exist yet is a merge-order accident that looks
// exactly like an outage (main, 2026-12-25). Teaser run #511 ran on commit 3feadfc at 23:47Z on
// 23 Dec and died in 11 seconds, five seconds into the job, because the "Wait for today's countdown"
// step imported ./scripts/countdown-gate.js, which was not committed until 03:26Z the next morning.
// Nothing about the failure said "a file is missing from this commit"; it said ERR_MODULE_NOT_FOUND
// from [eval1], and it took reading the step log to see it.
//
// This test closes that gap for every workflow in the repo: any scripts/<name>.js a workflow names
// must exist in the same commit. It is deliberately a source check rather than a run, because the
// failure happens before any of the workflow's real work.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, existsSync } from "node:fs";

const root = new URL("..", import.meta.url);
const workflowsDir = new URL("../.github/workflows/", import.meta.url);

function workflowFiles() {
  return readdirSync(workflowsDir).filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"));
}

test("every scripts/*.js a workflow references exists in the repo", () => {
  const missing = [];
  for (const file of workflowFiles()) {
    const text = readFileSync(new URL(file, workflowsDir), "utf8");
    const refs = new Set();
    for (const m of text.matchAll(/scripts\/([A-Za-z0-9_.-]+\.js)/g)) refs.add(m[1]);
    for (const name of refs) {
      if (!existsSync(new URL(`../scripts/${name}`, import.meta.url))) missing.push(`${file} -> scripts/${name}`);
    }
  }
  assert.deepEqual(missing, [], `workflows reference scripts that do not exist:\n${missing.join("\n")}`);
});

test("the check itself catches the #511 shape", () => {
  // A guard on the guard: the regex must see a module specifier inside a node -e one-liner, which is
  // exactly how the countdown gate is imported and exactly how #511 failed.
  const sample = 'node -e \'import { countdownGate } from "./scripts/countdown-gate.js";\'';
  const refs = [...sample.matchAll(/scripts\/([A-Za-z0-9_.-]+\.js)/g)].map((m) => m[1]);
  assert.deepEqual(refs, ["countdown-gate.js"]);
  // And the module it names is the one the workflow actually uses today.
  assert.ok(existsSync(new URL("../scripts/countdown-gate.js", import.meta.url)));
});
