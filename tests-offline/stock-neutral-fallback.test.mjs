// Stock fallback rules (2026-12-10, main):
//  - a subject with no native 1080p60 footage gets a NEUTRAL typographic card, never a specific
//    scene from an unrelated subject (this is how a Bitcoin video ended up on ocean waves);
//  - a spent Pexels request window (429) degrades one scene to that card instead of killing a run
//    that has already built most of its clips;
//  - the same query is searched once per run, not once per scene.
// Offline: a local HTTP server stands in for Pexels (assets.js uses node-fetch, not globalThis.fetch)
// and the neutral renderer is injected so no ffmpeg is needed.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import os from "node:os";
process.env.PEXELS_API_KEY = "test-key";
process.env.PEXELS_RETRY_WAITS_MS = "1,1,1,1";

let mode = "ok";
let searches = 0;
const requestedQueries = [];
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname === "/clip.mp4") { res.statusCode = 404; res.end("nope"); return; }
  searches++;
  requestedQueries.push(url.searchParams.get("query"));
  if (mode === "429") { res.statusCode = 429; res.end("rate limited"); return; }
  if (mode === "401") { res.statusCode = 401; res.end("unauthorized"); return; }
  res.setHeader("content-type", "application/json");
  if (mode === "empty") { res.end(JSON.stringify({ videos: [] })); return; }
  res.end(JSON.stringify({ videos: [{ id: 123, url: "https://www.pexels.com/video/x-123/", video_files: [{ file_type: "video/mp4", width: 1920, height: 1080, fps: 60, link: `http://127.0.0.1:${server.address().port}/clip.mp4` }] }] }));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
process.env.PEXELS_API_BASE_URL = `http://127.0.0.1:${server.address().port}`;
// Imported after the base URL is set: assets.js reads it at module load.
const { fetchStockClip, stockSearchCacheKey, stockRetryWaitMs, isPexelsRateLimitError, resetStockSearchCacheForTests } = await import("../scripts/assets.js");

const reset = (nextMode) => { mode = nextMode; searches = 0; requestedQueries.length = 0; resetStockSearchCacheForTests(); };
const tmpOut = () => path.join(os.tmpdir(), `stock-${Math.random().toString(36).slice(2)}.mp4`);
function neutralRecorder() {
  const calls = [];
  const render = async ({ text, outPath, variant, label }) => { calls.push({ text, outPath, variant, label }); return { outPath }; };
  return { calls, render };
}

test("a query with no usable clip searches once and falls back to a neutral card, not scenery", async () => {
  reset("ok"); // search succeeds but the download 404s, so no candidate survives
  const n = neutralRecorder();
  const r1 = await fetchStockClip("person staring at phone", tmpOut(), { index: 0, renderNeutralClip: n.render, subjectKeywords: ["bitcoin"], neutralLabel: "Bitcoin Standard" });
  const r2 = await fetchStockClip("person staring at phone", tmpOut(), { index: 1, renderNeutralClip: n.render, subjectKeywords: ["bitcoin"], neutralLabel: "Bitcoin Standard" });
  assert.equal(r1.neutral, true);
  assert.equal(r2.neutral, true);
  assert.equal(n.calls.length, 2);
  assert.equal(n.calls[0].label, "Bitcoin Standard");
  assert.equal(searches, 2, "the scene query is searched once, and the cached miss is reused on the second scene");
  assert.deepEqual([...new Set(requestedQueries)].sort(), ["bitcoin", "person staring at phone"]);
  assert.ok(!requestedQueries.some((q) => /ocean|forest|mountain|sunset|calm nature/i.test(q || "")), "no generic scenery query is ever made");
});

test("an exhausted 429 window degrades the scene to a neutral card instead of failing the run", async () => {
  reset("429");
  const n = neutralRecorder();
  const logs = [];
  const w = console.warn, l = console.log;
  console.warn = (...a) => logs.push(a.join(" ")); console.log = (...a) => logs.push(a.join(" "));
  let result;
  try { result = await fetchStockClip("bitcoin chart", tmpOut(), { index: 4, renderNeutralClip: n.render, subjectKeywords: ["bitcoin"], neutralLabel: "Bitcoin Standard" }); }
  finally { console.warn = w; console.log = l; }
  assert.equal(result.neutral, true);
  assert.equal(n.calls.length, 1);
  assert.equal(searches, 5, "one initial attempt plus the four-step backoff ladder, then the card");
  assert.match(logs.join("\n"), /neutralFallbackClip/);
  assert.match(logs.join("\n"), /rateLimited/);
});

test("a 401 is still fatal: no neutral card, the run fails loudly", async () => {
  reset("401");
  const n = neutralRecorder();
  await assert.rejects(fetchStockClip("bitcoin", tmpOut(), { index: 0, renderNeutralClip: n.render }), /401/);
  assert.equal(n.calls.length, 0);
});

test("empty results for every subject query end on the card, with no unrelated-scenery request", async () => {
  reset("empty");
  const n = neutralRecorder();
  const r = await fetchStockClip("graph showing bitcoin price", tmpOut(), { index: 7, renderNeutralClip: n.render, subjectKeywords: ["bitcoin", "cryptocurrency", "digital finance"], neutralLabel: "Bitcoin Standard" });
  assert.equal(r.neutral, true);
  assert.deepEqual([...new Set(requestedQueries)].sort(), ["bitcoin", "cryptocurrency", "digital finance", "graph showing bitcoin price"]);
});

test("retry ladder waits minutes, honours Retry-After, and rate-limit errors are recognisable", () => {
  delete process.env.PEXELS_RETRY_WAITS_MS;
  try {
    assert.equal(stockRetryWaitMs(1), 15000);
    assert.equal(stockRetryWaitMs(4), 180000);
    assert.equal(stockRetryWaitMs(2, "7"), 7000);
    assert.equal(stockRetryWaitMs(1, "9999"), 300000, "Retry-After is capped");
  } finally { process.env.PEXELS_RETRY_WAITS_MS = "1,1,1,1"; }
  assert.equal(isPexelsRateLimitError(Object.assign(new Error("x"), { pexelsRateLimited: true })), true);
  assert.equal(isPexelsRateLimitError(new Error("Pexels search failed: 500")), false);
  assert.equal(stockSearchCacheKey("  Ocean   Waves ", "landscape"), "landscape|ocean waves");
});

test.after(() => server.close());
