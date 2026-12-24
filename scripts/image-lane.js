// Image lane: open-weight stills on Workers AI, inside a hard daily share of the free neuron pool.
//
// Why a lane instead of a plain API call (main, 2026-12-24): the paid image tools are replaceable
// by open models on the free allowance, but the free allowance is ONE pot of 10,000 neurons a day
// shared with the video runs and the HDL model. An image call that is just "another Workers AI
// call" competes with a countdown run for the same neurons, and the loser is a video that fails
// at 18:00 because a cover job spent the pool at 09:00. So images get their own ceiling, enforced
// here, and the video share is subtracted before an image is allowed to spend anything.
//
// Budget split (main, 2026-12-24 - set here, not in a note):
//   10,000  free pool, resets 00:00 UTC (Cloudflare's own figure)
//   -9,000  video reserve: three runs at the 2,500 fair share the cost model already assumes
//           (tests-offline/cost-model.test.mjs) plus 1,500 of retry/top-up headroom, because a
//           retry-heavy run is a real shape that has exhausted the pool before
//   =1,000  the image lane's day. At flux-1-schnell's rate that is 17 images at 1024x1024; at
//           flux-2-klein-4b's it is 9. A floor, not a limit on ambition: raise it deliberately
//           with IMAGE_LANE_DAILY_NEURONS, never past 2,500 (25%), where a single cover session
//           starts to be able to starve a video run.
//
// Licence line (main, 2026-12-24): the allowlist below is the ONLY way a model gets called, and a
// model that is not on it is refused by name rather than defaulted. Cloudflare hosts
// flux-2-dev next to the clean ones; its licence is non-commercial, and a book cover sold under it
// is a legal problem, not a taste problem. Nothing in between: on the list, or refused.
//
// The spend ledger is a file in the repo (automation-health/image-lane-usage.json) because GitHub
// runners are ephemeral and the pool is account-wide. It is committed back by the workflow, so the
// next run - any run, any branch - sees what today already spent.

import fs from "node:fs/promises";
import path from "node:path";
import fetch from "node-fetch";

export const DAILY_FREE_NEURONS = 10_000;
export const VIDEO_RUN_FAIR_SHARE_NEURONS = 2_500;
export const VIDEO_RUNS_RESERVED = 3;
export const VIDEO_RETRY_HEADROOM_NEURONS = 1_500;
// The floor video may never go below: three whole runs at the fair share the cost model already
// assumes. An image ceiling above that difference would make a video run impossible, so the
// difference is also the hard maximum.
export const VIDEO_FLOOR_NEURONS = VIDEO_RUNS_RESERVED * VIDEO_RUN_FAIR_SHARE_NEURONS; // 7,500
export const VIDEO_RESERVE_NEURONS = VIDEO_FLOOR_NEURONS + VIDEO_RETRY_HEADROOM_NEURONS; // 9,000
export const DEFAULT_IMAGE_DAILY_NEURONS = DAILY_FREE_NEURONS - VIDEO_RESERVE_NEURONS; // 1,000
export const MAX_IMAGE_DAILY_NEURONS = DAILY_FREE_NEURONS - VIDEO_FLOOR_NEURONS; // 2,500

export const DEFAULT_LEDGER_PATH = "automation-health/image-lane-usage.json";

// Published rates, read from developers.cloudflare.com/workers-ai/platform/pricing/ on 2026-12-24.
// A model with no row here cannot be priced, and an unpriceable model is refused: the ceiling is
// worthless if the cost is a guess.
export const RATE_CARD = {
  "@cf/black-forest-labs/flux-1-schnell": {
    kind: "tile-step",
    neuronsPer512Tile: 4.8,
    neuronsPerStep: 9.6,
    defaultSteps: 4,
    maxSteps: 8,
    // flux-1-schnell's schema is prompt/steps/seed only: sending width/height is rejected with
    // "Additional or unevaluated properties '/width, /height' not allowed" (run 51515185149).
    // It always returns 1024x1024, so that - not what the caller asked for - is what gets priced.
    acceptsSize: false,
    nativeWidth: 1024,
    nativeHeight: 1024,
    commercial: true,
    licence: "Apache-2.0",
    goodAt: "cover art, promo stills, thumbnail backgrounds; the best quality-per-second of the free set",
  },
  "@cf/black-forest-labs/flux-2-klein-4b": {
    kind: "megapixel",
    acceptsSize: true,
    neuronsPerOutputMegapixel: 104.2,
    neuronsPerInputMegapixel: 21.48,
    minBilledMegapixels: 1,
    commercial: true,
    licence: "Apache-2.0",
    goodAt: "volume, and image-to-image edits, which is how a series keeps one look",
  },
};

