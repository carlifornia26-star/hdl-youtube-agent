// Countdown word floor + subject stock queries (pure functions, no network).
import { test } from "node:test";
import assert from "node:assert/strict";
import { sceneRole, findShortScenes, countdownNeedsExpansion, genreStockQueries, COUNTDOWN_MIN_TOTAL_WORDS } from "../scripts/countdown-video.js";

const words = (n) => Array.from({ length: n }, (_, i) => `w${i}`).join(" ");
const script = (counts) => counts.map((n) => ({ line: words(n), visual: "v" }));

test("scene roles: intro, alternating reveal/why, outro (22 scenes for 10 shows)", () => {
  assert.equal(sceneRole(0, 22).role, "intro");
  assert.equal(sceneRole(1, 22).role, "reveal");
  assert.equal(sceneRole(2, 22).role, "why");
  assert.equal(sceneRole(21, 22).role, "outro");
});

test("the real failing shape (22 scenes, ~21 words each, 464 total) needs expansion", () => {
  const s = script(Array(22).fill(21));
  assert.ok(countdownNeedsExpansion(s));
  assert.ok(findShortScenes(s).length >= 10);
});

test("a script meeting every scene minimum and the total floor does not", () => {
  const counts = [50, ...Array.from({ length: 10 }, () => [35, 65]).flat(), 40];
  const s = script(counts);
  assert.equal(s.length, 22);
  assert.ok(counts.reduce((a, b) => a + b, 0) >= COUNTDOWN_MIN_TOTAL_WORDS);
  assert.equal(findShortScenes(s).length, 0);
  assert.equal(countdownNeedsExpansion(s), false);
});

test("genre stock queries are subject-relevant, most common genre first, with generic TV last", () => {
  const shows = [{ genres: ["Crime", "Drama"] }, { genres: ["Crime"] }, { genres: ["Comedy"] }];
  const q = genreStockQueries(shows, "Crime");
  assert.equal(q[0], "detective investigation");
  assert.ok(q.includes("friends laughing"));
  assert.deepEqual(q.slice(-2), ["television screen", "living room evening"]);
  assert.ok(!q.includes("ocean waves"));
});

import http from "node:http";
import { expandShortCountdownScenes } from "../scripts/countdown-video.js";

test("expansion makes one request with the shortfalls in the prompt and returns the rewritten scenes", async () => {
  process.env.CF_ACCOUNT_ID = "a"; process.env.CF_API_TOKEN = "t";
  const longer = script([50, ...Array.from({ length: 10 }, () => [35, 65]).flat(), 40]);
  let n = 0, prompt = "", maxTokens = 0;
  const server = http.createServer((req, res) => {
    let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => {
      n++; const j = JSON.parse(b); prompt = j.messages[0].content; maxTokens = j.max_tokens;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ success: true, result: { response: { scenes: longer }, usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } } }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  process.env.CF_AI_TEST_BASE_URL = `http://127.0.0.1:${server.address().port}`;
  const shows = Array.from({ length: 10 }, (_, i) => ({ name: `Show${i}`, summary: "s", genres: [] }));
  const out = await expandShortCountdownScenes({ scenes: script(Array(22).fill(21)), shows, format: { title: () => "T" }, genre: null, monthName: "December", year: 2026 });
  server.close();
  assert.equal(n, 1);
  assert.equal(maxTokens, 3200);
  assert.match(prompt, /Scene 1 \(intro\): currently 21 words, must be 40-60 words/);
  assert.equal(out.length, 22);
  assert.equal(findShortScenes(out).length, 0);
});
