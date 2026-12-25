// A countdown that finishes without publishing must not pass silently (main, 2026-12-25). The
// allowance gate can skip the render job, the run concludes green, and the teaser's ordering gate
// reads a green run as "the day's countdown is done". The gate stays on finished - a failed countdown
// must not take the whole day down - but the silence ends: a green countdown with a skipped job opens
// an issue naming what was skipped, and a green countdown that published says nothing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const wf = readFileSync(new URL("../.github/workflows/pipeline-alert.yml", import.meta.url), "utf8");

test("the job now also reviews a successful countdown", () => {
  assert.match(wf, /github\.event\.workflow_run\.conclusion == 'failure' \|\|/);
  assert.match(wf, /conclusion == 'success' && contains\(github\.event\.workflow_run\.name, 'Countdown'\)/);
});

test("the new step runs only on success, and the failure step only on failure", () => {
  assert.match(wf, /- name: Countdown finished without publishing\n        if: github\.event\.workflow_run\.conclusion == 'success'/);
  assert.match(wf, /- name: Open or update the alert issue\n        if: github\.event\.workflow_run\.conclusion == 'failure'/);
});

test("a green run with nothing skipped exits quietly - publishing is the normal case", () => {
  assert.match(wf, /if \[ -z "\$SKIPPED" \] \|\| \[ "\$SKIPPED" = "null" \]; then/);
  assert.match(wf, /finished with nothing skipped - a video was published\. No alert\./);
});

test("a green run with a skipped job opens an issue that says what was skipped", () => {
  assert.match(wf, /TITLE="Pipeline alert: channel 3 countdown finished without publishing \$SLOT_DATE"/);
  assert.match(wf, /Finished green without a video\./);
  assert.match(wf, /select\(\.conclusion=="skipped"\) \| \.name/);
  assert.match(wf, /The teaser ordering gate reads a finished countdown as satisfied/);
});

test("the failure path is untouched", () => {
  assert.match(wf, /TITLE="Pipeline alert: \$LANE missed \$SLOT_DATE"/);
  assert.match(wf, /Failed step: %s/);
  assert.match(wf, /select\(\.conclusion=="failure"\) \| \.name/);
});

test("the title names the slot's day, and the body carries the run's created-at", () => {
  // The 24 December teaser was reported as "missed 2026-12-25" because the title used the day the
  // alert ran. Before noon UTC a run belongs to the previous day's slot, the same rollover the
  // rotation uses.
  assert.match(wf, /CREATED="\$\{\{ github\.event\.workflow_run\.created_at \}\}"/);
  assert.match(wf, /if \[ "\$CREATED_HOUR" -lt 12 \]; then SLOT_DATE="\$\(date -u -d "\$CREATED_DATE -1 day" \+%Y-%m-%d\)"; fi/);
  assert.match(wf, /Created: %s/);
  assert.match(wf, /"\$\{HEAD_SHA:0:7\}" "\$CREATED"\)"/);
});
