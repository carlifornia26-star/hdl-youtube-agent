import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// z31dUPuhiCk published on 20 Dec as "Top 10 null Series You Need to Watch in 2026" because
// selectShows() returns genre: null when the genre pool is thin and the title interpolated it.
const src = readFileSync(new URL("../scripts/countdown-video.js", import.meta.url), "utf8");
const code = src.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");

test("the genre-spotlight title drops the genre instead of printing null", () => {
  assert.match(code, /genre \? `Top \$\{count\} \$\{genre\} Series You Need to Watch in \$\{year\}` : `Top \$\{count\} Series You Need to Watch in \$\{year\}`/);
  assert.doesNotMatch(code, /title: \(month, year, genre\) => `Top 10 \$\{genre\} Series/);
});

test("selectShows still reports a null genre, so the title is what has to cope", () => {
  assert.match(code, /genre: null/);
});