// Refused by name, with the reason in the error. Never silently downgraded to an allowed model:
// a caller that asked for the wrong thing should see that it asked for the wrong thing.
export const REFUSED_MODELS = {
  "@cf/black-forest-labs/flux-2-dev": {
    reason: "FLUX.2 [dev] is under Black Forest Labs' non-commercial licence (HF: flux-non-commercial-license). Output cannot be used on a book that is sold.",
  },
  "@cf/black-forest-labs/flux-2-klein-9b": {
    reason: "licence not verified as commercially usable. Refused until someone reads the licence and adds a row to RATE_CARD, not because it looks similar to the 4B.",
  },
};

export class ImageLaneLicenceError extends Error {
  constructor(message) {
    super(message);
    this.name = "ImageLaneLicenceError";
    this.licence = true;
  }
}

export class ImageLaneBudgetError extends Error {
  constructor(message, { spent, ceiling, cost } = {}) {
    super(message);
    this.name = "ImageLaneBudgetError";
    this.budget = true;
    this.spent = spent;
    this.ceiling = ceiling;
    this.cost = cost;
  }
}

export class WorkersAIQuotaError extends Error {
  constructor(message) {
    super(message);
    this.name = "WorkersAIQuotaError";
    this.quotaExhausted = true;
  }
}

// --- licence gate -----------------------------------------------------------

export function assertCommercialModel(model) {
  if (REFUSED_MODELS[model]) {
    throw new ImageLaneLicenceError(
      `Refused ${model}: ${REFUSED_MODELS[model].reason} Allowed models: ${Object.keys(RATE_CARD).join(", ")}.`
    );
  }
  const row = RATE_CARD[model];
  if (!row) {
    throw new ImageLaneLicenceError(
      `Refused ${model}: not on the image-lane allowlist. A model is either on the list with a priced rate and a verified commercial licence, or it is refused - there is no default.`
    );
  }
  if (!row.commercial) {
    throw new ImageLaneLicenceError(`Refused ${model}: marked non-commercial in the rate card.`);
  }
  return row;
}

// --- cost model -------------------------------------------------------------

export function estimateImageNeurons({ model, width = 1024, height = 1024, steps } = {}) {
  const row = assertCommercialModel(model);
  // A model that ignores size is priced at the size it really produces, never at the size asked
  // for: pricing a requested 1280x720 that comes back 1024x1024 would under-report the spend.
  const askedW = Math.max(1, Math.trunc(Number(width) || 0));
  const askedH = Math.max(1, Math.trunc(Number(height) || 0));
  const w = row.acceptsSize ? askedW : row.nativeWidth;
  const h = row.acceptsSize ? askedH : row.nativeHeight;
  if (row.kind === "tile-step") {
    const useSteps = Math.max(1, Math.trunc(Number(steps) || row.defaultSteps));
    if (useSteps > row.maxSteps) {
      throw new Error(`${model} accepts at most ${row.maxSteps} steps; ${useSteps} asked for. Cost would be wrong, so refusing.`);
    }
    const tiles = Math.ceil(w / 512) * Math.ceil(h / 512);
    return round(row.neuronsPer512Tile * tiles + row.neuronsPerStep * useSteps);
  }
  if (row.kind === "megapixel") {
    // Cloudflare's table is "per first MP (1024x1024)", so a megapixel here is 1024x1024 = 1,048,576
    // pixels, not 1,000,000. Using a decimal MP would have billed a plain 1024x1024 as 1.0486 MP
    // (109.26 instead of 104.20) and every estimate after it would drift.
    const mp = (w * h) / (1024 * 1024);
    return round(row.neuronsPerOutputMegapixel * Math.max(row.minBilledMegapixels, mp));
  }
  throw new Error(`${model}: rate card row has an unknown kind "${row.kind}"`);
}

