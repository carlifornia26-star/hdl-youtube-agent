// Image lane: licence gate, cost model, daily ceiling, ledger. Offline, no network, no credential.
//
// The three things that must never regress (main, 2026-12-24):
//   1. a non-commercial model cannot be called, and cannot be called "by accident" via a default;
//   2. the image lane cannot spend past its own ceiling, and the ceiling cannot be raised past the
//      point where it eats a video run's share;
//   3. an unreadable ledger fails closed, because spending on top of an unknown day is how the
//      shared 10,000-neuron pool disappears.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  RATE_CARD,
  REFUSED_MODELS,
  DAILY_FREE_NEURONS,
  VIDEO_FLOOR_NEURONS,
  VIDEO_RESERVE_NEURONS,
  DEFAULT_IMAGE_DAILY_NEURONS,
  MAX_IMAGE_DAILY_NEURONS,
  ImageLaneLicenceError,
  ImageLaneBudgetError,
  assertCommercialModel,
  estimateImageNeurons,
  resolveDailyCeiling,
  utcDateKey,
  emptyLedger,
  readLedger,
  writeLedger,
  checkBudget,
  applySpend,
  generateImage,
} from "../scripts/image-lane.js";

const SCHNELL = "@cf/black-forest-labs/flux-1-schnell";
const KLEIN = "@cf/black-forest-labs/flux-2-klein-4b";
const DEV = "@cf/black-forest-labs/flux-2-dev";
const KLEIN9 = "@cf/black-forest-labs/flux-2-klein-9b";

const tmpLedger = async (name = "image-lane.json") => path.join(await fs.mkdtemp(path.join(os.tmpdir(), "img-")), name);
const now = new Date("2026-12-24T09:00:00Z");

// --- licence gate -----------------------------------------------------------

test("flux-2-dev is refused by name, with the non-commercial reason in the message", () => {
  assert.throws(
    () => assertCommercialModel(DEV),
    (err) => err instanceof ImageLaneLicenceError && /non-commercial/i.test(err.message) && err.message.includes(DEV)
  );
});

test("flux-2-klein-9b is refused as unverified rather than assumed safe", () => {
  assert.throws(() => assertCommercialModel(KLEIN9), (err) => err instanceof ImageLaneLicenceError && /licence not verified/i.test(err.message));
});

test("a model nobody listed is refused - there is no default model", () => {
  assert.throws(() => assertCommercialModel("@cf/stabilityai/stable-diffusion-xl-base-1.0"), (err) => err instanceof ImageLaneLicenceError && /allowlist/i.test(err.message));
});

test("every refused model carries a reason, and no refused model is also in the rate card", () => {
  for (const [id, row] of Object.entries(REFUSED_MODELS)) {
    assert.ok(row.reason && row.reason.length > 20, `${id} needs a real reason`);
    assert.equal(RATE_CARD[id], undefined, `${id} cannot be both refused and allowed`);
  }
});

test("the two allowed models are the commercially clean ones", () => {
  assert.equal(RATE_CARD[SCHNELL].licence, "Apache-2.0");
  assert.equal(RATE_CARD[KLEIN].licence, "Apache-2.0");
  assert.equal(RATE_CARD[SCHNELL].commercial, true);
  assert.equal(RATE_CARD[KLEIN].commercial, true);
});

// --- cost model -------------------------------------------------------------

test("flux-1-schnell 1024x1024 at 4 steps is 57.6 neurons (4 tiles x 4.80 + 4 steps x 9.60)", () => {
  assert.equal(estimateImageNeurons({ model: SCHNELL, width: 1024, height: 1024 }), 57.6);
});

test("flux-1-schnell takes no width/height, so it is always priced at its native 1024x1024", () => {
  // run 51515185149: sending width/height to flux-1-schnell is rejected outright, and the model
  // always returns 1024x1024 - so a 1280x720 request still costs exactly one 1024x1024 image.
  assert.equal(estimateImageNeurons({ model: SCHNELL, width: 1280, height: 720 }), 57.6);
  assert.equal(estimateImageNeurons({ model: SCHNELL, width: 512, height: 512 }), 57.6);
});

test("flux-1-schnell refuses more steps than the model accepts instead of mispricing them", () => {
  assert.throws(() => estimateImageNeurons({ model: SCHNELL, width: 1024, height: 1024, steps: 12 }), /at most 8 steps/);
});

test("flux-2-klein-4b bills a 1 MP minimum: 1024x1024 and 512x512 both cost 104.2", () => {
  assert.equal(estimateImageNeurons({ model: KLEIN, width: 1024, height: 1024 }), 104.2);
  assert.equal(estimateImageNeurons({ model: KLEIN, width: 512, height: 512 }), 104.2);
});

