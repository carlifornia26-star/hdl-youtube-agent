// Words per scene is a checked input, not a diagnostic (main, 2026-12-24). Three countdown runs on
// the same prompt wrote 37, 45 and 65 words a scene: the 37 needed no correction at all, the 65
// forced a 44% clamp and five dropped scenes with a rank reveal among them. A call that overshoots
// its band is now a failed generation and is asked again, and a second overshoot fails the run.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { countdownCallBand, countdownBudgetModel, callOvershoot, callUndershoot, COUNTDOWN_CALL_OVERSHOOT_LIMIT, COUNTDOWN_CALL_UNDERSHOOT_LIMIT } from "../scripts/countdown-video.js";

const src = readFileSync(new URL("../scripts/countdown-video.js", import.meta.url), "utf8");

// The band's ceiling is the call's own ROLE MAXIMA scaled by the same factor as its minimum (main,
// 2026-12-26). It used to be a 5% window over the minimum, which at one scene per call produced a
// three-word window: run 51934668658 asked a one-scene intro for 51-54 words, the model wrote 21, and
// the run died on a band no writer could hit. The numbers below are derived from the role table:
// one show is reveal 25-45, why 55-75, detail 40-80, so 120-200 words, and the call asks for 152.
test("the call band is the same number the prompt states, and its ceiling is the role maxima", () => {
  const band = countdownCallBand({ chunkShows: 1, includeIntro: false, includeOutro: false, targetWords: 152 });
  // The floor is the role minimum (120) and the ceiling is the role maxima scaled by the budget
  // factor (200 x 152/120 = 253). Scaling the floor instead asked for words the role cannot hold.
  assert.equal(band.min, 120);
  assert.equal(band.max, 253);
  // The pipeline passes the call's share of the fitted budget as an override (main, 2026-12-26), so
  // the prompt and the check read the same band without either recomputing it from the role table.
  assert.match(src, /const band = bandOverride \|\| countdownCallBand\(/);
  assert.match(src, /const callBand = callShareBand;/);
});

test("a one-scene call at the writer's usual shape passes and a 65-words-a-scene call fails", () => {
  const band = countdownCallBand({ chunkShows: 1, includeIntro: false, includeOutro: false, targetWords: 152 });
  // A show written at the instructed length: 3 scenes at about 50 words = 150, inside the band.
  assert.equal(callOvershoot({ words: 150, band }).over, false);
  // The intro answer that failed twice (43 words) sits inside the role range 20-40's upper half.
  const intro = countdownCallBand({ chunkShows: 0, includeIntro: true, includeOutro: false, targetWords: 51 });
  assert.equal(intro.min, 20);
  assert.equal(callUndershoot({ words: 43, band: intro }).under, false);
  // The 23 Dec shape: 65 words a scene over 3 scenes = 195, still inside the role maxima.
  assert.equal(callOvershoot({ words: 195, band }).over, false);
  // Past the role maxima plus the half-again margin (253 * 1.5 = 380): 300 words over three scenes
  // is 100 a scene, which the trim can absorb, so it passes and is shortened later.
  assert.equal(callOvershoot({ words: 300, band }).over, false);
  // What still fails the ceiling is a runaway: 400 words over three scenes is nonsense, not a call
  // that wrote a bit more than its share.
  assert.equal(callOvershoot({ words: 400, band }).over, true);
});

// The two ends are not the same kind of fault, so they do not share a limit (main, 2026-12-26).
// Under its band is a show that cannot fill its scenes and must not reach the video; over its band
// is a call that wrote more than its share, which the total check and the trim already handle.
test("the ceiling is half again the band, and the floor is still tight", () => {
  const band = { min: 91, max: 111 };
  // Run 51953376711: 137 words against a 91-111 band. The old 10% ceiling (122) failed it and the
  // repair clamped nothing, so a whole run died over something the trim could absorb.
  assert.equal(callOvershoot({ words: 137, band }).over, false);
  assert.equal(callOvershoot({ words: 137, band }).ceiling, Math.round(111 * 1.5));
  // Run 51951545147: 48 words against the same band is the thin show, and it still fails.
  assert.equal(callUndershoot({ words: 48, band }).under, true);
  // A runaway still fails the ceiling.
  assert.equal(callOvershoot({ words: 300, band }).over, true);
  assert.equal(COUNTDOWN_CALL_OVERSHOOT_LIMIT, 0.5);
  // The floor sits at 60% of the band's lower value (main, 2026-12-26).
  assert.equal(COUNTDOWN_CALL_UNDERSHOOT_LIMIT, 0.4);
  assert.equal(Math.round(90 * (1 - COUNTDOWN_CALL_UNDERSHOOT_LIMIT)), 54, "show floor");
  assert.equal(Math.round(40 * (1 - COUNTDOWN_CALL_UNDERSHOOT_LIMIT)), 24, "intro floor");
  assert.equal(Math.round(30 * (1 - COUNTDOWN_CALL_UNDERSHOOT_LIMIT)), 18, "outro floor");
});

test("an overshoot is retried once with a stricter instruction, and a second overshoot fails the run", () => {
  assert.match(src, /HARD LIMIT: your previous answer came back at /);
  assert.match(src, /overshot its band: \$\{callWords\} words against a \$\{callBand\.min\}-\$\{callBand\.max\} band/);
  // The intro and the outro have their own single-scene prompts; the shows use the multi-show one.
  assert.match(src, /\? buildCountdownIntroPrompt\(/);
  assert.match(src, /\? buildCountdownOutroPrompt\(/);
  assert.match(src, /: buildCountdownScriptPrompt\(\{/);
});

test("every generation call logs its words per scene and its band", () => {
  assert.match(src, /words=\$\{callWords\} words_per_scene=\$\{perScene\}/);
  assert.match(src, /band=\$\{callBand\.min\}-\$\{callBand\.max\} max_tokens_used=\$\{callMaxTokens\} ` \+\s*`summary_chars=/);
  // A truncated answer must be readable (main, 2026-12-26): size and edges, never the body.
  assert.match(src, /UNPARSEABLE /);
  assert.match(src, /raw_chars=\$\{raw\.length\}/);
  assert.match(src, /head=\$\{JSON\.stringify\(head\)\} tail=/);
});

// Run 51955724289 died three minutes in with "Cannot access 'shows' before initialization": the gate
// bounds were computed from shows.length while the pool had not been drawn yet. The show count has to
// exist before the first bounds call, and be refreshed once the list is real.
test("the gate bounds read a show count that exists before the pool is drawn", () => {
  const decl = src.indexOf("let gateShowCount = fit.entries;");
  const firstCall = src.indexOf("let maxTotalWords = wordCeilingForGate();");
  assert.ok(decl > 0, "gateShowCount is declared");
  assert.ok(firstCall > decl, "the show count is declared before the first bounds call");
  assert.match(src, /const \{ shows, genre \} = selectShows\([\s\S]{0,400}?gateShowCount = shows\.length;/);
  assert.equal(src.includes("const gateScenes = () => countdownScenesForShows(shows.length);"), false);
});

// ONE MODEL, AND EVERY BAND READS OFF IT (main, 2026-12-27). The budget comes from the seconds and
// the fitted voice, a declared distribution normalises onto it, and each call's band and floor are
// read from that distribution - so the intro and the outro are shares like everything else, and no
// call is told a number from a second table.
test("every call's band and floor come from the one budget model", () => {
  const model = countdownBudgetModel();
  assert.equal(model.words, 1068);
  assert.equal(model.projectedSeconds.toFixed(1), "499.7");
  assert.deepEqual(model.gate, { minWords: 1016, maxWords: 1379 });
  const byKey = Object.fromEntries(model.calls.map((c) => [c.key, c]));
  assert.deepEqual(byKey.intro.band, { min: 27, max: 34 });
  assert.equal(byKey.intro.floor, 16);
  assert.deepEqual(byKey.outro.band, { min: 18, max: 22 });
  assert.equal(byKey.outro.floor, 11);
  assert.deepEqual(byKey["show10"].band, { min: 92, max: 112 });
  assert.equal(byKey["show10"].floor, 55);
  // The shares add up to the budget they were normalised onto.
  const sum = model.calls.reduce((a, c) => a + c.share, 0);
  assert.ok(Math.abs(sum - model.words) < 2, `shares sum to ${sum.toFixed(1)} against ${model.words}`);
  // And the call loop reads them rather than recomputing a band.
  assert.match(src, /const budgetModel = countdownBudgetModel\(/);
  assert.match(src, /const callPlan = new Map\(budgetModel\.calls\.map/);
  assert.equal(src.includes("const totalMinimums = perCallTarget("), false);
});
