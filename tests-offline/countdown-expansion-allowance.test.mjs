// An expansion may not overshoot what it is expanding toward (main, 2026-12-26). Run 52010444052
// had a publishable 1,026-word script against a 1,068-word target; the expansion added 774 words in
// one call, took it to 1,800 and the run refused at 31% over the ceiling. The trigger was just as
// wrong: "some scene is under its role minimum" is true on every run at this target, because the
// ten-show role minima cannot all be met - 28 of 32 scenes were reported short on a script that was
// already inside the 480-620s gate.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { countdownNeedsExpansion, expandShortCountdownScenes, findShortScenes } from "../scripts/countdown-video.js";

const words = (n) => Array.from({ length: n }, (_, i) => `w${i}`).join(" ");

// 32 scenes: a one-scene intro, three per show (only the first carries a rank marker), an outro.
const script = ([intro, reveal, why, detail, outro]) => {
  const scenes = [{ line: `Welcome ${words(intro - 1)}`, visual: "tv" }];
  for (let rank = 10; rank >= 1; rank--) {
    scenes.push({ line: `#${rank}. ${words(reveal)}`, visual: "tv" });
    scenes.push({ line: words(why), visual: "tv" });
    scenes.push({ line: words(detail), visual: "tv" });
  }
  scenes.push({ line: `Outro ${words(outro - 1)}`, visual: "tv" });
  return scenes;
};

const total = (scenes) => scenes.reduce((a, s) => a + s.line.split(/\s+/).filter(Boolean).length, 0);

test("a script over the floor with short scenes does not trigger an expansion", () => {
  // 1,026 words across 32 scenes, most of them under their role minimum: the shape run 52010444052
  // produced. Against the 1,068-word target it is publishable and must be left alone.
  // A short scene is one below half this script's own average (main, 2026-12-27), so the shape is a
  // few long reveals carrying twenty-two stubs: 1,082 words across 32 scenes at an average of 33.8.
  const scenes = script([12, 94, 6, 6, 10]);
  assert.ok(total(scenes) >= 1068, `total ${total(scenes)} is at or over the 1,068-word target`);
  assert.ok(findShortScenes(scenes).length > 20, `most scenes are still short: ${findShortScenes(scenes).length}`);
  assert.equal(countdownNeedsExpansion(scenes, 1068), false, "nothing has to grow, so no expansion call");
  // Under the target, the call does happen - and the allowance is what keeps it honest.
  assert.equal(countdownNeedsExpansion(script([20, 33, 33, 33, 17]), 1068), true);
});

test("the expansion never adds more than the headroom to the target", async () => {
  process.env.CF_ACCOUNT_ID = "a"; process.env.CF_API_TOKEN = "t";
  const before = script([20, 60, 10, 10, 17]);
  const beforeTotal = total(before);
  const target = beforeTotal + 42;
  // Every short scene comes back far too long, which is what the model did: 1,026 -> 1,800.
  const updates = findShortScenes(before).map((s) => ({ index: s.index + 1, line: words(s.max) }));
  let prompt = "";
  const server = http.createServer((req, res) => {
    let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => {
      prompt = JSON.parse(b).messages[0].content;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ success: true, result: { response: { updates }, usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } } }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  process.env.CF_AI_TEST_BASE_URL = `http://127.0.0.1:${server.address().port}`;
  const shows = Array.from({ length: 10 }, (_, i) => ({ name: `Show${i}`, summary: "s", genres: [] }));
  const out = await expandShortCountdownScenes({
    scenes: before, shows, format: { title: () => "T" }, genre: null, monthName: "December", year: 2026, maxTotalWords: target,
  });
  server.close();
  assert.match(prompt, /ALLOWANCE: the script is already \d+ words and must not pass \d+/);
  assert.match(prompt, /You may add at most 42 words in total/);
  assert.ok(total(out) <= target, `expanded total ${total(out)} stays inside ${target}`);
  assert.equal(out.length, 32, "no scene is dropped by the allowance");
});