const round = (n) => Math.round(n * 100) / 100;

// --- daily ceiling ----------------------------------------------------------

export function resolveDailyCeiling(env = process.env) {
  const raw = env.IMAGE_LANE_DAILY_NEURONS;
  if (raw == null || String(raw).trim() === "") return DEFAULT_IMAGE_DAILY_NEURONS;
  const asked = Number(raw);
  if (!Number.isFinite(asked) || asked <= 0) {
    throw new ImageLaneBudgetError(`IMAGE_LANE_DAILY_NEURONS="${raw}" is not a positive number; refusing to run with an unpriced ceiling.`);
  }
  if (asked > MAX_IMAGE_DAILY_NEURONS) {
    throw new ImageLaneBudgetError(
      `IMAGE_LANE_DAILY_NEURONS=${asked} would leave video below its ${VIDEO_FLOOR_NEURONS}-neuron floor (${VIDEO_RUNS_RESERVED} runs at ${VIDEO_RUN_FAIR_SHARE_NEURONS}), so the most the image lane can ever take is ${MAX_IMAGE_DAILY_NEURONS}. Crossing that is a decision for the owner, not an environment variable.`
    );
  }
  return asked;
}

// --- ledger -----------------------------------------------------------------

export function utcDateKey(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

export function emptyLedger(dateKey) {
  return { date: dateKey, neurons: 0, images: 0, byModel: {}, lastFailure: null };
}

// A missing ledger is a clean day. A corrupt one is NOT: it means today's spend is unknown, and
// spending on top of an unknown is how the pool disappears. Fail closed and say why.
export async function readLedger(ledgerPath = DEFAULT_LEDGER_PATH, now = new Date()) {
  const today = utcDateKey(now);
  let text;
  try {
    text = await fs.readFile(ledgerPath, "utf8");
  } catch (err) {
    if (err && err.code === "ENOENT") return emptyLedger(today);
    throw err;
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ImageLaneBudgetError(
      `${ledgerPath} is not valid JSON, so today's image spend is unknown. Refusing to spend rather than guess: fix or delete the file deliberately (deleting it re-opens the full ceiling).`
    );
  }
  if (!parsed || typeof parsed !== "object" || typeof parsed.date !== "string") {
    throw new ImageLaneBudgetError(`${ledgerPath} has no usable date field; refusing to spend on an unreadable ledger.`);
  }
  if (parsed.date !== today) return emptyLedger(today); // Cloudflare's pool resets 00:00 UTC too
  return {
    date: parsed.date,
    neurons: Number(parsed.neurons) || 0,
    images: Number(parsed.images) || 0,
    byModel: parsed.byModel && typeof parsed.byModel === "object" ? parsed.byModel : {},
    lastFailure: parsed.lastFailure ?? null,
  };
}

export async function writeLedger(ledger, ledgerPath = DEFAULT_LEDGER_PATH) {
  await fs.mkdir(path.dirname(ledgerPath), { recursive: true });
  await fs.writeFile(ledgerPath, JSON.stringify(ledger, null, 2) + "\n");
}

export function checkBudget({ ledger, cost, ceiling }) {
  const spent = Number(ledger?.neurons) || 0;
  const remaining = round(Math.max(0, ceiling - spent));
  const ok = cost <= remaining + 1e-9;
  return {
    ok,
    spent,
    remaining,
    cost,
    ceiling,
    reason: ok
      ? null
      : `Image lane daily ceiling reached for ${ledger?.date}: ${spent}/${ceiling} neurons spent, this image needs ${cost}. ` +
        `The ceiling keeps cover work from starving the video runs (${VIDEO_RESERVE_NEURONS} neurons are reserved for them); it resets 00:00 UTC.`,
  };
}

export function applySpend(ledger, { model, cost, now = new Date() }) {
  const today = utcDateKey(now);
  const base = ledger && ledger.date === today ? ledger : emptyLedger(today);
  const byModel = { ...base.byModel };
  byModel[model] = round((Number(byModel[model]) || 0) + cost);
  return {
    date: today,
    neurons: round((Number(base.neurons) || 0) + cost),
    images: (Number(base.images) || 0) + 1,
    byModel,
    lastFailure: base.lastFailure ?? null,
  };
}

// --- transport --------------------------------------------------------------

// Deliberately not cf-ai.js's run(): that function is module-private there, and this lane needs a
// transport it can be tested without. The one behaviour that MUST match cf-ai.js is the free-pool
// 429/4006 handling - nothing can bring the pool back before 00:00 UTC, so it is surfaced as its
// own error type and the caller is expected to stop, not retry.
export async function callWorkersAI(model, body) {
  const accountId = process.env.CF_ACCOUNT_ID;
  const token = process.env.CF_API_TOKEN;
  if (!accountId || !token) throw new Error("CF_ACCOUNT_ID / CF_API_TOKEN are not set; the image lane needs the same Workers AI credential the video pipeline uses.");
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text();
    if (res.status === 429 && (text.includes("4006") || text.includes("daily free allocation"))) {
      throw new WorkersAIQuotaError(`Workers AI free pool exhausted on ${model}: ${text.slice(0, 200)}. It resets 00:00 UTC; nothing in this process can recover it.`);
    }
    throw new Error(`Workers AI ${model} failed: ${res.status} ${text.slice(0, 300)}`);
  }
  const json = await res.json();
  if (!json.success) throw new Error(`Workers AI ${model} error: ${JSON.stringify(json.errors)}`);
  return json.result;
}

