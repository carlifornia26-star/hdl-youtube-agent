import { test } from "node:test";
import assert from "node:assert/strict";
import { assertSaneSamples } from "../scripts/voice.js";

test("healthy speech samples pass", () => {
  const s = new Float32Array(24000);
  for (let i = 0; i < s.length; i++) s[i] = 0.6 * Math.sin(i / 20);
  assert.doesNotThrow(() => assertSaneSamples(s, "unit"));
});

test("full-scale edge samples pass (no false positive at normal peaks)", () => {
  const s = new Float32Array([0, 0.99, -1.0, 0.5, -0.5, 1.5, -1.5]);
  assert.doesNotThrow(() => assertSaneSamples(s, "unit"));
});

test("blown-up samples are rejected (captured failure mode: peak ~1.8e11)", () => {
  const s = new Float32Array(1000);
  s[500] = 1.79e11;
  assert.throws(() => assertSaneSamples(s, "unit"), /degenerate audio rejected/);
});

test("non-finite samples are rejected", () => {
  assert.throws(() => assertSaneSamples(new Float32Array([0.1, NaN, 0.2]), "unit"), /degenerate audio rejected/);
  assert.throws(() => assertSaneSamples(new Float32Array([0.1, Infinity]), "unit"), /degenerate audio rejected/);
});

test("empty audio passes to the existing duration handling", () => {
  assert.doesNotThrow(() => assertSaneSamples(new Float32Array(0), "unit"));
});

// The manifest records which track a video carries (main, 2026-12-22): the history file only knows a
// title was used recently, not which video used it.
test("both pipelines record the music track in the manifest entry", async () => {
  const { readFileSync } = await import("node:fs");
  for (const [name, path] of [["countdown", "../scripts/countdown-video.js"], ["teaser", "../scripts/generate-video.js"]]) {
    const src = readFileSync(new URL(path, import.meta.url), "utf8");
    assert.match(src, /music_track: musicTrack\?\.title \|\| null/, `${name} must record the track title`);
    assert.match(src, /music_attribution: musicTrack \? attributionLine\(musicTrack\) : null/, `${name} must record the attribution line`);
    const entry = src.indexOf("music_track:");
    const append = src.indexOf("await appendVideoEntry({");
    assert.ok(append > 0 && entry > append, `${name}: the track must be inside the manifest entry`);
  }
});
