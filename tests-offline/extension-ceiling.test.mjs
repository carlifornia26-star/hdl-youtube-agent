// A held last shot may close a small gap; it may not manufacture a third of the runtime (main,
// 2026-12-22). Run 51013129000 published 480.3s of which only 326.2s was content, because the
// extension added 154.07s of frozen frame to clear the 480s floor.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const TEASER = readFileSync(new URL("../scripts/generate-video.js", import.meta.url), "utf8");
const COUNTDOWN = readFileSync(new URL("../scripts/countdown-video.js", import.meta.url), "utf8");

test("both pipelines cap the hold at the smaller of 15s and 5% of the floor", () => {
  for (const [name, src] of [["teaser", TEASER], ["countdown", COUNTDOWN]]) {
    assert.match(src, /const MAX_EXTENSION_SECONDS = Math\.min\(15, TARGET_MIN_SECONDS \* 0\.05\)/, `${name} must derive the cap`);
    assert.match(src, /deficit > MAX_EXTENSION_SECONDS/, `${name} must compare the deficit against the cap`);
    const capAt = src.indexOf("MAX_EXTENSION_SECONDS");
    const extendAt = src.indexOf("extendMasterToSeconds(");
    assert.ok(capAt > 0 && extendAt > capAt, `${name}: the cap must be checked before extending`);
  }
});

test("a shortfall beyond the cap throws instead of extending", () => {
  for (const [name, src] of [["teaser", TEASER], ["countdown", COUNTDOWN]]) {
    const idx = src.indexOf("deficit > MAX_EXTENSION_SECONDS");
    const block = src.slice(idx, idx + 700);
    assert.match(block, /throw new Error\(/, `${name} must throw on a large shortfall`);
    assert.match(block, /Refusing to publish/, `${name} must say it is refusing to publish`);
  }
});

test("the cap arithmetic matches the incident it was written for", () => {
  // 480s floor: 5% is 24s, so the smaller value wins and the cap is 15s. The 154.07s hold that
  // published run 51013129000 is refused by a factor of ten.
  const floor = 480;
  const cap = Math.min(15, floor * 0.05);
  assert.equal(cap, 15);
  assert.ok(154.07 > cap, "the incident's extension must be refused");
  assert.ok(7.23 <= cap, "a small, legitimate extension still passes");
});
