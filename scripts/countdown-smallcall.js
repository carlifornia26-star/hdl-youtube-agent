// PROTOTYPE (2026-12-11, main): a small-call path for the countdown script, aimed at the 8B.
//
// Why: the 8B is roughly 6x cheaper per output token than the 70B, and the 70B is what actually
// runs the bill (9.44k of the 10,083 neurons in a trailing 24h window). But in production the 8B
// failed every attempt at a long structured call - yesterday's ch1 run logged four
// "bonusSceneModelFallback ... reason: Expected property name or '}' in JSON at position 1" and
// two "Unterminated string in JSON at position 18740/18735" before falling back to the 70B. So the
// problem is the SHAPE of the call, not the model's ability to write a sentence.
//
// This path never asks for JSON and never asks for more than a couple of scenes at a time: one
// plain-text scene per call, assembled locally. Each scene carries its own role, word floor and
// the show's verified summary, so nothing has to be held in one huge structured response.
//
// It is NOT wired into the pipeline. Nothing calls it yet; the model's real behaviour against it
// is untested (no Workers AI credential is reachable from the sandbox), so the offline tests here
// cover the assembly, parsing, retry and gate behaviour with a stub model.

export const SMALL_CALL_SCENES_PER_CALL = 1;
// Same total the production prompt asks for (COUNTDOWN_SCRIPT_TARGET_WORDS in countdown-video.js).
export const COUNTDOWN_TOTAL_TARGET = 950;

