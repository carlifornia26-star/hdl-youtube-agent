// The small-overage pass in clampScenesToRoleMax ran against `derivedRoles`, a table this function
// no longer has. Nothing exercised the branch, so the offline suite stayed green while every run
// that reached it died with "ReferenceError: derivedRoles is not defined" (runs 52635378961 and
// 52645727531, 2026-12-30). This test drives that branch.
import { test } from "node:test";
import assert from "node:assert/strict";
import { clampScenesToRoleMax } from "../scripts/countdown-video.js";

const words = (n, seed) => Array.from({ length: n }, (_, i) => `${seed}${i}`).join(" ");

test("a script over the ceiling with no scene above its own maximum is trimmed, not thrown on", () => {
  // 3 scenes against a 200 ceiling: fair share 66. Scene 0's rank reveal is longer than the fair
  // share (72 words), so its own maximum is 72 and it is not over it. Total is 204, so the
  // small-overage pass has to run - and that is the branch that threw on the 30 Dec runs.
  const reveal = Array.from({ length: 70 }, (_, i) => `r${i}`).join(" ");
  const scenes = [
    { line: `#1. ${reveal}.` },
    { line: words(66, "b") + "." },
    { line: words(66, "c") + "." },
  ];
  const out = clampScenesToRoleMax(scenes, 200).scenes;
  const total = out.reduce((n, s) => n + String(s.line).trim().split(/\s+/).length, 0);
  assert.ok(Array.isArray(out) && out.length === 3, "all three scenes survive");
  // The clamp only removes whole sentences, so a single-sentence scene may keep a word or two of a
  // residual overage for the refusal to handle. What must never happen is the run dying here.
  assert.ok(total <= 204, `the clamp never makes the total worse, got ${total}`);
  assert.match(out[0].line, /^#1\./, "the protected reveal is untouched");
});

test("a script already inside the ceiling is returned as is", () => {
  const scenes = [{ line: words(40, "x") + "." }, { line: words(40, "y") + "." }];
  const out = clampScenesToRoleMax(scenes, 200).scenes;
  assert.deepEqual(out.map((s) => s.line), scenes.map((s) => s.line));
});
