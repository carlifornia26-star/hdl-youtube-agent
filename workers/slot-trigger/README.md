# Slot trigger

Starts a workflow when GitHub's scheduler dropped its slot. The decision rules live in
`src/index.js`; the short version is in the comment at the top of that file.

## Why it exists

On 24 December 2026 the 22:20Z teaser slot produced no run at all while other schedules fired in the
same window. Seven of December's twenty-four missed slots had no run created. A workflow cannot fix a
run that never starts, so something outside GitHub has to notice and start it.

## What it needs

- A KV namespace bound as `SLOTS` (one key per served slot; written before a dispatch).
- `GH_TOKEN` as a Worker secret: the fine-grained token in the user's vault, scoped to this repo only,
  Actions read and write, 90 days. It is never written into this repo.
- `REPO` in `wrangler.toml`, already set.

## Deploying

1. Create the KV namespace and put its id in `wrangler.toml`.
2. `npx wrangler deploy`, or paste `src/index.js` into the dashboard's Worker editor.
3. Set `GH_TOKEN` as a secret (`npx wrangler secret put GH_TOKEN`, or Settings, Variables, Add secret).
4. Open the Worker URL once: it reports how many runs it can see and which slots it would fire. That
   read uses the token, so GitHub then shows the token as used - the deployment check.
5. Watch the first real dispatch: the log line is `{"fired":1,...}` with the slot key, and the run
   appears in Actions as `workflow_dispatch`.
