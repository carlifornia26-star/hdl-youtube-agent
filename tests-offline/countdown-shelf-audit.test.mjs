// The shelf audit is the answer to "what does this gate say about work already published" (main,
// 2026-12-24). These tests pin the judgement against the two real videos it found: a live "10 New
// Series" with eight entries, and a "Top 10" with four ranks unstated.
import { test } from "node:test";
import assert from "node:assert/strict";
import { claimedCount, statedRanks, auditReport } from "../scripts/countdown-shelf-audit.js";

test("the claimed count is read from the title shapes the channel uses", () => {
  assert.equal(claimedCount("Top 10 Best Series of 2026 So Far (December Update)"), 10);
  assert.equal(claimedCount("10 New Series Everyone Will Be Talking About in December"), 10);
  assert.equal(claimedCount("7 New Series Everyone Will Be Talking About in January"), 7);
  assert.equal(claimedCount("Happiness Science"), null);
});

test("ranks are read both as a leading number and as spoken words", () => {
  const cues = ["10 cupertino", "the witness is a gripping drama that is number six on our list", "fightland is the number one series so far", "it is worth watching for its drama"];
  assert.deepEqual(statedRanks(cues), [10, 6, 1]);
});

test("a countdown that skips two entries is reported as missing ranks", () => {
  const cues = ["10 cupertino", "9 forever home", "8 treasure island", "7 youth", "4 a tale of two cities", "3 cape fear", "2 imperfect women", "1 it s not like that"];
  const r = auditReport({ id: "0rKpCioBk1Q", title: "10 New Series Everyone Will Be Talking About in December", privacy: "public", cues });
  assert.equal(r.claimed, 10);
  assert.equal(r.ranksStatedCount, 8);
  assert.deepEqual(r.ranksMissing, [5, 6]);
  assert.equal(r.verdict, "RANKS MISSING");
});

test("ten entries with four ranks unstated look the same as missing ranks, and the report says so", () => {
  const cues = ["10 crystal lake", "9 cupertino", "8 treasure island", "war follows a high stakes divorce case", "the witness is number six on our list", "a tale of two cities is number five on our list", "cape fear is a thrilling series", "it s not like that is a heartwarming drama", "crookhaven is an exciting adventure series", "fightland is the number one series so far"];
  const r = auditReport({ id: "5fdOkFm3hf8", title: "Top 10 Best Series of 2026 So Far (December Update)", privacy: "public", cues });
  assert.equal(r.ranksStatedCount, 6);
  assert.equal(r.ranksMissing.length, 4);
  assert.equal(r.verdict, "RANKS MISSING");
});

test("a clean countdown passes", () => {
  const cues = ["10 a", "9 b", "8 c", "7 d", "6 e", "5 f", "4 g", "3 h", "2 i", "1 j"];
  const r = auditReport({ id: "x", title: "Top 10 Best Series", privacy: "public", cues });
  assert.equal(r.verdict, "OK");
  assert.deepEqual(r.ranksMissing, []);
  assert.equal(r.descending, true);
});
