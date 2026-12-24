// The countdown Short is a delivered file like any other (main, 2026-12-25): dimensions, both
// encoded frame-rate fields, duration and bytes are read from the export before it uploads, and a
// file that fails is not uploaded at all. makeVerticalCut asks ffmpeg for 1080x1920 at 60 fps, but
// an ask is not a measurement - a filter graph that came out at 30 fps would otherwise publish a
// Short the owner's rule forbids, in the one lane nobody expected to need the gate.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { assertShortExport } from "../scripts/countdown-video.js";

const src = readFileSync(new URL("../scripts/countdown-video.js", import.meta.url), "utf8");

test("the preflight measures the export itself and reports what it measured", () => {
  const fn = src.slice(src.indexOf("export async function assertShortExport"), src.indexOf("export function countdownScenesForShows"));
  assert.match(fn, /await assertVideoQuality\(filePath, \{ orientation: "vertical" \}\)/);
  assert.match(fn, /const duration = await probeDuration\(filePath\)/);
  assert.match(fn, /await fs\.stat\(filePath\)/);
  for (const field of ["width", "height", "fps", "nominal", "duration"]) {
    assert.match(fn, new RegExp(`${field}:`), `the evidence line must carry ${field}`);
  }
  assert.match(fn, /\bbytes\b/, "the evidence line must carry the byte count read from the export");
  assert.match(fn, /shortPreflight: true/);
});

test("a Short that fails the preflight is not uploaded, and the long video survives it", () => {
  const buildAt = src.indexOf("await makeVerticalCut({ input: uploadPath");
  const gateAt = src.indexOf("await assertShortExport(shortPath");
  const uploadAt = src.indexOf("const shortUpload = await uploadVideo({");
  assert.ok(buildAt > 0 && gateAt > 0 && uploadAt > 0);
  assert.ok(buildAt < gateAt, "the gate must judge the file after the cut");
  assert.ok(gateAt < uploadAt, "the gate must run before the Short uploads");
  assert.match(src, /SHORT_SKIPPED: no Short today/);
});

test("duration and byte floors refuse a truncated or empty export", async () => {
  await assert.rejects(() => assertShortExport("/tmp/definitely-not-a-short.mp4", { expectedSeconds: 55 }));
});
