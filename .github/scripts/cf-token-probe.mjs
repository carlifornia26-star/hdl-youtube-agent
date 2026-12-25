// Probe the Cloudflare API token, then deploy the slot trigger Worker over REST if it is allowed.
// Everything the operator needs goes to the job summary: the log does not render for this account.
import { readFileSync, appendFileSync } from "node:fs";

const token = process.env.CF_TOKEN;
const account = process.env.CF_ACCOUNT;
const API = "https://api.cloudflare.com/client/v4";
const out = [];
const say = (s) => { out.push(s); console.log(s); };

async function api(path, init = {}) {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, ...(init.headers || {}) },
  });
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { body = text.slice(0, 400); }
  return { status: res.status, ok: res.ok, body };
}

function summarise(label, r) {
  const errors = r.body && r.body.errors ? JSON.stringify(r.body.errors).slice(0, 500) : "";
  say(`- ${label}: HTTP ${r.status}${r.ok ? " ok" : " FAILED"} ${errors}`);
}

async function main() {
  say("## Cloudflare token probe");
  say("");
  say(`Account id present: ${account ? "yes" : "no"}; token present: ${token ? "yes" : "no"}`);
  say("");

  const verify = await api("/user/tokens/verify");
  summarise("token verify", verify);

  const memberships = await api(`/accounts/${account}/memberships`);
  if (memberships.ok && Array.isArray(memberships.body?.result)) {
    const roles = memberships.body.result.map((m) => m?.roles?.[0]?.name).filter(Boolean);
    say(`- account roles: ${roles.join(", ") || "none listed"}`);
  } else {
    summarise("account memberships", memberships);
  }

  // Cheapest possible proof of Workers Scripts:Edit: upload a one-line module, then delete it.
  const probeName = "hdl-token-probe";
  const probeModule = "export default { fetch() { return new Response('probe'); } };";
  const fd = new FormData();
  fd.set("metadata", new Blob([JSON.stringify({ main_module: "index.js", compatibility_date: "2026-12-01" })], { type: "application/json" }));
  fd.set("index.js", new Blob([probeModule], { type: "application/javascript+module" }), "index.js");
  const upload = await api(`/accounts/${account}/workers/scripts/${probeName}`, { method: "PUT", body: fd });
  summarise("probe script upload (Workers Scripts:Edit)", upload);

  if (upload.ok) {
    const del = await api(`/accounts/${account}/workers/scripts/${probeName}`, { method: "DELETE" });
    summarise("probe script delete", del);

    const src = readFileSync("workers/slot-trigger/src/index.js", "utf8");
    const meta = {
      main_module: "index.js",
      compatibility_date: "2026-12-01",
      bindings: [
        { type: "kv_namespace", name: "SLOTS", namespace_id: "d39115c9339b457dbbbbacb58e09ed4b" },
        { type: "plain_text", name: "REPO", text: "carlifornia26-star/hdl-youtube-agent" },
      ],
    };
    const fd2 = new FormData();
    fd2.set("metadata", new Blob([JSON.stringify(meta)], { type: "application/json" }));
    fd2.set("index.js", new Blob([src], { type: "application/javascript+module" }), "index.js");
    const deploy = await api(`/accounts/${account}/workers/scripts/hdl-slot-trigger`, { method: "PUT", body: fd2 });
    summarise("slot trigger deploy", deploy);

    if (deploy.ok) {
      const sched = await api(`/accounts/${account}/workers/scripts/hdl-slot-trigger/schedules`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify([{ cron: "*/15 * * * *" }]),
      });
      summarise("cron schedule", sched);
      say("");
      say("Worker URL: https://hdl-slot-trigger.carlifornia26.workers.dev/");
      say("Remaining manual step: set the GH_TOKEN Worker secret in the dashboard.");
    }
  } else {
    say("");
    say("Token cannot upload a Worker script. Workers Scripts:Edit is the permission it needs.");
  }

  // Read-only: dump hdl-daily-content's current source so it can be edited from a real copy rather
  // than a reconstruction. Nothing is written back by this step.
  const dcRes = await fetch(`${API}/accounts/${account}/workers/scripts/hdl-daily-content`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const dcText = await dcRes.text();
  const dc = { ok: dcRes.ok, status: dcRes.status, body: dcText };
  if (dc.ok) {
    const src = dcText;
    say("");
    say("### hdl-daily-content source (read-only dump)");
    say(`length: ${src.length} chars`);
    say("");
    say("<details><summary>source</summary>");
    say("");
    say("```js");
    say(src.slice(0, 12000));
    say("```");
    say("");
    say("</details>");
  } else {
    summarise("read hdl-daily-content source", dc);
  }

  // The free plan allows five cron triggers per account. Print who holds them, so freeing a slot is a
  // decision someone can make rather than a guess.
  const scripts = await api(`/accounts/${account}/workers/scripts`);
  if (scripts.ok && Array.isArray(scripts.body?.result)) {
    say("");
    say("### Cron triggers by Worker");
    say(`- ${scripts.body.result.length} Worker scripts on the account`);
    for (const s of scripts.body.result) {
      const sched = await api(`/accounts/${account}/workers/scripts/${s.id}/schedules`);
      const res = sched.body?.result;
      const crons = Array.isArray(res) ? res.map((c) => c && c.cron).filter(Boolean) : [];
      say(`- ${s.id}: schedules HTTP ${sched.status}, ${crons.length ? crons.join(", ") : (Array.isArray(res) ? "no cron" : JSON.stringify(res || sched.body).slice(0, 120))}`);
    }
  } else {
    summarise("list scripts", scripts);
  }

  appendFileSync(process.env.GITHUB_STEP_SUMMARY, out.join("\n") + "\n");
}

main().catch((e) => {
  say(`probe crashed: ${e.message}`);
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, out.join("\n") + "\n");
  process.exitCode = 1;
});
