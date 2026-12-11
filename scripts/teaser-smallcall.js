// Teaser script through the small-call path (2026-12-11, main): one scene per call, plain text,
// no JSON. Used first as a SIDE-BY-SIDE comparison against the existing 70B one-shot, in the same
// run on the same day's facts - not as a replacement.
//
// Why the shape: the 8B failed every long structured call in production (four JSON fallbacks and
// two truncations at ~18k characters in yesterday's ch1 run), so nothing here asks for JSON and
// nothing asks for more than one scene. Each call carries the book's angle, one scene's job, the
// word floor and the openings already used.
import { parseSmallCallText, smallCallWords } from "./countdown-smallcall.js";

export const TEASER_MIN_SCENES = 36;
export const TEASER_MAX_SCENES = 46;
export const TEASER_MIN_WORDS_PER_SCENE = 45;
export const TEASER_TOTAL_TARGET = 1800;

export function buildTeaserSmallCallPrompt({ book, format, sceneIndex, sceneCount, min = TEASER_MIN_WORDS_PER_SCENE, max = 70, priorOpenings = [] }) {
  const angle = book?.angle || book?.title || "the book's topic";
  const formatName = typeof format === "string" ? format : format?.id || format?.title || "teaser";
  const avoid = priorOpenings.length
    ? `\nDo NOT start with, or reuse, any of these openings already used in this video: ${priorOpenings.slice(-10).map((o) => `"${o}"`).join(", ")}.`
    : "";
  const isFinal = sceneIndex === sceneCount - 1;
  return (
    `You are writing ONE scene of a YouTube teaser script for the ebook "${book?.title || "the book"}" (topic: ${angle}), sold on Google Play Books.\n` +
    `Scene ${sceneIndex + 1} of ${sceneCount}. Video format: ${formatName}.\n\n` +
    `WHAT THIS SCENE DOES: build curiosity about who this book helps, what problem it solves, and why it matters now. Take one angle only; do not summarise the whole book.\n` +
    `LENGTH: 4-6 full spoken sentences, ${min}-${max} words, never under ${min}. Count your words before answering - a 2-3 sentence scene under ${min} words is rejected and has to be rewritten.\n` +
    `STYLE: spoken-word English, present tense, natural when read aloud. A dense idea paired with a vivid everyday comparison where it fits. Ground claims in well-established general terms; never invent studies, statistics or named sources.\n` +
    `RULES: do not use the book's title - say "the book" or "this guide". ` +
    (isFinal ? `This is the FINAL scene, so it ends with a natural invitation to read the book. ` : `No call to action, no buy/read-now/website language, no mention of where to get it. `) +
    `No markdown, no quotes around the answer, no scene number, no labels, no stage directions.${avoid}`
  );
}

// Assemble a teaser script scene by scene. callModel(prompt) returns the model's raw text.
export async function generateTeaserScriptSmallCall({ book, format, sceneCount = TEASER_MIN_SCENES, callModel, min = TEASER_MIN_WORDS_PER_SCENE, max = 70 }) {
  if (typeof callModel !== "function") throw new Error("generateTeaserScriptSmallCall needs a callModel function");
  if (sceneCount < TEASER_MIN_SCENES || sceneCount > TEASER_MAX_SCENES) throw new Error(`sceneCount ${sceneCount} outside ${TEASER_MIN_SCENES}-${TEASER_MAX_SCENES}`);
  const scenes = [];
  const calls = [];
  const openings = [];
  for (let i = 0; i < sceneCount; i++) {
    const prompt = buildTeaserSmallCallPrompt({ book, format, sceneIndex: i, sceneCount, min, max, priorOpenings: openings });
    let text = parseSmallCallText(await callModel(prompt));
    calls.push({ scene: i, attempt: 1, words: smallCallWords(text) });
    if (smallCallWords(text) < min) {
      text = parseSmallCallText(await callModel(`${prompt}\n\nYour previous answer was ${smallCallWords(text)} words, under the ${min}-word minimum. Rewrite it at ${min}-${max} words with more concrete detail. Output the narration text only.`));
      calls.push({ scene: i, attempt: 2, words: smallCallWords(text) });
    }
    openings.push(text.split(/\s+/).slice(0, 5).join(" "));
    scenes.push({ line: text, visual: "" });
  }
  const totalWords = scenes.reduce((a, s) => a + smallCallWords(s.line), 0);
  return { scenes, calls, totalWords };
}

// Side-by-side comparison for one run: the production script (already generated) against the
// small-call candidate, on the same book and format. Pure apart from callModel, so the whole
// comparison can be tested offline.
export async function compareScriptsForRun({ book, format, productionScenes, callModel, sceneCount = TEASER_MIN_SCENES, stats }) {
  const candidate = await generateTeaserScriptSmallCall({ book, format, sceneCount, callModel });
  const production = stats(productionScenes);
  const candidateStats = stats(candidate.scenes);
  return {
    production: { stats: production, scenes: productionScenes },
    candidate: { stats: candidateStats, scenes: candidate.scenes, calls: candidate.calls },
    deltas: {
      words: candidateStats.totalWords - production.totalWords,
      meanWordsPerScene: Number((candidateStats.mean - production.mean).toFixed(1)),
      calls: candidate.calls.length,
    },
  };
}
