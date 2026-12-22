// The trailer path uploaded with no format probe at all, which is how a 30 fps master could publish
// against the owner's 2026-11-25 rule of 1080p at 60 fps or above (main, 2026-12-22). It now shares
// the same fail-closed check the teaser and countdown paths run.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const TRAILER = readFileSync(new URL("../scripts/upload-trailer.js", import.meta.url), "utf8");
const YT = readFileSync(new URL("../scripts/youtube.js", import.meta.url), "utf8");
const RENDER = readFileSync(new URL("../scripts/render.js", import.meta.url), "utf8");

test("the trailer upload imports the shared gate rather than reimplementing it", () => {
  assert.match(TRAILER, /import \{ ensureOutputQuality \} from "\.\/render\.js"/);
  assert.match(TRAILER, /await ensureOutputQuality\(videoPath/);
  // and it must run BEFORE the upload call
  assert.ok(TRAILER.indexOf("await ensureOutputQuality(") < TRAILER.indexOf("videos.insert("), "the gate must precede videos.insert");
});

test("the duration gate stays on long-form only", () => {
  assert.doesNotMatch(TRAILER, /requireLongFormMaster/, "a trailer is legitimately short: no 480s floor here");
  assert.match(YT, /if \(isGatedLongForm\(options\)\) await requireLongFormMaster\(videoPath, "upload"\)/);
});

test("the gate log carries dimensions, both frame-rate fields and the run id", () => {
  assert.match(RENDER, /qualityGate:"1080p60",runId:process\.env\.GITHUB_RUN_ID\|\|null,filePath,source,width:v\.width,height:v\.height,fps,nominal,repaired:false/);
  assert.match(RENDER, /finalOutputRepair:"recovered",runId:process\.env\.GITHUB_RUN_ID\|\|null,filePath,repaired:true/);
  // both fields are probed from the file itself
  assert.match(RENDER, /stream=width,height,r_frame_rate,avg_frame_rate/);
});

test("the gate fails closed: a still-short file throws and nothing uploads", () => {
  const gate = RENDER.slice(RENDER.indexOf("export async function ensureOutputQuality"));
  const block = gate.slice(0, gate.indexOf("const OUTPUT_SAMPLE_RATE"));
  assert.match(block, /await assertVideoQuality\(filePath, \{ orientation \}\);/, "it re-probes after the repair");
  assert.doesNotMatch(block, /catch \(e\) \{\s*console\.warn\([^)]*\);?\s*return filePath/, "a failed repair must not return the file as accepted");
});