test("flux-2-klein-4b scales per megapixel above 1024x1024", () => {
  // Cloudflare's "first MP" is 1024x1024, so 2048x2048 is 4 MP -> 416.8
  assert.equal(estimateImageNeurons({ model: KLEIN, width: 2048, height: 2048 }), 416.8);
});

test("flux-2-klein-4b does accept a size, and it is sent", async () => {
  const p = await tmpLedger();
  let seen = null;
  const res = await generateImage({
    prompt: "a cover", model: KLEIN, width: 1280, height: 720, ledgerPath: p, now,
    callModel: async (model, body) => { seen = body; return { image: Buffer.from("x").toString("base64") }; },
  });
  assert.equal(seen.width, 1280);
  assert.equal(seen.height, 720);
  assert.equal(res.requestedSizeIgnored, false);
});

test("an unlisted model cannot be priced, so it cannot be estimated", () => {
  assert.throws(() => estimateImageNeurons({ model: DEV, width: 1024, height: 1024 }), ImageLaneLicenceError);
});

// --- ceiling ----------------------------------------------------------------

test("the default ceiling is the pool minus the video reserve", () => {
  assert.equal(DEFAULT_IMAGE_DAILY_NEURONS, 1_000);
  assert.equal(VIDEO_RESERVE_NEURONS, 9_000);
  assert.equal(DEFAULT_IMAGE_DAILY_NEURONS + VIDEO_RESERVE_NEURONS, DAILY_FREE_NEURONS);
  assert.equal(resolveDailyCeiling({}), 1_000);
});

test("the ceiling can be raised deliberately, but never past three full video runs", () => {
  assert.equal(resolveDailyCeiling({ IMAGE_LANE_DAILY_NEURONS: "1500" }), 1_500);
  assert.equal(resolveDailyCeiling({ IMAGE_LANE_DAILY_NEURONS: String(MAX_IMAGE_DAILY_NEURONS) }), 2_500);
  assert.throws(() => resolveDailyCeiling({ IMAGE_LANE_DAILY_NEURONS: "2501" }), ImageLaneBudgetError);
  assert.throws(() => resolveDailyCeiling({ IMAGE_LANE_DAILY_NEURONS: "9000" }), ImageLaneBudgetError);
  assert.equal(MAX_IMAGE_DAILY_NEURONS + VIDEO_FLOOR_NEURONS, DAILY_FREE_NEURONS);
});

test("a nonsense ceiling refuses to run rather than defaulting silently", () => {
  assert.throws(() => resolveDailyCeiling({ IMAGE_LANE_DAILY_NEURONS: "lots" }), ImageLaneBudgetError);
  assert.throws(() => resolveDailyCeiling({ IMAGE_LANE_DAILY_NEURONS: "0" }), ImageLaneBudgetError);
});

// --- budget arithmetic ------------------------------------------------------

test("17 schnell images fit in the 1,000-neuron day and the 18th does not", () => {
  const cost = estimateImageNeurons({ model: SCHNELL, width: 1024, height: 1024 });
  let ledger = emptyLedger(utcDateKey(now));
  for (let i = 0; i < 17; i++) {
    const check = checkBudget({ ledger, cost, ceiling: DEFAULT_IMAGE_DAILY_NEURONS });
    assert.equal(check.ok, true, `image ${i + 1} should fit`);
    ledger = applySpend(ledger, { model: SCHNELL, cost, now });
  }
  assert.equal(ledger.images, 17);
  assert.equal(ledger.neurons, 979.2);
  const blocked = checkBudget({ ledger, cost, ceiling: DEFAULT_IMAGE_DAILY_NEURONS });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.remaining, 20.8);
  assert.match(blocked.reason, /ceiling reached/);
  assert.match(blocked.reason, /reserved for them/);
  assert.match(blocked.reason, /00:00 UTC/);
});

test("the ledger rolls over at the UTC date change, which is when the pool resets", () => {
  const spent = applySpend(emptyLedger("2026-12-24"), { model: SCHNELL, cost: 57.6, now });
  assert.equal(spent.neurons, 57.6);
  const nextDay = applySpend(spent, { model: SCHNELL, cost: 57.6, now: new Date("2026-12-25T00:00:01Z") });
  assert.equal(nextDay.date, "2026-12-25");
  assert.equal(nextDay.neurons, 57.6);
  assert.equal(nextDay.images, 1);
});

test("applySpend keeps a per-model breakdown instead of one anonymous number", () => {
  let l = emptyLedger(utcDateKey(now));
  l = applySpend(l, { model: SCHNELL, cost: 57.6, now });
  l = applySpend(l, { model: KLEIN, cost: 104.2, now });
  assert.equal(l.byModel[SCHNELL], 57.6);
  assert.equal(l.byModel[KLEIN], 104.2);
  assert.equal(l.neurons, 161.8);
});

