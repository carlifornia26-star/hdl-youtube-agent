// The account's own Workers AI spend, not our arithmetic (main, 2026-12-27).
//
// Two faults made the old preflight wrong in the same direction. It read a self-report (our ledger)
// instead of the account, and the ledger only ever recorded the run that SUCCEEDED: six
// vendor-daily-content failures and two countdown failures between 05:31 and 06:53Z on 27 December
// spent roughly 800 neurons and the ledger knew about none of them. On a budget where failure is the
// expensive case, a record that omits failures is worse than no record.
//
// So the number comes from Cloudflare's own AI inference dataset. This file has two modes: introspect
// prints the schema types so the query below is written against what the API actually has rather than
// what it was assumed to have, and spend prints the day's total and the hourly buckets.
const ENDPOINT = "https://api.cloudflare.com/client/v4/graphql";

async function gql(query, variables, token) {
  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.errors) {
    throw new Error(`graphql ${res.status}: ${JSON.stringify(body.errors || body).slice(0, 600)}`);
  }
  return body.data;
}

async function introspect(token) {
  const data = await gql("{ __schema { types { name kind } } }", {}, token);
  // AiInference only: the account schema carries 252 AI-ish types, nearly all AiGateway, and a list
  // that wide buries the one dataset this needs. The first attempt printed exactly that and told us
  // nothing about `sum { neurons }`, which the API rejected as an unknown field.
  const names = data.__schema.types
    .map((t) => t.name)
    .filter((n) => /AiInference/i.test(n))
    .sort();
  console.log(`SCHEMA: ${names.length} AiInference type(s)`);
  for (const n of names) console.log(`  ${n}`);
  for (const candidate of names.filter((n) => /(GroupsSum|GroupsDimensions|Groups)$/i.test(n))) {
    try {
      const t = await gql(`{ __type(name: "${candidate}") { fields { name } } }`, {}, token);
      console.log(`FIELDS ${candidate}: ${t.__type.fields.map((f) => f.name).join(", ")}`);
    } catch (e) {
      console.log(`FIELDS ${candidate}: ${e.message}`);
    }
  }
}

async function spend(token, account) {
  const end = new Date();
  const start = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate()));
  const query = `query($account: String!, $start: Time!, $end: Time!) {
    viewer { accounts(filter: { accountTag: $account }) {
      aiInferenceAdaptiveGroups(limit: 100, filter: { datetime_geq: $start, datetime_leq: $end }, orderBy: [datetimeHour_ASC]) {
        dimensions { datetimeHour }
        sum { neurons }
        count
      }
    } }
  }`;
  const data = await gql(query, { account, start: start.toISOString(), end: end.toISOString() }, token);
  const groups = data?.viewer?.accounts?.[0]?.aiInferenceAdaptiveGroups || [];
  let total = 0;
  for (const g of groups) {
    const n = Number(g.sum?.neurons ?? 0);
    total += n;
    console.log(`SPEND ${g.dimensions?.datetimeHour} ${n.toFixed(1)} neurons (${g.count} request(s))`);
  }
  console.log(`SPEND_TOTAL_UTC_DAY ${total.toFixed(1)} neurons since ${start.toISOString()}`);
  return total;
}

const mode = process.argv[2] || "spend";
const token = process.env.CF_API_TOKEN;
const account = process.env.CF_ACCOUNT_ID;
if (!token || !account) {
  console.log("SKIP: CF_API_TOKEN or CF_ACCOUNT_ID is not set");
  process.exitCode = 0;
} else {
  const run = mode === "introspect" ? introspect(token) : spend(token, account);
  run.catch((e) => {
    console.error(`ai-account-spend failed: ${e.message}`);
    process.exitCode = 1;
  });
}
