// Slot trigger: start a workflow GitHub's scheduler dropped (main, 2026-12-25).
//
// GitHub's cron is best effort. On 24 December the 22:20Z teaser slot produced no run at all while
// other schedules fired in the same window, and seven of December's twenty-four missed slots had no
// run created - a fault no care inside a workflow can fix. This Worker is the outside observer: it
// checks whether the run for a slot exists inside that slot's grace window, and starts the workflow
// itself only when the window has closed with nothing there.
//
// The rules that matter, all deliberate:
//   * Grace is per slot and generous. The countdown has landed 3h, 4.5h, 4.7h and 6h late, so its
//     window is 9 hours. The teaser has never been seen late, only dropped, so 7 hours. A late
//     upload is better than a wasted run that gets refused at the pipeline's own slot claim.
//   * A run that exists and failed is NOT a dropped slot. It is a failed run, which the alert
//     workflow already reports; this Worker stays out of it.
//   * One dispatch per slot, ever, recorded in KV before the dispatch is attempted. A retried
//     Worker, a redeploy or a second isolate cannot fire twice.
//   * A dispatch cannot produce a duplicate video: the pipeline's claimed-slot check refuses to
//     publish a second video into a slot that is already claimed, so the worst case is a run that
//     fails loudly at publish.
//   * The GitHub token is a Worker secret. It is never in this file, wrangler.toml or the repo.

export const SLOTS = [
  // The inputs are the workflow's own workflow_dispatch inputs, not invented here: the countdown
  // takes `language` (its public slot is English) and the teaser takes `channel`, where "auto" means
  // "the channel the 22:20Z schedule would have picked", resolved inside the workflow so the rotation
  // cannot drift between the scheduled path and this one.
  // 00:10Z, not 18:00Z (main, 2026-12-27), to match the cron: the countdown now runs just after the
  // Workers AI free pool resets. Left at 18:00Z this Worker would fire a spurious dispatch at 03:10Z
  // every day for a slot that no longer exists.
  { key: "countdown", workflow: "series-countdown.yml", hourUtc: 0, minuteUtc: 10, graceHours: 9, inputs: { language: "en" } },
  { key: "teaser", workflow: "daily-video.yml", hourUtc: 22, minuteUtc: 20, graceHours: 7, inputs: { channel: "auto" } },
  // The Sunday 04:00Z localized run is deliberately NOT dispatchable: it is a channel-1 test run and
  // the owner's channel 1 is not something an outside trigger starts on its own. It is still reported
  // when it is missing; it just is not filled.
  { key: "teaser-localized", workflow: "daily-video.yml", hourUtc: 4, minuteUtc: 0, graceHours: 7, sundaysOnly: true, dispatchable: false },
];

export function dueAt(dayIso, slot) {
  const day = new Date(`${dayIso}T00:00:00Z`);
  return new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), slot.hourUtc, slot.minuteUtc, 0));
}

// Which slots are past their grace window and unserved, given the runs we know about and what has
// already been dispatched. Pure, so the decision can be tested without a network.
export function decide({ now, runs, dispatched, days = 2, slots = SLOTS }) {
  const out = [];
  const todayIso = new Date(now).toISOString().slice(0, 10);
  for (let back = 0; back < days; back += 1) {
    const dayIso = new Date(Date.parse(`${todayIso}T00:00:00Z`) - back * 86400_000).toISOString().slice(0, 10);
    const weekday = new Date(`${dayIso}T00:00:00Z`).getUTCDay();
    for (const slot of slots) {
      if (slot.sundaysOnly && weekday !== 0) continue;
      const due = dueAt(dayIso, slot);
      const close = new Date(due.getTime() + slot.graceHours * 3600_000);
      if (now < close) continue; // still inside the window: absence is not yet a fault
      const slotKey = `${dayIso}:${slot.key}`;
      const served = runs.some((r) => {
        if (r.workflow !== slot.workflow) return false;
        const t = Date.parse(r.created_at);
        return t >= due.getTime() && t <= close.getTime();
      });
      if (served) continue;
      out.push({ slotKey, dayIso, slot, due, close, dispatchable: slot.dispatchable !== false, alreadyDispatched: Boolean(dispatched[slotKey]) });
    }
  }
  return out;
}