// --- ledger file ------------------------------------------------------------

test("a missing ledger is a clean day", async () => {
  const p = await tmpLedger();
  const l = await readLedger(p, now);
  assert.deepEqual(l, emptyLedger("2026-12-24"));
});

test("a ledger from another day is treated as empty", async () => {
  const p = await tmpLedger();
  await writeLedger({ date: "2026-12-20", neurons: 900, images: 15, byModel: {}, lastFailure: null }, p);
  const l = await readLedger(p, now);
  assert.equal(l.neurons, 0);
  assert.equal(l.date, "2026-12-24");
});

test("a corrupt ledger fails closed with an explanation", async () => {
  const p = await tmpLedger();
  await fs.writeFile(p, "{not json");
  await assert.rejects(() => readLedger(p, now), (err) => err instanceof ImageLaneBudgetError && /not valid JSON/.test(err.message));
});

test("a ledger with no date field fails closed", async () => {
  const p = await tmpLedger();
  await fs.writeFile(p, JSON.stringify({ neurons: 5 }));
  await assert.rejects(() => readLedger(p, now), ImageLaneBudgetError);
});

// --- the lane end to end, with a stubbed transport --------------------------

test("generateImage refuses before any network call when the day is spent", async () => {
  const p = await tmpLedger();
  await writeLedger({ date: "2026-12-24", neurons: 990, images: 17, byModel: {}, lastFailure: null }, p);
  let calls = 0;
  await assert.rejects(
    () => generateImage({ prompt: "a cover", model: SCHNELL, ledgerPath: p, now, callModel: async () => { calls++; return { image: "AAAA" }; } }),
    (err) => err instanceof ImageLaneBudgetError && /ceiling reached/.test(err.message)
  );
  assert.equal(calls, 0, "no request may be sent once the ceiling is reached");
  const after = await readLedger(p, now);
  assert.equal(after.neurons, 990, "a refused image must not add spend");
  assert.equal(after.lastFailure.kind, "budget", "the refusal is recorded for the next reader");
});

test("generateImage refuses a non-commercial model before any network call", async () => {
  const p = await tmpLedger();
  let calls = 0;
  await assert.rejects(
    () => generateImage({ prompt: "a cover", model: DEV, ledgerPath: p, now, callModel: async () => { calls++; return { image: "AAAA" }; } }),
    ImageLaneLicenceError
  );
  assert.equal(calls, 0);
});

test("generateImage writes the bytes, records the spend, and sends only what the model accepts", async () => {
  const p = await tmpLedger();
  const out = path.join(path.dirname(p), "bg.jpg");
  let seen = null;
  const res = await generateImage({
    prompt: "a dark corridor",
    model: SCHNELL,
    width: 1280,
    height: 720,
    ledgerPath: p,
    outPath: out,
    now,
    callModel: async (model, body) => { seen = { model, body }; return { image: Buffer.from("hello").toString("base64") }; },
  });
  assert.equal(seen.model, SCHNELL);
  // no width/height: flux-1-schnell rejects them (run 51515185149)
  assert.deepEqual(seen.body, { prompt: "a dark corridor", steps: 4 });
  assert.equal(res.cost, 57.6);
  assert.deepEqual(res.size, { width: 1024, height: 1024 });
  assert.equal(res.requestedSizeIgnored, true);
  assert.equal(res.bytes, 5);
  assert.equal(await fs.readFile(out, "utf8"), "hello");
  const after = await readLedger(p, now);
  assert.equal(after.neurons, 57.6);
  assert.equal(after.images, 1);
});

test("a failed call keeps its reservation and records the failure", async () => {
  const p = await tmpLedger();
  await assert.rejects(
    () => generateImage({ prompt: "x", model: SCHNELL, ledgerPath: p, now, callModel: async () => { throw new Error("500 upstream"); } }),
    /500 upstream/
  );
  const after = await readLedger(p, now);
  assert.equal(after.neurons, 57.6, "the request may have been billed; spend is kept");
  assert.equal(after.lastFailure.kind, "call");
});

test("dry run prices the image and touches nothing", async () => {
  const p = await tmpLedger();
  let calls = 0;
  const res = await generateImage({ prompt: "x", model: KLEIN, ledgerPath: p, now, dryRun: true, callModel: async () => { calls++; return {}; } });
  assert.equal(res.dryRun, true);
  assert.equal(res.cost, 104.2);
  assert.equal(calls, 0);
  await assert.rejects(() => fs.readFile(p, "utf8"), /ENOENT/);
});

test("a response with no image field is an error, not an empty file", async () => {
  const p = await tmpLedger();
  await assert.rejects(
    () => generateImage({ prompt: "x", model: SCHNELL, ledgerPath: p, now, callModel: async () => ({}) }),
    /returned no image field/
  );
});
