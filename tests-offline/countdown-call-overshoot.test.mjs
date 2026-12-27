// Words per scene is a checked input, not a diagnostic (main, 2026-12-24). Three countdown runs on
// the same prompt wrote 37, 45 and 65 words a scene: the 37 needed no correction at all, the 65
// forced a 44% clamp and five dropped scenes with a rank reveal among them. A call that overshoots
// its band is now a failed generation and is asked again, and a second overshoot fails the run.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { countdownBudgetModel, callOvershoot, callUndershoot, clampScenesToRoleMax, COUNTDOWN_CALL_UNDERSHOOT_LIMIT } from "../scripts/countdown-video.js";

const src = readFileSync(new URL("../scripts/countdown-video.js", import.meta.url), "utf8");

// THE BAND IS THE CALL'S SHARE OF THE BUDGET (main, 2026-12-27). There is no role table to scale any
// more: the model normalises a declared distribution onto the budget, and a show's band is its share
// +/-10%. The prompt and the check read the same object, so they cannot disagree.
test("the call band is the model's share for that call, and the prompt states it", () => {
  const model = countdownBudgetModel();
  const band = model.calls[1].band;
  assert.deepEqual(band, { min: 92, max: 112 });
  assert.match(src, /const band = bandOverride \|\| countdownBudgetModel\(/);
  assert.match(src, /const callBand = callShareBand;/);
  // The prompt states the band it was given, not a number it recomputed.
  assert.match(src, /between \$\{band\.min\} and \$\{band\.max\} words/);
});

test("a show written at the band passes, and anything over it is trimmed back to the band", () => {
  const model = countdownBudgetModel();
  const band = model.calls[1].band;
  assert.equal(callOvershoot({ words: 100, band }).over, false);
  const intro = model.calls[0].band;
  assert.deepEqual(intro, { min: 27, max: 34 });
  assert.equal(callUndershoot({ words: 43, band: intro }).under, false);
  // THE BAND IS THE CEILING (main, 2026-12-27). 150 words over three scenes sat inside the old
  // half-again ceiling (168) and shipped; it is over the band now, and the trim is what answers it.
  assert.equal(callOvershoot({ words: 150, band }).over, true);
  assert.equal(callOvershoot({ words: 150, band }).ceiling, 112);
  assert.equal(callOvershoot({ words: 400, band }).over, true);
});

// The repair is what makes the band binding, so the check and the clamp are asserted together: run
// 52069353030 call 1 came back at 220 words and shipped at 168. It must land inside 92-112 now, with
// all three scenes kept and nothing dropped.
test("a 220-word call is clamped into the show band with every scene kept", () => {
  const band = countdownBudgetModel().calls[1].band;
  const overshoot = callOvershoot({ words: 220, band });
  // Sentence-structured filler: the clamp stops at sentence boundaries now, so a single 80-word
  // sentence could not be trimmed at all and the repair would be refused (main, 2026-12-27).
  const sentence = (n) => Array(n).fill("word").join(" ") + ".";
  const filler = (sentences) => Array(sentences).fill(sentence(10)).join(" ");
  const scenes = [{ line: filler(8) }, { line: filler(8) }, { line: filler(7) }];
  const out = clampScenesToRoleMax(scenes, overshoot.ceiling);
  const words = out.scenes.reduce((a, sc) => a + sc.line.trim().split(/\s+/).length, 0);
  assert.equal(out.scenes.length, 3, "no scene is dropped");
  assert.ok(words <= band.max, `clamped to ${words}, ceiling ${band.max}`);
  assert.ok(words >= band.min, `clamped to ${words}, floor ${band.min}`);
});

test("the ceiling is the band's own upper value, and the floor is still tight", () => {
  const band = { min: 91, max: 111 };
  // Run 51953376711: 137 words against a 91-111 band. Under the half-again ceiling it passed and
  // shipped at 137; the band is the ceiling now, so the trim has to reach 111.
  assert.equal(callOvershoot({ words: 137, band }).over, true);
  assert.equal(callOvershoot({ words: 137, band }).ceiling, 111);
  assert.equal(callOvershoot({ words: 111, band }).over, false, "the band's top is inside the band");
  // Run 51951545147: 48 words against the same band is the thin show, and it still fails.
  assert.equal(callUndershoot({ words: 48, band }).under, true);
  // A runaway still fails the ceiling.
  assert.equal(callOvershoot({ words: 300, band }).over, true);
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

// THE WRITER IS TOLD ITS LENGTH, DERIVED FROM THE BAND IT MUST LAND IN (main, 2026-12-27). Removing
// the per-scene counts removed a second stored copy of the budget, which was right, and left the
// writer with a total and no sense of how long a scene is, which was not: run 52069353030 drew 24 to
// 63 words against a 92-112 band on nine of ten shows. The number is computed at prompt-build time
// from that call's own band and scene count, so there is still exactly one budget in the pipeline.
test("the prompt states a per-scene length derived from the call's own band", async () => {
  const { buildCountdownScriptPrompt } = await import("../scripts/countdown-video.js");
  const shows = [1, 2, 3].map((i) => ({ name: `Show${i}`, network: "N", premiered: "2026-01-01", rating: 7, genres: ["drama"], status: "Running", summary: "s" }));
  const prompt = buildCountdownScriptPrompt({
    format: { title: () => "T", brief: "b" },
    shows,
    genre: null,
    monthName: "December",
    year: 2026,
    rankStart: 10,
    includeIntro: false,
    includeOutro: false,
    bandOverride: { min: 92, max: 112 },
  });
  // 92-112 over nine scenes is 10 to 12 a scene, and both come from the band rather than a table.
  assert.match(prompt, /92 and 112 words in total, which is 10 to 12 words a scene/);
  const narrow = buildCountdownScriptPrompt({
    format: { title: () => "T", brief: "b" },
    shows,
    genre: null,
    monthName: "December",
    year: 2026,
    rankStart: 10,
    includeIntro: false,
    includeOutro: false,
    bandOverride: { min: 60, max: 90 },
  });
  assert.match(narrow, /which is 7 to 10 words a scene/, "a different band gives a different per-scene length");
  assert.equal(src.includes("COUNTDOWN_SCENE_WORDS"), false, "no stored per-scene table came back with it");
});
