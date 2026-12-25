// A caption record is a claim that a video exists (main, 2026-12-25). captions-status.json named
// oVPdhHwxwQ4 for two days after that video was deleted, so every reader of the file saw a video that
// was not there. The file is removed; the writer now refuses, so the next deletion cannot leave the
// same stale claim behind.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { assertVideoExistsForRecord } from "../scripts/publish-assertion.js";

const fake = (items) => ({ videos: { list: async () => ({ data: { items } }) } });

test("a video YouTube returns is accepted", async () => {
  const state = await assertVideoExistsForRecord({
    videoId: "abc123",
    youtube: fake([{ status: { privacyStatus: "private", uploadStatus: "processed" } }]),
    attempts: 1,
  });
  assert.equal(state.found, true);
  assert.equal(state.privacyStatus, "private");
});

test("a video YouTube does not return is refused, and the refusal names the id", async () => {
  await assert.rejects(
    () =>
      assertVideoExistsForRecord({
        videoId: "oVPdhHwxwQ4",
        youtube: fake([]),
        attempts: 2,
        delayMs: 0,
        wait: async () => {},
      }),
    /Refusing to write a caption record for oVPdhHwxwQ4: YouTube returns no such video after 2 reads/
  );
});

test("a video that appears on the second read is accepted - a fresh upload is not a deletion", async () => {
  let calls = 0;
  const youtube = { videos: { list: async () => ({ data: { items: ++calls >= 2 ? [{ status: { privacyStatus: "private" } }] : [] } }) } };
  const state = await assertVideoExistsForRecord({ videoId: "fresh", youtube, attempts: 3, delayMs: 0, wait: async () => {} });
  assert.equal(state.found, true);
  assert.equal(calls, 2);
});

test("both writers call the guard before writing the record", () => {
  for (const file of ["countdown-video.js", "generate-video.js"]) {
    const src = readFileSync(new URL(`../scripts/${file}`, import.meta.url), "utf8");
    const guardAt = src.indexOf("await assertVideoExistsForRecord({ videoId: uploaded.id })");
    const writeAt = src.indexOf('await fs.writeFile("captions-status.json"');
    assert.ok(guardAt > 0, `${file}: the guard is missing`);
    assert.ok(writeAt > guardAt, `${file}: the guard must run before the write`);
    assert.match(src, /import \{[^}]*assertVideoExistsForRecord[^}]*\} from "\.\/publish-assertion\.js";/);
  }
});

test("the stale record naming the deleted video is gone", () => {
  assert.equal(existsSync(new URL("../captions-status.json", import.meta.url)), false);
});
