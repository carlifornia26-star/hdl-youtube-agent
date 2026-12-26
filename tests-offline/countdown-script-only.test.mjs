// A dry run must be a dry run (main, 2026-12-26). The dispatch input is a choice whose values are
// "true" and "false"; the script compared SCRIPT_ONLY to "1", so a dry run that got past the script
// would have gone on to fetch clips, voice them and render - the encode the slot gate holds. Run
// 51957088389 was cancelled on the spot for it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { scriptOnlyRequested } from "../scripts/countdown-video.js";

const src = readFileSync(new URL("../scripts/countdown-video.js", import.meta.url), "utf8");
const workflow = readFileSync(new URL("../.github/workflows/series-countdown.yml", import.meta.url), "utf8");

test("every form a dispatch input can take is read as script-only", () => {
  for (const v of ["1", "true", "TRUE", " True ", "yes", "on"]) {
    assert.equal(scriptOnlyRequested({ SCRIPT_ONLY: v }), true, `SCRIPT_ONLY=${v}`);
  }
  for (const v of ["0", "false", "FALSE", "", undefined]) {
    assert.equal(scriptOnlyRequested({ SCRIPT_ONLY: v }), false, `SCRIPT_ONLY=${String(v)}`);
  }
});

test("the script stops through the helper, not a literal comparison", () => {
  assert.match(src, /if \(scriptOnlyRequested\(\)\) \{/);
  assert.equal(src.includes('if (process.env.SCRIPT_ONLY === "1")'), false);
});

test("the workflow sends 1 for the true choice", () => {
  assert.match(workflow, /SCRIPT_ONLY: \$\{\{ inputs\.script_only == 'true' && '1' \|\| '0' \}\}/);
});
