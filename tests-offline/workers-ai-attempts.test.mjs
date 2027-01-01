// Run #533 (1 Jan, channel 2) spent 3,829 neurons - about a third of the account-wide daily
// allowance - on three llama-3.3-70b 408 timeouts before the run died. The third attempt bought
// nothing, so the retry ladder is now two attempts and then a loud failure.

import test from "node:test";
import assert from "node:assert/strict";

import { WORKERS_AI_ATTEMPTS, withRetry } from "../scripts/cf-ai.js";

test("Workers AI gets two attempts, not three", () => {
  assert.equal(WORKERS_AI_ATTEMPTS, 2);
});

test("a failing call is tried exactly twice", async () => {
  let calls = 0;
  await assert.rejects(
    withRetry("test", async () => { calls++; throw new Error("408 Request timeout"); }),
    /408/
  );
  assert.equal(calls, 2);
});

test("a call that must not be retried is tried once", async () => {
  let calls = 0;
  const err = new Error("bad request");
  err.retryable = false;
  await assert.rejects(withRetry("test", async () => { calls++; throw err; }), /bad request/);
  assert.equal(calls, 1);
});

test("a call that succeeds first time is not retried", async () => {
  let calls = 0;
  const out = await withRetry("test", async () => { calls++; return "ok"; });
  assert.equal(out, "ok");
  assert.equal(calls, 1);
});