// --- the lane ---------------------------------------------------------------

// Reserves the neurons in the ledger BEFORE the call and keeps the reservation if the call fails
// after the request was sent: a failed generation may still have been billed, and spending less
// than we think we did is the direction that breaks the ceiling.
export async function generateImage({
  prompt,
  model = "@cf/black-forest-labs/flux-1-schnell",
  width = 1024,
  height = 1024,
  steps,
  outPath = null,
  ledgerPath = DEFAULT_LEDGER_PATH,
  now = new Date(),
  callModel = callWorkersAI,
  dryRun = false,
} = {}) {
  if (!prompt || !String(prompt).trim()) throw new Error("generateImage needs a prompt.");
  const row = assertCommercialModel(model);
  const cost = estimateImageNeurons({ model, width, height, steps });
  const ceiling = resolveDailyCeiling();
  const ledger = await readLedger(ledgerPath, now);
  const check = checkBudget({ ledger, cost, ceiling });

  if (dryRun) return { dryRun: true, model, cost, check, ledger };

  if (!check.ok) {
    const next = { ...ledger, lastFailure: { at: now.toISOString(), kind: "budget", cost, message: check.reason } };
    await writeLedger(next, ledgerPath).catch(() => {});
    throw new ImageLaneBudgetError(check.reason, { spent: check.spent, ceiling, cost });
  }

  const reserved = applySpend(ledger, { model, cost, now });
  await writeLedger(reserved, ledgerPath);

  const body = { prompt: String(prompt).trim() };
  if (row.acceptsSize) {
    if (width) body.width = Math.trunc(width);
    if (height) body.height = Math.trunc(height);
  }
  if (row.kind === "tile-step") body.steps = Math.max(1, Math.trunc(Number(steps) || row.defaultSteps));

  let result;
  try {
    result = await callModel(model, body);
  } catch (err) {
    const failed = { ...reserved, lastFailure: { at: now.toISOString(), kind: "call", cost, message: String(err && err.message ? err.message : err).slice(0, 500) } };
    await writeLedger(failed, ledgerPath).catch(() => {});
    throw err;
  }

  const base64 = typeof result === "string" ? result : result && (result.image || result.image_base64 || null);
  if (!base64) throw new Error(`${model} returned no image field; got keys: ${Object.keys(result || {}).join(", ") || "none"}`);

  let bytes = null;
  if (outPath) {
    const buf = Buffer.from(base64, "base64");
    await fs.mkdir(path.dirname(path.resolve(outPath)), { recursive: true });
    await fs.writeFile(outPath, buf);
    bytes = buf.length;
  }

  const size = row.acceptsSize
    ? { width: Math.trunc(width), height: Math.trunc(height) }
    : { width: row.nativeWidth, height: row.nativeHeight };
  return { model, cost, outPath, bytes, size, requestedSizeIgnored: !row.acceptsSize, ledger: reserved, check: checkBudget({ ledger: reserved, cost: 0, ceiling }) };
}

