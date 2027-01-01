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

test("a transport failure gets one extra try without spending a content attempt", async () => {
  // main, 2027-01-01: a 408 where the model never answered is not a wrong answer. It gets one
  // retry of its own, so the call still gets its two content attempts afterwards.
  let calls = 0;
  const err = new Error("408 Request timeout");
  err.transport = true;
  err.retryable = true;
  const out = await withRetry("test", async () => {
    calls++;
    if (calls <= 2) throw err;   // two timeouts: one transport retry, then the first content attempt
    return "answered";
  });
  assert.equal(out, "answered");
  assert.equal(calls, 3);
});

test("transport retries are bounded: only one, then the content budget decides", async () => {
  let calls = 0;
  const err = new Error("408 Request timeout");
  err.transport = true;
  err.retryable = true;
  await assert.rejects(withRetry("test", async () => { calls++; throw err; }), /408/);
  // one transport retry plus two content attempts
  assert.equal(calls, 3);
});
