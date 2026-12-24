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

test("both main schedules recheck the actual file; only Shorts are exempt", () => {
  // WHY THE EXEMPTION EXISTS, so nobody widens it by accident (main, 2026-12-25). A Short is a
  // different product: vertical 1080x1920, about 55 seconds, cut from the master after it exists.
  // The long-form master gate judges the encoded landscape master against the 480s floor, which a
  // Short cannot and should not satisfy, so exactly two publishes may carry videoKind: "short" -
  // the countdown Short's own uploadVideo and publishVideo. That is the whole exemption.
  //
  // The countdown gained its Short on 2026-12-24 (ch3 had published no Shorts since 9 December),
  // which moved this count from 0 to 2. Anything else publishing a Short from either main script is
  // a new decision and must change this number deliberately, with its own preflight; it is not a
  // widening of the exemption. The countdown's long-form call is asserted below to carry no
  // videoKind at all, and the Short itself is gated on its measured export by assertShortExport.
  for (const [script, shortCount] of [["generate-video.js", 3], ["countdown-video.js", 2]]) {
    const code = readFileSync(new URL(`../scripts/${script}`, import.meta.url), "utf8");
    assert.match(code, /await publishVideo\(\{\s+rotationRun,\s+videoPath: uploadPath,/);
    assert.equal((code.match(/videoKind: "short"/g) || []).length, shortCount);
  }
  const countdown = readFileSync(new URL("../scripts/countdown-video.js", import.meta.url), "utf8");
  const longFormAt = countdown.indexOf("const publishResult = await publishVideo({");
  assert.ok(longFormAt > 0, "countdown-video.js: the long-form publish call is missing");
  const longForm = countdown.slice(longFormAt, countdown.indexOf("});", longFormAt));
  assert.match(longForm, /videoPath: uploadPath/, "the long-form publish must name the encoded master");
  assert.doesNotMatch(longForm, /videoKind/, "the long-form publish must not be exempted as a Short");
});

// Main's rule, 2026-12-20: "extend rather than refuse... only refuse if it is still short after
// that." Run 50598269039 lost its slot at 470.1s with a correctly built script, so the master is
// now extended by holding the last shot before the unchanged floor gate judges it.
test("both build paths extend a short encoded master before the floor gate", () => {
  for (const file of ["generate-video.js", "countdown-video.js"]) {
    const src = readFileSync(new URL(`../scripts/${file}`, import.meta.url), "utf8");
    const extendAt = src.indexOf("extendMasterToSeconds(");
    const gateAt = src.indexOf('requireLongFormMaster(uploadPath, "upload")');
    assert.ok(extendAt > 0, `${file}: extension call not found`);
    assert.ok(gateAt > extendAt, `${file}: the gate must judge the master after the extension`);
    assert.match(src, /if \([\w.]+ < TARGET_MIN_SECONDS\)/, `${file}: extension only runs under the floor`);
  }
});

test("the gate itself is unchanged: nothing under 480 seconds passes", () => {
  assert.throws(() => assertMasterDuration(479.999, "final.mp4", "upload"), /short of 480s/);
  assert.equal(assertMasterDuration(480.001, "final.mp4", "upload"), 480.001);
});
