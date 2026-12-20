// Offline guard for the 2026-12-20 piper smoke test (main): the daily video narrates in English now,
// so the piper voices need their own check that costs no neurons and no video run. These tests are
// source-level on purpose - the workflow and the script must keep doing the thing that makes the
// test worth having: read the voice list from the pipeline itself, and judge level, length and rate.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const wf = readFileSync(new URL("../.github/workflows/piper-smoke.yml", import.meta.url), "utf8");
const py = readFileSync(new URL("../scripts/piper-smoke.py", import.meta.url), "utf8");

test("it runs every day, and can also be dispatched by hand", () => {
  assert.match(wf, /- cron: "0 5 \* \* \*"/);
  assert.match(wf, /workflow_dispatch:/);
});

test("the voice list comes from the pipeline, never a second copy in the workflow", () => {
  assert.match(wf, /import\('\.\/scripts\/piper-voices\.js'\)\.then\(m => console\.log\(JSON\.stringify\(m\.PIPER_LANG_VOICES\)\)\)/);
  // and that module must stay dependency-free, or the job fails on a runner with no npm install
  const voices = readFileSync(new URL("../scripts/piper-voices.js", import.meta.url), "utf8");
  assert.doesNotMatch(voices, /^import /m);
  assert.match(wf, /python3 scripts\/piper-smoke\.py "\$RUNNER_TEMP\/voices\.json"/);
  // no piper voice id may be hardcoded in the workflow - that is how the two lists drift apart
  assert.doesNotMatch(wf, /[a-z]{2}_[A-Z]{2}-[a-z]+-(x_low|low|medium|high)/);
});

test("it costs no Workers AI call, no render and no upload", () => {
  // Checked as concrete constructs, not words: the comments legitimately say "no upload".
  assert.doesNotMatch(wf, /CF_API_TOKEN/);
  assert.doesNotMatch(wf, /npm run generate/);
  assert.doesNotMatch(wf, /upload-artifact/);
  assert.doesNotMatch(wf, /youtube/i);
});

test("the script judges level, length, sample rate and the voice's own config", () => {
  assert.match(py, /MIN_PEAK, MIN_RMS = /);
  assert.match(py, /MIN_SECONDS, MAX_SECONDS = /);
  assert.match(py, /if stats\["peak"\] < MIN_PEAK:/);
  assert.match(py, /if stats\["rms"\] < MIN_RMS:/);
  assert.match(py, /is outside \{MIN_SECONDS/);
  assert.match(py, /does not match the voice config's/);
});

test("a crash or an empty run is a failure, never a silent pass", () => {
  assert.match(py, /except Exception as error:  # a crash is a failure, never a skip/);
  assert.match(py, /refusing to report a pass/);
});

test("the checks themselves are tested (silence, truncation, wrong rate)", () => {
  assert.match(py, /def self_test\(\):/);
  assert.match(py, /--self-test/);
});