async function listRuns({ repo, token, sinceIso }) {
  const url = `https://api.github.com/repos/${repo}/actions/runs?per_page=100&created=%3E%3D${sinceIso}`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "User-Agent": "hdl-slot-trigger" },
  });
  if (!res.ok) throw new Error(`list runs ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const body = await res.json();
  return (body.workflow_runs || []).map((r) => ({ id: r.id, workflow: (r.path || "").split("/").pop(), created_at: r.created_at, conclusion: r.conclusion }));
}

async function dispatch({ repo, token, workflow, inputs = {} }) {
  const url = `https://api.github.com/repos/${repo}/actions/workflows/${workflow}/dispatches`;
  const res = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "User-Agent": "hdl-slot-trigger", "Content-Type": "application/json" },
    body: JSON.stringify({ ref: "main", inputs }),
  });
  if (!res.ok && res.status !== 204) throw new Error(`dispatch ${workflow} ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return true;
}

async function checkAndMaybeFire(env, now = Date.now()) {
  const repo = env.REPO;
  const token = env.GH_TOKEN;
  if (!repo || !token) throw new Error("REPO and GH_TOKEN must be set");
  const runs = await listRuns({ repo, token, sinceIso: new Date(now - 3 * 86400_000).toISOString() });
  const dispatched = {};
  const todayIso = new Date(now).toISOString().slice(0, 10);
  for (let back = 0; back < 2; back += 1) {
    const dayIso = new Date(Date.parse(`${todayIso}T00:00:00Z`) - back * 86400_000).toISOString().slice(0, 10);
    for (const s of SLOTS) {
      const key = `${dayIso}:${s.key}`;
      const seen = await env.SLOTS.get(key);
      if (seen) dispatched[key] = seen;
    }
  }
  const actions = decide({ now, runs, dispatched });
  const results = [];
  for (const a of actions) {
    if (!a.dispatchable) { results.push({ slotKey: a.slotKey, action: "report-only" }); continue; }
    if (a.alreadyDispatched) { results.push({ slotKey: a.slotKey, action: "already-dispatched" }); continue; }
    // Record first, then dispatch: a crash between the two leaves a slot recorded but unstarted, a
    // visible miss rather than a duplicate run.
    await env.SLOTS.put(a.slotKey, JSON.stringify({ at: new Date(now).toISOString(), workflow: a.slot.workflow }));
    await dispatch({ repo, token, workflow: a.slot.workflow, inputs: a.slot.inputs || {} });
    results.push({ slotKey: a.slotKey, action: "dispatched", workflow: a.slot.workflow, due: a.due.toISOString() });
  }
  return { checked: SLOTS.length, runs: runs.length, fired: results.filter((r) => r.action === "dispatched").length, results };
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(checkAndMaybeFire(env).then((r) => console.log(JSON.stringify(r))).catch((e) => console.error(`slot-trigger failed: ${e.message}`)));
  },
  async fetch(request, env) {
    // Read-only: what the Worker sees right now and what it would fire. A GET never dispatches.
    if (request.method !== "GET") return new Response("method not allowed", { status: 405 });
    try {
      const runs = await listRuns({ repo: env.REPO, token: env.GH_TOKEN, sinceIso: new Date(Date.now() - 3 * 86400_000).toISOString() });
      const actions = decide({ now: Date.now(), runs, dispatched: {} });
      return Response.json({ runs: runs.length, wouldFire: actions.map((a) => a.slotKey) });
    } catch (e) {
      return Response.json({ error: e.message }, { status: 500 });
    }
  },
};
