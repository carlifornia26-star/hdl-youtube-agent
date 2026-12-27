// KEPT AS DOCUMENTATION, NOT WIRED TO ANYTHING (main, 2026-12-27). The dataset query needs
// Account Analytics:Read, which this account's token does not have: the schema query and the account
// object both succeed with it, and aiInferenceAdaptiveGroups answers 400/9106 "Authentication failed".
// The guard reads our own per-call accounting instead. This file stays so the next person does not
// spend a morning rediscovering the scope gap, and it says which field names are real
// (sum.totalNeurons, dimensions.errorCode) because the first attempt guessed sum.neurons and was
// wrong.
//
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
  const vars = { account, start: start.toISOString(), end: end.toISOString() };
  const group = (dims) => `query($account: String!, $start: Time!, $end: Time!) {
    viewer { accounts(filter: { accountTag: $account }) {
      aiInferenceAdaptiveGroups(limit: 200, filter: { datetime_geq: $start, datetime_leq: $end }, orderBy: [datetimeHour_ASC]) {
        dimensions { ${dims} }
        sum { totalNeurons }
        count
      }
    } }
  }`;

  // The field is sum.totalNeurons, not sum.neurons: the first attempt asked for `neurons` and the API
  // answered "unknown field", which is why this file carries an introspect mode at all.
  // WHY THIS FIRST CALL EXISTS (main, 2026-12-27): the dataset query answered "Authentication failed
  // (status: 400)" with code 9106 while the schema query with the same token succeeded. Those are two
  // different questions - schema introspection is open to any token, an analytics dataset needs
  // Account Analytics:Read - so the run says which one it is instead of guessing at the query shape.
  try {
    const who = await gql(`query($account: String!) { viewer { accounts(filter: { accountTag: $account }) { accountTag } } }`, { account }, token);
    console.log(`ACCOUNT_READ ok: ${JSON.stringify(who?.viewer?.accounts?.[0] ?? null)}`);
  } catch (e) {
    console.log(`ACCOUNT_READ failed: ${e.message}`);
    console.log("::error title=The token cannot read account analytics::CF_API_TOKEN can introspect the schema but not read the AI inference dataset. Reading the account's own spend needs Account Analytics:Read on this token; the ledger cannot substitute for it.");
    return 0;
  }

  const hourly = (await gql(group("datetimeHour"), vars))?.viewer?.accounts?.[0]?.aiInferenceAdaptiveGroups || [];
  let total = 0;
  for (const g of hourly) {
    const n = Number(g.sum?.totalNeurons ?? 0);
    total += n;
    console.log(`SPEND ${g.dimensions?.datetimeHour} ${n.toFixed(1)} neurons (${g.count} request(s))`);
  }

  // FAILURES ARE THE EXPENSIVE CASE (main, 2026-12-27): six vendor-daily-content runs and two
  // countdown runs died between 05:31 and 06:53Z and spent about 800 neurons between them, none of
  // which the old ledger recorded because it only counted the run that succeeded.
  const byModel = (await gql(group("modelId"), vars))?.viewer?.accounts?.[0]?.aiInferenceAdaptiveGroups || [];
  for (const g of byModel.sort((a, b) => Number(b.sum?.totalNeurons ?? 0) - Number(a.sum?.totalNeurons ?? 0))) {
    console.log(`MODEL ${g.dimensions?.modelId} ${Number(g.sum?.totalNeurons ?? 0).toFixed(1)} neurons (${g.count} request(s))`);
  }
  const byError = (await gql(group("errorCode"), vars))?.viewer?.accounts?.[0]?.aiInferenceAdaptiveGroups || [];
  for (const g of byError) {
    console.log(`ERROR_CODE ${JSON.stringify(g.dimensions?.errorCode ?? null)} ${Number(g.sum?.totalNeurons ?? 0).toFixed(1)} neurons (${g.count} request(s))`);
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
