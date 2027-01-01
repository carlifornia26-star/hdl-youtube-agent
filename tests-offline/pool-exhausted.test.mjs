// 4006 (Workers AI daily pool empty) fails the run at once: one network call, no retry ladder,
// no 8B/70B fallback, later calls fail instantly. Offline: fetch is mocked.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { runWorkersAi, generateBonusScenes, resetPoolExhaustedForTests, estimateRunNeurons } from "../scripts/cf-ai.js";

process.env.CF_ACCOUNT_ID = "acct";
process.env.CF_API_TOKEN = "tok";
// Local HTTP server stands in for Cloudflare (cf-ai.js uses node-fetch, so globalThis.fetch is not used).
let respond = () => [500, "x"], calls = 0;
const server = http.createServer((req, res) => { calls++; const [st, body] = respond(); res.statusCode = st; res.end(body); });
await new Promise((r) => server.listen(0, "127.0.0.1", r));
process.env.CF_AI_TEST_BASE_URL = `http://127.0.0.1:${server.address().port}`;
const setFetch = (status, text) => { calls = 0; respond = () => [status, text]; };
const body4006 = JSON.stringify({ errors: [{ message: "AiError: you have used up your daily free allocation of 10,000 neurons", code: 4006 }] });

test("first 4006 throws a quotaExhausted error after exactly one call; later calls make no request", async () => {
  resetPoolExhaustedForTests();
  setFetch(429, body4006);
  await assert.rejects(runWorkersAi("@cf/meta/llama-3.3-70b-instruct-fp8-fast", { messages: [] }), (e) => e.quotaExhausted === true && /carry-over block \(4006\)/.test(e.message) && /neurons/.test(e.message));
  assert.equal(calls, 1);
  await assert.rejects(runWorkersAi("@cf/meta/llama-3.1-8b-instruct-fast", { messages: [] }), (e) => e.quotaExhausted === true);
  assert.equal(calls, 1, "no further network call once the pool is known empty");
});

test("bonus scenes do not fall back to the 70B (or retry) on 4006", async () => {
  resetPoolExhaustedForTests();
  setFetch(429, body4006);
  const book = { title: "T", angle: "a", stockKeywords: ["x"] };
  await assert.rejects(generateBonusScenes(book, 5, []), (e) => e.quotaExhausted === true);
  assert.equal(calls, 1);
});

test("an ordinary 429 (not 4006) is still retried", async () => {
  resetPoolExhaustedForTests();
  setFetch(429, "rate limited");
  await assert.rejects(runWorkersAi("@cf/meta/llama-3.1-8b-instruct-fast", { messages: [] }), (e) => !e.quotaExhausted);
  // Two attempts, not three (main, 2027-01-01): the third 408 bought nothing and cost a third of
  // the day's neuron allowance in run #533.
  assert.equal(calls, 2);
});

test("estimateRunNeurons uses published per-model rates", () => {
  const n = estimateRunNeurons({ "@cf/meta/llama-3.3-70b-instruct-fp8-fast": { promptTokens: 4857, completionTokens: 3421 } });
  assert.ok(n > 800 && n < 840, String(n));
});

test.after(() => server.close());
