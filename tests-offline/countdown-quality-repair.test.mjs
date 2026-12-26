// Offline guard for the countdown side of the 2026-12-20 script quality repair (main): the same one
// bounded call the teaser uses, enforcing the per-scene word minimum, under the same cost rule the
// countdown's expansion call already follows, and placed BEFORE the ceiling clamp so the unchanged
// clamp/drop logic - not a second ceiling - trims anything it adds past the ceiling.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../scripts/countdown-video.js", import.meta.url), "utf8");

test("the countdown imports the repair and the same per-scene minimum as the teaser", () => {
  assert.match(src, /repairScriptQuality,/);
  assert.match(src, /MIN_SCENE_WORDS,/);
  assert.match(src, /SCRIPT_REPAIR_MAX_SCENES,/);
});

test("the expansion call is ungated (2026-12-21) and the repair is still gated", () => {
  // main, 2026-12-21: four of six non-producing runs were localized runs whose masters came in
  // short, and every one skipped the expansion because it was held. Expansion now runs on every
  // countdown run; the repair stays gated so the two can still be told apart.
  assert.match(src, /if \(countdownNeedsExpansion\(scenes, scriptBudget\.targetWords\)\) \{/);
  assert.doesNotMatch(src, /!rotationRequiresPrivate\(rotationRun\) && countdownNeedsExpansion/);
  assert.match(src, /if \(!rotationRequiresPrivate\(rotationRun\)\) \{\s*\n\s*try \{\s*\n\s*const quality = await repairScriptQuality\(/);
});

test("the repair runs before the sizing gate, so one ceiling still governs", () => {
  const repairAt = src.indexOf("const quality = await repairScriptQuality(");
  const gateAt = src.indexOf("assertCountdownScriptSizing(scenes, { requestedScenes, maxTotalWords })");
  assert.ok(repairAt > 0 && gateAt > 0, "both sites must exist");
  assert.ok(repairAt < gateAt, "repair must run before the sizing gate");
});

test("a failed repair is non-fatal and leaves the countdown script unchanged", () => {
  assert.match(src, /Script quality repair failed \(non-fatal, countdown script unchanged\)/);
});
