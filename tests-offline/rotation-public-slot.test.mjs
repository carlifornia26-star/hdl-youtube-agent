// Offline guard for the 2026-12-20 decision (main): English narration, public, every day on the
// teaser slot; the weekly language rotation continues only as a PRIVATE test run.
// Two things are checked, both source-level and both deliberate:
//   1. the workflow pins English for scheduled runs, and only a manual dispatch can ask for the
//      day's rotation ("auto") or an explicit language;
//   2. the rotation hold in scripts/languages.js is untouched - main's instruction was to change
//      what the schedule asks for, never to lift the piper or non-English clauses.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const wf = readFileSync(new URL("../.github/workflows/daily-video.yml", import.meta.url), "utf8");
const lang = readFileSync(new URL("../scripts/languages.js", import.meta.url), "utf8");

test("the dispatch input offers en (default) plus auto and the rotation languages", () => {
  assert.match(wf, /language:\s*\n\s*description: "Narration language: en = public English slot; auto = the day's rotation \(PRIVATE test run\)"/);
  assert.match(wf, /default: "en"/);
  assert.match(wf, /options: \["en", "auto", "zh", "hi", "es", "ar", "pt", "fr"\]/);
});

test("a scheduled run always resolves to English, whatever the inputs say", () => {
  // The empty-input branch is what a scheduled run hits: no workflow_dispatch inputs exist.
  assert.match(wf, /REQ="\$\{\{ github\.event\.inputs\.language \}\}"[\s\S]*?if \[ -z "\$REQ" \]; then REQ="en"; fi/);
  assert.match(wf, /echo "ROTATION_LANGUAGE=\$REQ" >> "\$GITHUB_ENV"/);
});

test("'auto' hands the day back to the rotation, which is the private test path", () => {
  assert.match(wf, /if \[ "\$REQ" = "auto" \]; then REQ=""; fi/);
});

test("the rotation hold still holds non-English and piper voices private", () => {
  assert.match(
    lang,
    /export function rotationRequiresPrivate\(rotationRun\) \{\s*\n\s*return rotationRun\?\.language !== "en" \|\| rotationRun\?\.narrationLanguage !== "en" \|\|\s*\n\s*!rotationRun\?\.voice \|\| rotationRun\.voice\.startsWith\("piper:"\);\s*\n\}/
  );
});

test("the weekly rotation map itself is unchanged", () => {
  assert.match(lang, /1: "zh",\s*\n\s*2: "hi",\s*\n\s*3: "es",\s*\n\s*4: "ar",\s*\n\s*5: "en",\s*\n\s*6: "pt",\s*\n\s*0: "fr",/);
});

test("the weekly localized private test is scheduled on Sundays, channel 1, day rotation", () => {
  assert.match(wf, /- cron: "0 4 \* \* 0"/);
  assert.match(wf, /"0 4 \* \* 0"\)\s+CHANNEL="1"/);
  // and that run must NOT get the English pin - it is the localized test, held private by the hold
  assert.match(wf, /if \[ "\$SCHED" = "0 4 \* \* 0" \]; then REQ=""; fi/);
});

test("the localized video test is monthly: only the first Sunday gets past the resolve step", () => {
  assert.match(wf, /if \[ "\$SCHEDULE" = "0 4 \* \* 0" \] && \[ "\$\(date -u \+%-d\)" -gt 7 \]; then/);
  assert.match(wf, /echo "proceed=false" >> "\$GITHUB_OUTPUT"/);
});
