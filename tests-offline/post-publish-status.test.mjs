import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// main, 2026-12-21: run 50252179769 published ISpggIpktjo and then exited 1 on caption debt.
// A published run must report success, and any later break must be named in the log.
const src = readFileSync(new URL("../scripts/generate-video.js", import.meta.url), "utf8");

test("the main upload and the Short both record the publish", () => {
  assert.match(src, /const PUBLISHED = \{ videoIds: \[\] \};/);
  // 2026-12-30: the push moved into recordUploadedId, which also writes the id to disk so a
  // cancelled run can schedule what it already uploaded. The publish is still recorded here.
  assert.match(src, /const uploaded = await uploadVideo\(\{[\s\S]{0,800}?\}\);\s*\n\s*recordUploadedId\(uploaded\.id\);/);
  assert.match(src, /function recordUploadedId\(id\) \{\s*\n\s*PUBLISHED\.videoIds\.push\(id\);/);
  assert.match(src, /shortVideoId = uploadedShort\.id;[\s\S]{0,200}?recordUploadedId\(shortVideoId\);/);
});

test("a failure after the publish keeps exit status 0 and names the break", () => {
  const handler = src.split("main()\n  .catch((err) => {")[1].split("  .finally(")[0];
  assert.match(handler, /if \(PUBLISHED\.videoIds\.length\) \{/);
  assert.match(handler, /POST-PUBLISH FAILURE/);
  assert.match(handler, /return;/);
  // The failure path before any publish is unchanged.
  assert.match(handler, /console\.error\(err\);\s*\n\s*process\.exitCode = 1;/);
});

test("narrow caption debt publishes with a note; broad debt refuses", () => {
  // main, 2027-01-01: a single non-English track failing is debt to repair, not a lost slot;
  // quota exhaustion or most tracks missing holds both videos private with no publishAt.
  const gate = src.split("// CAPTION_PUBLICATION_GATE_BEGIN")[1].split("// CAPTION_PUBLICATION_GATE_END")[0];
  assert.doesNotMatch(gate, /^\s*process\.exitCode = 1;$/m);
  assert.match(gate, /CAPTION DEBT \(published, run still successful\)/);
  assert.match(gate, /Caption publication gate: \$\{quotaHit \? "the YouTube caption quota was exhausted this run" : "most localized caption tracks are missing"\}/);
  assert.match(gate, /holding both PRIVATE with no publishAt/);
});
