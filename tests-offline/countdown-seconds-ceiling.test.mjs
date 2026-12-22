import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  COUNTDOWN_BUDGET_SECONDS,
  COUNTDOWN_CEILING_WARN_SECONDS,
  COUNTDOWN_CEILING_SECONDS,
} from "../scripts/countdown-video.js";

// main, 2026-12-22: run 50930706040 encoded 812s against a 500s budget and published, because every
// gate on this path was expressed in words. The ceiling is now seconds, measured on the encoded
// master, and a master past it is never uploaded.
const src = readFileSync(new URL("../scripts/countdown-video.js", import.meta.url), "utf8");

test("the countdown ceiling is 620s with a 540s warning, on a 500s budget", () => {
  assert.equal(COUNTDOWN_BUDGET_SECONDS, 500);
  assert.equal(COUNTDOWN_CEILING_WARN_SECONDS, 540);
  assert.equal(COUNTDOWN_CEILING_SECONDS, 620);
  assert.ok(COUNTDOWN_CEILING_WARN_SECONDS < COUNTDOWN_CEILING_SECONDS);
});

test("a master past the ceiling refuses the publish, before anything is uploaded", () => {
  assert.match(src, /if \(masterSeconds > COUNTDOWN_CEILING_WARN_SECONDS\) \{/);
  assert.match(src, /throw new Error\(\s*`\$\{line\} Refusing to publish/);
  // The throw must sit after the encoded master is measured and before the upload call.
  const gate = src.indexOf("if (masterSeconds > COUNTDOWN_CEILING_WARN_SECONDS)");
  assert.ok(gate > src.indexOf("ENCODED MASTER RUNTIME"));
  assert.ok(gate < src.indexOf("const enTitle = format.title("));
});

test("the warning line names the budget, the warning and the hard stop", () => {
  assert.match(src, /CEILING EXCEEDED/);
  assert.match(src, /CEILING WARNING/);
  assert.match(src, /warn \$\{COUNTDOWN_CEILING_WARN_SECONDS\}s, hard stop \$\{COUNTDOWN_CEILING_SECONDS\}s/);
});
