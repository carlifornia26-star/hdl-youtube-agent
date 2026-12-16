import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { assertMasterDuration } from "../scripts/runtime-budget.js";
import { publishVideo } from "../scripts/youtube.js";

test("480.000 seconds passes; actual shorter or unmeasured encoded masters fail", () => {
  assert.equal(assertMasterDuration(480, "final.mp4", "upload"), 480);
  assert.throws(() => assertMasterDuration(479.999, "final.mp4", "upload"), /final\.mp4 is 479\.999s, .* short of 480s/);
  for (const x of [0, undefined, NaN, Infinity]) assert.throws(() => assertMasterDuration(x, "final.mp4", "upload"), /no verified encoded master duration/);
});

test("long-form scheduling with a missing master cannot reach YouTube", async () => {
  const youtubeClient = new Proxy({}, { get() { throw new Error("YouTube was touched"); } });
  const rotationRun = { voice: "af_heart", language: "en", narrationLanguage: "en", metadataLanguage: "en" };
  await assert.rejects(publishVideo({ videoId: "fixture", rotationRun, youtubeClient, allowImmediate: true }), /before public scheduling of fixture: missing master file/);
});

test("both main schedules recheck the actual file; only teaser Shorts are exempt", () => {
  for (const [script, shortCount] of [["generate-video.js", 3], ["countdown-video.js", 0]]) {
    const code = readFileSync(new URL(`../scripts/${script}`, import.meta.url), "utf8");
    assert.match(code, /await publishVideo\(\{\s+rotationRun,\s+videoPath: uploadPath,/);
    assert.equal((code.match(/videoKind: "short"/g) || []).length, shortCount);
  }
});
