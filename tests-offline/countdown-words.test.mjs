// Countdown word floor + subject stock queries (pure functions, no network).
import { test } from "node:test";
import assert from "node:assert/strict";
import { sceneRole, findShortScenes, countdownNeedsExpansion, genreStockQueries, COUNTDOWN_MIN_TOTAL_WORDS, COUNTDOWN_SCRIPT_TARGET_WORDS, buildCountdownScriptPrompt, generateCountdownScript, countdownBudgetModel } from "../scripts/countdown-video.js";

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
  assert.ok(countdownNeedsExpansion(s), "464 words is far under the floor, so something has to grow");
  // A scene is "short" relative to the rest of its own script now (main, 2026-12-27): with every
  // scene at 21 words none of them stands out, which is the honest reading - the script is short,
  // not any one scene.
  assert.equal(findShortScenes(s).length, 0);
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
  const before = script(Array(22).fill(40));
  before[3] = { line: "one tiny line", visual: "tv" };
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
  // The intro's role minimum is 20 now, so a 21-word intro is no longer the first short scene.
  assert.match(prompt, /Scene 4 \(reveal\): currently 3 words, must be \d+-\d+ words/);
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

const tenShows = () => Array.from({ length: 10 }, (_, i) => ({ name: `Show${i}`, network: "Net", premiered: "2020-01-01", rating: 7 + i / 10, genres: ["Drama"], status: "Running", summary: `summary ${i}` }));

test("generator prompt states sentence counts, hard per-scene minimums and a total budget", () => {
  const p = buildCountdownScriptPrompt({ shows: tenShows(), format: { title: () => "T", brief: "b" }, genre: null, monthName: "December", year: 2026 });
  assert.match(p, /WORD BUDGET RULE/);
  // The total is a band with a hard maximum, not an "at least" (main, 2026-12-14): the model wrote
  // 2,290 words over 22 scenes because the old prompt only ever set a floor.
  // Ten shows at three scenes each: the band runs from the call's role minima to its role maxima,
  // both scaled by the same factor (main, 2026-12-26 - the ceiling is no longer a 5% window over the
  // minimum, which at one scene per call was a three-word window no writer could hit).
  const model = countdownBudgetModel({ shows: tenShows().length });
  const callMin = model.calls[1].band.min;
  const callMax = model.calls[1].band.max;
  assert.ok(p.includes(`between ${callMin} and ${callMax} words`), `prompt states the band ${callMin}-${callMax}`);
  // The prompt states one number - the call's band - and asks the writer to divide it, rather than
  // restating a per-scene count (main, 2026-12-27).
  assert.match(p, /ONE number, below, and it is the total for all its scenes/);
  assert.match(p, /Divide that total across the scenes/);
  // Content guidance instead of per-scene word counts (main, 2026-12-27): a word count per scene is a
  // third statement of the budget, and this pipeline has watched three tables drift apart already.
  assert.equal(/never under \d+/.test(p), false, "no per-scene word minimums are stated");
  assert.match(p, /scene B \(why it earns the rank\): what the show is about and what is at stake/);
  assert.match(p, /scene A \(the rank reveal\): "#N\. Show Name\." and then one sentence/);
  assert.match(p, /scene C \(the detail that makes it concrete\): one specific thing from the verified data/);
  assert.ok(!/one punchy hook line/.test(p), "the brevity framing that undershot on both scheduled runs is gone");
  assert.equal(p.match(/Output exactly 32 scenes/)[0], "Output exactly 32 scenes");
});