// --- CLI --------------------------------------------------------------------
// node scripts/image-lane.js --prompt="..." [--model=...] [--width=1280 --height=720]
//   [--out=thumb-backgrounds/slug.jpg] [--dry-run] [--budget]
// Prints one line per decision so a failed run in Actions explains itself in the log.
async function main() {
  const args = process.argv.slice(2);
  const arg = (name, dflt = null) => {
    const hit = args.find((a) => a.startsWith(`--${name}=`));
    return hit ? hit.split("=").slice(1).join("=") : dflt;
  };
  const flag = (name) => args.includes(`--${name}`);

  const ledgerPath = arg("ledger", DEFAULT_LEDGER_PATH);
  const ceiling = resolveDailyCeiling();

  if (flag("budget")) {
    const ledger = await readLedger(ledgerPath);
    const left = round(Math.max(0, ceiling - ledger.neurons));
    console.log(
      `Image lane ${ledger.date}: ${ledger.neurons}/${ceiling} neurons spent over ${ledger.images} image(s); ${left} left. ` +
        `Video reserve held back: ${VIDEO_RESERVE_NEURONS} of ${DAILY_FREE_NEURONS}. Resets 00:00 UTC.`
    );
    return;
  }

  const prompt = arg("prompt");
  if (!prompt) {
    console.error("Needs --prompt=..., or --budget to print the day's remaining neurons.");
    process.exit(2);
  }
  const model = arg("model", "@cf/black-forest-labs/flux-1-schnell");
  const width = Number(arg("width", "1024"));
  const height = Number(arg("height", "1024"));
  const steps = arg("steps") ? Number(arg("steps")) : undefined;
  const outPath = arg("out");

  try {
    const res = await generateImage({ prompt, model, width, height, steps, outPath, ledgerPath, dryRun: flag("dry-run") });
    if (res.dryRun) {
      console.log(`DRY   ${model} ${width}x${height} costs ${res.cost} neurons; ${res.check.remaining} of ${ceiling} left today. Nothing was generated.`);
      return;
    }
    console.log(`OK    ${model} ${width}x${height} cost ${res.cost} neurons; day now ${res.ledger.neurons}/${ceiling} over ${res.ledger.images} image(s).`);
    if (res.requestedSizeIgnored) {
      console.log(`SIZE  ${model} produces ${res.size.width}x${res.size.height} and takes no width/height; the ${width}x${height} asked for is applied downstream by the thumbnail renderer.`);
    }
    if (res.outPath) console.log(`WROTE ${res.outPath} (${res.bytes} bytes)`);
  } catch (err) {
    if (err && (err.budget || err.licence || err.quotaExhausted)) {
      console.error(`STOP  ${err.name}: ${err.message}`);
      console.log(`::error title=${err.name}::${String(err.message).slice(0, 400)}`);
      process.exit(1);
    }
    throw err;
  }
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err && err.stack ? err.stack : String(err));
    process.exit(1);
  });
}
