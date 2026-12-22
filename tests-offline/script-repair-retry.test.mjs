// The repair call failed silently on the night it mattered most (main, 2026-12-22): run 50930706040
// logged "Unterminated string in JSON at position 18374", the script went un-repaired, and the run
// carried on as though nothing had happened. One retry with a stricter instruction, and a failure
// that is reported rather than noted.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { repairScriptQuality } from "../scripts/cf-ai.js";

const SRC = readFileSync(new URL("../scripts/cf-ai.js", import.meta.url), "utf8");

// A scene short enough to be an offender, so the repair path actually runs.
// Two scenes: the offender scan needs a script, not a single line, to judge against.
const SHORT_SCENES = [
  { line: "Too short.", visual: "a dark room" },
  { line: "Another stub line.", visual: "a window" },
];

test("a failed repair is retried once and succeeds if the retry works", async () => {
  let calls = 0;
  const ask = async () => {
    calls++;
    if (calls === 1) throw new Error("Unterminated string in JSON at position 18374");
    return [
      {
        line:
          "This opening sentence is deliberately long enough to clear the per-scene word floor, and it keeps going for a few more words so the merge accepts it as a real improvement over the stub it replaced.",
        visual: "a room at dusk",
      },
    ];
  };
  const result = await repairScriptQuality(SHORT_SCENES, { minWords: 20, requestScenes: ask });
  assert.equal(calls, 2, "the repair must be attempted twice, not once");
  assert.equal(result.failed, null, "a successful retry is not a failure");
});

test("two failures are reported as a failure, not swallowed", async () => {
  let calls = 0;
  const ask = async () => {
    calls++;
    throw new Error("Unterminated string in JSON at position 18374");
  };
  const result = await repairScriptQuality(SHORT_SCENES, { minWords: 20, requestScenes: ask });
  assert.equal(calls, 2, "exactly one retry, never a loop");
  assert.ok(result.failed && /Unterminated string/.test(result.failed), "the failure reason must come back to the caller");
  assert.equal(result.scenes, SHORT_SCENES, "the script is left exactly as it was");
});

test("the retry prompt asks for bare JSON and both pipelines record the failure", () => {
  assert.match(SRC, /reply with ONE JSON object and nothing else/);
  assert.match(SRC, /SCRIPT REPAIR FAILED/);
  for (const [name, path] of [["countdown", "../scripts/countdown-video.js"], ["teaser", "../scripts/generate-video.js"]]) {
    const src = readFileSync(new URL(path, import.meta.url), "utf8");
    assert.match(src, /script_repair_failed: scriptRepairFailure/, `${name} must record the failure in its manifest entry`);
    assert.match(src, /SCRIPT REPAIR FAILED/, `${name} must log it as a failure`);
  }
});
