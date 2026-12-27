// Is Workers AI answering, and if it is, is there an entry to publish? (main, 2026-12-27)
//
// Error 4006 is not the documented daily limit (3036): it is a Cloudflare defect that refuses
// inference account-wide and can outlive 00:00Z by roughly a day after the usage that tripped it.
// So neither "wait for the reset" nor "retry the run" is a plan. A three-token request to a small
// model costs about 0.09 neurons, so this probes hourly for about two neurons a day and dispatches
// the countdown the moment inference works again. A block is a NOTICE, never a failed run: a known
// upstream defect that paints the Actions tab red is how a team learns to ignore red.
//
// The probe does not guess which entry is missing. It reads countdown-state.json, which records one
// video per entry with its publishAt, and it dispatches at most once per UTC day.
import fs from "node:fs/promises";

// llama-3.1-8b-instruct-fast, not the 1b model: @cf/meta/llama-3.2-1b-instruct was deprecated on
// 2026-11-20 and now answers HTTP 410/5028 (run 52072957950, 09:07Z), which the probe would have
// reported as an error - correctly, and uselessly. This is the small model the pipeline already uses.
export const PROBE_MODEL = "@cf/meta/llama-3.1-8b-instruct-fast";
export const PROBE_URL = (accountId) => `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${PROBE_MODEL}`;
export const DISPATCH_RECORD = "automation-health/ai-probe.json";
export const COUNTDOWN_STATE = "countdown-state.json";

// Three outcomes, and only one of them is a fault: ok, blocked (the known defect), error (anything
// else - a bad token, a renamed model, a 500). "blocked" must never be reported as "error", and
// "error" must never be swallowed as "blocked".
export function classifyProbe(status, text) {
  const body = String(text ?? "");
  if (status >= 200 && status < 300 && !/"success"\s*:\s*false/.test(body)) return "ok";
  if (body.includes("4006") || /daily free allocation/i.test(body)) return "blocked";
  if (status === 429) return "blocked";
  return "error";
}

export function utcDay(date = new Date()) {
  return new Date(date).toISOString().slice(0, 10);
}

// The entry for a day exists when the state has a video scheduled to publish on that day.
export function entryExists(state, day) {
  return (state?.videos || []).some((v) => String(v.publishAt || "").slice(0, 10) === day);
}

// Dispatch at most once per day, and never for a day that already has an entry.
export function shouldDispatch({ state, record, now = new Date() }) {
  const day = utcDay(now);
  if (entryExists(state, day)) return { dispatch: false, day, why: "entry already in state" };
  if (record?.date === day && record?.dispatchedAt) return { dispatch: false, day, why: "already dispatched today" };
  return { dispatch: true, day, why: "no entry for today" };
}

async function readJson(path, fallback) {
  try { return JSON.parse(await fs.readFile(path, "utf8")); } catch { return fallback; }
}

async function dispatchCountdown({ repo, token }) {
  const res = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/series-countdown.yml/dispatches`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "hdl-ai-probe",
    },
    body: JSON.stringify({ ref: "main", inputs: { script_only: "false", language: "en" } }),
  });
  if (res.status !== 204) throw new Error(`dispatch failed: HTTP ${res.status} ${String(await res.text()).slice(0, 200)}`);
}

async function main() {
  const accountId = process.env.CF_ACCOUNT_ID;
  const token = process.env.CF_API_TOKEN;
  if (!accountId || !token) {
    console.log("PROBE: skipped - CF_ACCOUNT_ID or CF_API_TOKEN is not set");
    return 0;
  }
  let status = 0;
  let text = "";
  try {
    const res = await fetch(PROBE_URL(accountId), {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content: "ping" }], max_tokens: 3 }),
    });
    status = res.status;
    text = await res.text();
  } catch (e) {
    console.log(`::error title=Workers AI probe could not reach the API::${String(e.message).slice(0, 200)}`);
    return 1;
  }

  const verdict = classifyProbe(status, text);
  if (verdict === "blocked") {
    const msg = `Workers AI is blocked (HTTP ${status}, 4006 family). The entry is deferred and the probe will try again next hour; nothing to fix on our side.`;
    console.log(`PROBE: blocked - ${msg}`);
    console.log(`::notice title=Workers AI blocked - countdown deferred::${msg}`);
    return 0;
  }
  if (verdict === "error") {
    const msg = `Workers AI probe failed with HTTP ${status}: ${text.slice(0, 300)}`;
    console.log(`PROBE: error - ${msg}`);
    console.log(`::error title=Workers AI probe failed::${msg.slice(0, 400)}`);
    return 1;
  }

  console.log(`PROBE: ok - ${PROBE_MODEL} answered with HTTP ${status} (about 0.09 neurons)`);
  const state = await readJson(COUNTDOWN_STATE, { videos: [] });
  const record = await readJson(DISPATCH_RECORD, null);
  const decision = shouldDispatch({ state, record });
  if (!decision.dispatch) {
    console.log(`PROBE: no dispatch for ${decision.day} - ${decision.why}`);
    return 0;
  }
  const repo = process.env.REPO;
  const ghToken = process.env.GITHUB_TOKEN;
  if (!repo || !ghToken) {
    console.log(`PROBE: dispatch needed for ${decision.day}, but REPO/GITHUB_TOKEN is not set - not dispatching`);
    return 0;
  }
  await dispatchCountdown({ repo, token: ghToken });
  await fs.mkdir("automation-health", { recursive: true });
  await fs.writeFile(DISPATCH_RECORD, JSON.stringify({ date: decision.day, dispatchedAt: new Date().toISOString(), why: decision.why }, null, 2) + "\n");
  console.log(`PROBE: dispatched the countdown for ${decision.day} (${decision.why}) and recorded it in ${DISPATCH_RECORD}`);
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().then((code) => { process.exitCode = code; }).catch((e) => {
    console.error(`probe failed: ${e.message}`);
    process.exitCode = 1;
  });
}
