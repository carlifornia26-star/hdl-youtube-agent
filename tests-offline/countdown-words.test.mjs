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

test("expansion asks only for the short scenes and merges them back into the script", async () => {
  process.env.CF_ACCOUNT_ID = "a"; process.env.CF_API_TOKEN = "t";
  const before = script(Array(22).fill(21));
  const short = findShortScenes(before);
  // Only the listed scenes come back, in the delta shape the prompt asks for.
  const updates = short.map((s) => ({ index: s.index + 1, line: words(s.max - 5) }));
  let n = 0, prompt = "", maxTokens = 0, body = "";
  const server = http.createServer((req, res) => {
    let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => {
      n++; const j = JSON.parse(b); prompt = j.messages[0].content; maxTokens = j.max_tokens; body = JSON.stringify(j);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ success: true, result: { response: { updates }, usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } } }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  process.env.CF_AI_TEST_BASE_URL = `http://127.0.0.1:${server.address().port}`;
  const shows = Array.from({ length: 10 }, (_, i) => ({ name: `Show${i}`, summary: "s", genres: [] }));
  const out = await expandShortCountdownScenes({ scenes: before, shows, format: { title: () => "T" }, genre: null, monthName: "December", year: 2026 });
  server.close();
  assert.equal(n, 1, "one expansion call, never a retry ladder");
  assert.equal(maxTokens, 4500, "the full-script form truncated at 3200; the delta form has headroom at 4500");
  assert.match(prompt, /Scene 1 \(intro\): currently 21 words, must be 40-60 words/);
  assert.match(prompt, /Return ONLY the scenes listed below/);
  assert.match(prompt, /"updates"/);
  assert.ok(!/"visual"/.test(prompt.split("CURRENT SCRIPT")[0]), "no visual field is asked for");
  assert.ok(!/"scenes":\[\{"line"/.test(body), "the response schema is the delta shape, not a full script");
  assert.equal(out.length, 22, "the merge keeps every scene");
  assert.equal(findShortScenes(out).length, 0, "every short scene came back long enough");
  assert.deepEqual(out.map((s) => s.visual), before.map((s) => s.visual), "visuals are untouched");
});

test("a truncated expansion response fails clearly instead of silently keeping the short script", async () => {
  process.env.CF_ACCOUNT_ID = "a"; process.env.CF_API_TOKEN = "t";
  const server = http.createServer((req, res) => {
    req.on("data", () => {}); req.on("end", () => {
      res.setHeader("content-type", "application/json");
      // What run 48681342544 actually got back: JSON cut off mid-string.
      res.end(JSON.stringify({ success: true, result: { response: '{"updates":[{"index":1,"line":"The countdo', usage: { prompt_tokens: 1, completion_tokens: 4500, total_tokens: 4501 } } }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  process.env.CF_AI_TEST_BASE_URL = `http://127.0.0.1:${server.address().port}`;
  const shows = Array.from({ length: 10 }, (_, i) => ({ name: `Show${i}`, summary: "s", genres: [] }));
  await assert.rejects(expandShortCountdownScenes({ scenes: script(Array(22).fill(21)), shows, format: { title: () => "T" }, genre: null, monthName: "December", year: 2026 }), /Unterminated|JSON/);
  server.close();
});
