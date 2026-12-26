// A thin show is not a show call (main, 2026-12-26). #3 On Your Ground failed twice in opposite
// directions - 48 words in run 51951545147, 137 in run 51953376711 - because its verified summary
// gives the writer almost nothing beyond the field facts. The fix belongs at selection, where there
// is still a pool to choose from, not in a band that would then tolerate an empty entry.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isThinShow, selectShows, COUNTDOWN_MIN_SUMMARY_CHARS } from "../scripts/countdown-video.js";

const show = (name, summary) => ({
  name,
  summary,
  genres: ["Drama"],
  premiered: "2025-01-01",
  rating: 8,
  network: "Test",
  status: "Running",
});

const long = (n) => "A show about people who keep talking. ".repeat(20).slice(0, n);

test("a show whose verified summary is too short to write from is thin", () => {
  assert.equal(isThinShow(show("Thin", long(COUNTDOWN_MIN_SUMMARY_CHARS - 1))), true);
  assert.equal(isThinShow(show("Solid", long(COUNTDOWN_MIN_SUMMARY_CHARS))), false);
  // TVMaze summaries carry markup; the length that matters is the text the prompt would print.
  assert.equal(isThinShow(show("Marked", `<p>${long(COUNTDOWN_MIN_SUMMARY_CHARS + 40)}</p>`)), false);
  assert.equal(isThinShow({ name: "No summary" }), true);
});

test("selection drops thin shows while enough substantial ones remain", () => {
  const pool = [
    ...Array.from({ length: 10 }, (_, i) => show(`Solid ${i}`, long(300))),
    ...Array.from({ length: 3 }, (_, i) => show(`Thin ${i}`, long(60))),
  ];
  const { shows } = selectShows({ id: "top10-year" }, pool, { usedSeries: [] }, 10);
  assert.equal(shows.length, 10);
  assert.equal(shows.some((s) => s.name.startsWith("Thin")), false);
});

test("selection keeps thin shows rather than publishing a short list", () => {
  const pool = [
    ...Array.from({ length: 7 }, (_, i) => show(`Solid ${i}`, long(300))),
    ...Array.from({ length: 5 }, (_, i) => show(`Thin ${i}`, long(60))),
  ];
  const { shows } = selectShows({ id: "top10-year" }, pool, { usedSeries: [] }, 10);
  assert.equal(shows.length, 10);
  assert.equal(shows.filter((s) => s.name.startsWith("Thin")).length, 3);
});
