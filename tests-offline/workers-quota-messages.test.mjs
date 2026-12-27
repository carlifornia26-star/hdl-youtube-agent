// 4006 IS NOT THE DAILY LIMIT (main, 2026-12-27). One message used to cover both quota failures and it
// told the reader "daily allowance ... resets 00:00 UTC". That is true of 3036 and false of 4006, the
// Cloudflare carry-over defect that outlives midnight by about a day - and the other lane read that
// line this morning and planned around a reset that was not coming. The split is asserted here so the
// next person to read a failed run at 03:00 is told which failure they are looking at.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { classifyQuota } from "../scripts/cf-ai.js";

const src = readFileSync(new URL("../scripts/countdown-video.js", import.meta.url), "utf8");

const CARRY_OVER = JSON.stringify({ errors: [{ code: 4006, message: "AiError: you have used up your daily free allocation of 10,000 neurons, please upgrade to Cloudflare's Workers Paid plan" }] });
const DAILY = JSON.stringify({ errors: [{ code: 3036, message: "daily neuron allocation exhausted for today" }] });

test("4006 is the carry-over block and 3036 is the daily allocation", () => {
  assert.equal(classifyQuota(429, CARRY_OVER), "carry_over");
  assert.equal(classifyQuota(429, DAILY), "daily");
  // The 4006 message mentions the daily free allocation, so the code has to win over the words.
  assert.notEqual(classifyQuota(429, CARRY_OVER), "daily");
});

test("any other 429 is a plain error and stays red", () => {
  assert.equal(classifyQuota(429, JSON.stringify({ errors: [{ code: 10000, message: "rate limited" }] })), null);
  assert.equal(classifyQuota(500, "internal error"), null);
  assert.equal(classifyQuota(429, "too many requests"), null);
});

test("the failure messages say the true thing about each kind", () => {
  // 4006 must not promise a midnight reset, and must point at the probe that dispatches when it lifts.
  assert.match(src, /carry-over block \(429\/4006\)/);
  assert.match(src, /does NOT reset at 00:00Z/);
  assert.match(src, /the hourly Workers AI probe dispatches the entry when it lifts/);
  // 3036 keeps the reset it really has.
  assert.match(src, /daily allocation \(3036\) is spent; it resets at 00:00Z/);
  // The old single message that named the wrong reset for 4006 is gone.
  assert.equal(src.includes("free daily allowance (10,000 neurons) is used up; resets 00:00 UTC"), false);
});
