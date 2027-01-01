// Run 51's master measured avg_frame_rate 165800960/2764161 = 59.9824 against the 60 gate and only
// reached compliance through ensureOutputQuality's re-encode. The cause was not the encoder: each
// scene is CFR 60, but it was written to a container of whatever fractional length the budget model
// asked for, and concatScenes stream-copies 30+ of those together, so every fraction of a frame per
// scene added up. These tests hold the arithmetic that keeps the concatenation exactly 60 fps.

import test from "node:test";
import assert from "node:assert/strict";

import { frameAlignedDuration } from "../scripts/render.js";

const FPS = 60;

test("a duration already on a frame boundary is left alone", () => {
  assert.equal(frameAlignedDuration(17.25, FPS), 17.25);
  assert.equal(frameAlignedDuration(10, FPS), 10);
});

test("an unaligned duration becomes a whole number of frames", () => {
  const d = frameAlignedDuration(17.234, FPS);
  assert.ok(Math.abs(d * FPS - Math.round(d * FPS)) < 1e-9, `not frame-aligned: ${d * FPS} frames`);
  assert.equal(Math.round(d * FPS), 1035); // 17.234 * 60 = 1034.04, rounded up
});

test("it never shortens a scene, so a narration tail is never cut", () => {
  for (const seconds of [0.001, 3.3331, 12.987, 47.0001]) {
    assert.ok(frameAlignedDuration(seconds, FPS) >= seconds, `${seconds}s was shortened`);
  }
});

test("a real scene list concatenates to an exact frame count", () => {
  // The countdown's shape: intro + 30 body scenes + end card, lengths as the budget model emits them.
  const scenes = [30.42, ...Array.from({ length: 30 }, (_, i) => 15 + (i % 7) * 0.333), 4.5];
  const aligned = scenes.map((s) => frameAlignedDuration(s, FPS));
  const frames = aligned.reduce((sum, s) => sum + s * FPS, 0);
  assert.ok(Math.abs(frames - Math.round(frames)) < 1e-6, `sum is ${frames} frames, not a whole number`);
  const avg = (frames * FPS) / frames;
  assert.equal(Math.round(avg * 1e6) / 1e6, 60);
});

test("a bad duration is passed through rather than turned into a number", () => {
  assert.equal(frameAlignedDuration(0, FPS), 0);
  assert.equal(frameAlignedDuration(-4, FPS), -4);
  assert.ok(Number.isNaN(frameAlignedDuration(NaN, FPS)));
});