// Plain-text parsing: models wrap answers in fences, label them, or quote them even when told not
// to. Strip that rather than fail the call.
export function parseSmallCallText(raw) {
  let text = String(raw ?? "");
  text = text.replace(/^```[a-z]*\s*/i, "").replace(/```\s*$/i, "");
  text = text.replace(/^\s*(scene\s*\d+[^:]*:|narration:|line:)\s*/i, "");
  // Collapse whitespace BEFORE trimming quotes: a trailing newline after the closing quote stops
  // the end-anchored quote match, which is how a stray quote survived the first version.
  text = text.replace(/\s+/g, " ").trim();
  // Repeatedly trim wrapping quote characters: one pass leaves a stray quote when the label and
  // the quotes end up on the same line.
  while (/^["'\u201c\u201d\u2018\u2019]/.test(text) || /["'\u201c\u201d\u2018\u2019]$/.test(text)) {
    text = text.replace(/^["'\u201c\u201d\u2018\u2019]+/, "").replace(/["'\u201c\u201d\u2018\u2019]+$/, "");
  }
  return text.trim();
}

export function smallCallWords(text) {
  return String(text || "").split(/\s+/).filter(Boolean).length;
}

// One scene's prompt. Deliberately narrow: one role, one show, one floor, no JSON, and an explicit
// instruction to count words - the same "count your words" lever that fixed the 70B's undershoot.
export function buildSmallCallPrompt({ format, monthName, year, genre, sceneIndex, sceneCount, role, min, max, show, rank, usedPhrases = [], budget = null }) {
  const label = format && typeof format.title === "function" ? format.title(monthName, year, genre) : String(format?.title || "a countdown video");
  const avoid = usedPhrases.length
    ? `\nDo NOT reuse any of these phrases, they are already in the video: ${usedPhrases.slice(-12).map((p) => `"${p}"`).join(", ")}.`
    : "";
  const showBlock = show
    ? `\nThe show for this scene: #${rank} "${show.name}" (${show.network || "network unknown"}, premiered ${show.premiered || "unknown"}, rating ${show.rating ?? "unrated"}, genres: ${(show.genres || []).join("/") || "n/a"}).\nVerified summary (the ONLY facts you may use): ${show.summary || "none"}\n`
    : "";
  const roleBrief = role === "intro"
    ? "This is the INTRO: a sharp hook about this countdown and exactly what the viewer gets. No greeting, no channel name."
    : role === "outro"
    ? "This is the OUTRO: which of the ten to start with tonight, then a natural subscribe-for-the-next-countdown line. This is the only scene that may ask for anything."
    : role === "reveal"
    ? `This is the RANK REVEAL for #${rank}: open with "#${rank}. ${show ? show.name : "the show"}." and then one sentence on why it is worth watching.`
    : `This is the WHY scene for #${rank}: why it earns that rank, grounded only in the verified summary above, in your own words.`;
  return (
    `Write ONE scene of the narration for a faceless YouTube countdown video: ${label}.\n` +
    `Scene ${sceneIndex + 1} of ${sceneCount}.${showBlock}\n` +
    `${roleBrief}\n\n` +
    `LENGTH: ${min}-${max} words, and never under ${min}. Write ${min >= 55 ? "4-5" : "2-3"} full spoken sentences and count your words before answering - a scene under ${min} words is rejected and has to be rewritten.` +
    (budget ? `\nBUDGET: the whole script must total at least ${budget.totalTarget} words. ${budget.soFar} words are written across ${budget.scenesDone} scenes, with ${budget.scenesLeft} to go after this one - aim for ${budget.aimHigh ? "the TOP of this scene's range" : "this scene's range"}.\n` : `\n`) +
    `OUTPUT: the narration text only. No JSON, no quotes around it, no scene number, no labels, no markdown, no stage directions. Plain spoken English, present tense.${avoid}`
  );
}

// Rewrite instruction when a scene came back under its floor. One retry only: the point of the
// small-call path is cheap calls, and a scene that still will not reach the floor is better
// reported than retried forever.
export function buildLengthenPrompt({ original, words, min, max }) {
  return (
    `That was ${words} words, under the ${min}-word minimum for this scene. Rewrite it at ${min}-${max} words ` +
    `with more concrete detail from the verified summary. Keep the same subject and the same opening. ` +
    `Output the narration text only, no quotes, no labels.\n\nPrevious version:\n${original}`
  );
}

// Assemble a full countdown script one scene at a time. `callModel(prompt)` returns the raw text of
// the model's answer (already unwrapped from whatever transport it used). Nothing here assumes the
// response is JSON.
export async function generateCountdownScriptSmallCall({ format, shows, genre, monthName, year, callModel, roleFor, scenesPerCall = SMALL_CALL_SCENES_PER_CALL }) {
  if (typeof callModel !== "function") throw new Error("generateCountdownScriptSmallCall needs a callModel function");
  const sceneCount = 1 + shows.length * 2 + 1;
  const scenes = [];
  const usedPhrases = [];
  const calls = [];
  for (let i = 0; i < sceneCount; i++) {
    const { role, min, max } = roleFor(i, sceneCount);
    const show = role === "intro" || role === "outro" ? null : shows[Math.floor((i - 1) / 2)];
    const rank = show ? shows.length - Math.floor((i - 1) / 2) : null;
    // Per-scene minimums alone sum below the script floor (40 + 10x(25+55) + 30 = 870 against 900),
    // so the assembler also tracks the running total and asks for the top of the range when the
    // remaining scenes could not reach it at their minimums.
    const soFar = scenes.reduce((a, s) => a + smallCallWords(s.line), 0);
    const scenesLeft = sceneCount - i;
    const minRemaining = (() => {
      let m = 0;
      for (let k = i + 1; k < sceneCount; k++) m += roleFor(k, sceneCount).min;
      return m;
    })();
    const budget = { totalTarget: COUNTDOWN_TOTAL_TARGET, soFar, scenesDone: i, scenesLeft, aimHigh: soFar + min + minRemaining < COUNTDOWN_TOTAL_TARGET };
    const prompt = buildSmallCallPrompt({ format, monthName, year, genre, sceneIndex: i, sceneCount, role, min, max, show, rank, usedPhrases, budget });
    let text = parseSmallCallText(await callModel(prompt));
    calls.push({ scene: i, attempt: 1, words: smallCallWords(text) });
    if (smallCallWords(text) < min) {
      const retryPrompt = buildLengthenPrompt({ original: text, words: smallCallWords(text), min, max });
      text = parseSmallCallText(await callModel(retryPrompt));
      calls.push({ scene: i, attempt: 2, words: smallCallWords(text) });
    }
    usedPhrases.push(text.split(/\s+/).slice(0, 6).join(" "));
    scenes.push({ line: text, visual: show ? `people watching television, ${(show.genres || [])[0] || "drama"} mood` : "television screen glowing in a dark room" });
  }
  return { scenes, calls };
}
