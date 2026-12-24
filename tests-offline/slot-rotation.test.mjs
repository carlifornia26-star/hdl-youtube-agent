// The rotation a dispatch must reproduce (main, 2026-12-25). The teaser rotates channels 1/2/4 by
// UTC day, and the rule resolves the SLOT's day, not the runner's: a run created after midnight
// belongs to the previous day's slot. A Worker dispatching at 05:20Z must therefore land on the same
// channel a 22:20Z run would have, or it invents a slot instead of filling one. This pins the
// arithmetic and the places in the workflow that carry it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const wf = readFileSync(new URL("../.github/workflows/daily-video.yml", import.meta.url), "utf8");
const CHANNELS = [1, 2, 4];

// The workflow's own rule, in JS: UTC day number since the epoch, minus one before noon.
function rotationIndex(iso) {
  const t = Date.parse(iso);
  const hour = new Date(t).getUTCHours();
  let day = Math.floor(t / 86400_000);
  if (hour < 12) day -= 1;
  return ((day % 3) + 3) % 3;
}

test("the workflow still carries the rule this test mirrors", () => {
  assert.match(wf, /CHANNELS=\(1 2 4\)/);
  assert.match(wf, /DAY=\$\(\( \$\(date -u \+%s\) \/ 86400 \)\)/);
  assert.match(wf, /if \[ "\$\(date -u \+%-H\)" -lt 12 \]; then DAY=\$\(\( DAY - 1 \)\); fi/);
  assert.match(wf, /IDX=\$\(\( DAY % 3 \)\)/);
});

test("a 05:20Z dispatch resolves the same channel as the 22:20Z run it replaces", () => {
  const scheduled = rotationIndex("2026-12-24T22:20:00Z");
  const dispatched = rotationIndex("2026-12-25T05:20:00Z");
  assert.equal(dispatched, scheduled, "a next-morning dispatch belongs to the previous day's slot");
  assert.equal(CHANNELS[dispatched], CHANNELS[scheduled]);
});

test("the rollover only applies before noon, so a late-evening run is not shifted", () => {
  assert.equal(rotationIndex("2026-12-24T22:20:00Z"), rotationIndex("2026-12-24T18:00:00Z"));
  assert.notEqual(rotationIndex("2026-12-25T13:00:00Z"), rotationIndex("2026-12-25T11:59:00Z"));
});

test("the workflow accepts channel=auto and routes it through the rotation, not the manual path", () => {
  assert.match(wf, /options: \["1", "2", "3", "4", "auto"\]/);
  assert.match(wf, /inputs\.channel \}\}" != "auto" \]/);
  assert.match(wf, /SCHEDULE="20 22 \* \* \*"/);
});

test("three consecutive slot days cover all three channels exactly once", () => {
  const days = ["2026-12-22T22:20:00Z", "2026-12-23T22:20:00Z", "2026-12-24T22:20:00Z"].map((d) => CHANNELS[rotationIndex(d)]);
  assert.deepEqual([...days].sort(), [1, 2, 4]);
});