test("the generator splits into bounded calls that fit the response timeout", async () => {
  process.env.CF_ACCOUNT_ID = "a"; process.env.CF_API_TOKEN = "t";
  let calls = 0; const maxTokens = []; const prompts = []; let offset = 0;
  const server = http.createServer((req, res) => {
    let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => {
      calls++; const j = JSON.parse(b); maxTokens.push(j.max_tokens); prompts.push(j.messages[0].content);
      const want = j.response_format.json_schema.properties.scenes.maxItems;
      // The calls come shows-first, then the intro, then the outro (main, 2026-12-26), so a scene's
      // role comes from WHICH call it is, not from the order the scenes were generated in: the intro
      // and the outro are the two one-scene calls, and the ten show calls carry three scenes each.
      const isIntroCall = want === 1 && calls === 11;
      const isOutroCall = want === 1 && calls === 12;
      // A writer that lands inside the band: three scenes at 34 words is 102 against a 92-112 show
      // band, the intro at 30 against 27-34, the outro at 20 against 18-22 (main, 2026-12-27).
      const perScene = isIntroCall ? 30 : isOutroCall ? 20 : 34;
      const scenes = Array.from({ length: want }, () => ({ line: words(perScene), visual: "v" }));
      if (!isIntroCall && !isOutroCall) offset += want;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ success: true, result: { response: { scenes }, usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } } }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  process.env.CF_AI_TEST_BASE_URL = `http://127.0.0.1:${server.address().port}`;
  const out = await generateCountdownScript({ shows: tenShows(), format: { title: () => "T", brief: "b" }, genre: null, monthName: "December", year: 2026 });
  server.close();
  // One call per show, with the intro and the outro as calls of their own (main, 2026-12-26):
  // ten shows is 12 calls, and the overshoot tracks the size of the ask rather than the band.
  assert.equal(calls, 12, "ten shows: 1 intro call + 10 single-show calls + 1 outro call");
  // The cap is per call kind now (main, 2026-12-26): a three-scene call gets 4,800 so an overshoot
  // still parses and the band can judge it; a one-scene intro or outro gets 1,600.
  assert.deepEqual(maxTokens.slice(0, 10), Array(10).fill(4800), "each show call asks for 4800 tokens");
  assert.deepEqual(maxTokens.slice(10), [1600, 1600], "the intro and the outro ask for 1600");
  // Shows first, then the intro, then the outro (main, 2026-12-26): a red intro must not hide whether
  // the per-show calls land in their bands.
  assert.match(prompts[0], /WORD BUDGET RULE/);
  assert.match(prompts[0], /THREE scenes per show/);
  assert.doesNotMatch(prompts[0], /OPENING|CLOSING/);
  assert.match(prompts[10], /Output exactly 1 scene/);
  assert.match(prompts[10], /OPENING/);
  assert.doesNotMatch(prompts[10], /WORD BUDGET RULE/);
  assert.match(prompts[11], /Output exactly 1 scene/);
  assert.match(prompts[11], /CLOSING/);
  assert.doesNotMatch(prompts[11], /WORD BUDGET RULE/);
  for (const p of prompts) assert.match(p, /"visual": 2-4 words only/);
  assert.equal(out.length, 32);
  assert.ok(!countdownNeedsExpansion(out), "a script at the instructed length needs no repair call");
});

test("the per-call prompt is bounded: summaries are trimmed and the payload stays small", () => {
  const long = Array.from({ length: 10 }, (_, i) => ({ name: `Show${i}`, network: "Net", premiered: "2020-01-01", rating: 7, genres: ["Drama"], status: "Running", summary: "x".repeat(2000) }));
  const p = buildCountdownScriptPrompt({ shows: long.slice(0, 5), format: { title: () => "T", brief: "b" }, genre: null, monthName: "December", year: 2026, includeIntro: true, includeOutro: false, rankStart: 10, targetWords: 475 });
  // The writer is handed the whole verified summary now (600 characters, main 2026-12-27), so a
  // five-show stress prompt carries 3,000 characters of summary instead of 1,200. A real call asks
  // for one show, so the production prompt stays around 3,000 characters.
  assert.ok(p.length < 8200, `prompt must stay small, got ${p.length} chars`);
  // The band the prompt states is the one countdownCallBand computes: role minima to role maxima,
  // scaled by the same factor (main, 2026-12-26 - a 5% window over the minimum is not a band).
  const model = countdownBudgetModel({ shows: 5 });
  const callMin = model.calls[1].band.min;
  const callMax = model.calls[1].band.max;
  assert.ok(p.includes(`between ${callMin} and ${callMax} words`), `prompt states the band ${callMin}-${callMax}`);
  assert.equal(p.match(/Output exactly 16 scenes/)[0], "Output exactly 16 scenes");
});
