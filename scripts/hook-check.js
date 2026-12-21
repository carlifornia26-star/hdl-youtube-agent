// Hook restatement check (main, 2026-12-21).
//
// Run 50762100996 opened with "right now people are searching for openai and that s no surprise..."
// and then, in the next scene, "people are searching openai let s find out why...". The first two
// scenes announced the same subject twice. That is a generator habit, not a one-off, so it gets a
// check rather than a note.
//
// The rule: look at the first sentence of each of the first two scenes. If both carry the same
// subject phrase - a run of two or more meaningful words, in the same order - the second scene is
// restating a hook the first already delivered. Cut the second scene's first two sentences and keep
// it from its third; if it has fewer than three sentences, drop the scene whole. Nothing else is
// rewritten, and the log quotes both openings so a wrong cut is visible rather than silent.
//
// Pure functions only: the caller owns the scene array and the logging.

const STOPWORDS = new Set([
  "a", "an", "the", "and", "or", "but", "if", "then", "so", "as", "at", "by", "for", "from", "in",
  "into", "of", "on", "onto", "to", "with", "is", "are", "was", "were", "be", "been", "being", "it",
  "its", "this", "that", "these", "those", "we", "you", "they", "he", "she", "i", "our", "your",
  "their", "my", "me", "us", "them", "here", "there", "now", "today", "right", "just", "very",
  "more", "most", "no", "not", "s", "t", "re", "ve", "ll", "d", "m",
]);

export function firstSentence(text) {
  const t = String(text || "").trim();
  if (!t) return "";
  const m = t.match(/^[\s\S]*?[.!?](?=\s|$)/);
  return (m ? m[0] : t).trim();
}

export function contentTokens(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9' ]+/g, " ")
    .split(/\s+/)
    .filter((w) => w && !STOPWORDS.has(w));
}

// Longest run of consecutive content tokens shared by both lists, in order.
export function longestSharedRun(a, b) {
  let best = [];
  for (let i = 0; i < a.length; i++) {
    for (let j = 0; j < b.length; j++) {
      let k = 0;
      while (i + k < a.length && j + k < b.length && a[i + k] === b[j + k]) k++;
      if (k > best.length) best = a.slice(i, i + k);
    }
  }
  return best;
}

export function detectRestatedHook(sceneLines) {
  const lines = Array.isArray(sceneLines) ? sceneLines : [];
  if (lines.length < 2) return { restated: false };
  const first = firstSentence(lines[0]);
  const second = firstSentence(lines[1]);
  const run = longestSharedRun(contentTokens(first), contentTokens(second));
  // Two meaningful words in the same order, at least eight characters between them: long enough to
  // be a subject phrase rather than a coincidence like "business strategy" appearing twice.
  const restated = run.length >= 2 && run.join(" ").length >= 8;
  return { restated, phrase: run.join(" "), firstOpening: first, secondOpening: second };
}

export function applyHookCheck(sceneLines) {
  const lines = Array.isArray(sceneLines) ? sceneLines.slice() : [];
  const verdict = detectRestatedHook(lines);
  if (!verdict.restated) return { lines, changed: false, ...verdict };
  const second = String(lines[1] || "");
  const sentences = second.split(/(?<=[.!?])\s+/).filter((s) => s.trim());
  if (sentences.length >= 3) {
    lines[1] = sentences.slice(2).join(" ");
    return { lines, changed: true, action: "trimmed-second-opening", removedSentences: 2, ...verdict };
  }
  lines.splice(1, 1);
  return { lines, changed: true, action: "dropped-second-scene", removedSentences: sentences.length, ...verdict };
}
