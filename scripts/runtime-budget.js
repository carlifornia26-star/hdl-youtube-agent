// Product target for the full master, not the Short or an internal padding target.
// The floor the gate enforces: nothing shorter than this uploads.
export const MASTER_TARGET_SECONDS = 480;
// What the word budget aims at. Sizing the script at the floor itself is what put run 50598269039
// at 470.1s: 1,359 French words is a correct script at the measured 2.94 words/sec, but the
// projection used the 2.64 baseline, so the master landed 9.9s under and the whole slot was lost.
// Twenty seconds of margin costs nothing on an eight-minute video and absorbs that variation.
export const MASTER_BUDGET_SECONDS = 500;
export const KOKORO_BASELINE_WPS = 2.64; // teaser 49191794620: 883 words / 334.3s

// Measured narration rates, per voice, from real production audio (words/sec of voice, not of the
// encoded master). Only voices that have been measured are listed; anything else falls back to the
// baseline and says so. Add a row when a run gives a clean measurement rather than guessing.
const MEASURED_VOICE_WPS = {
  "piper:hi_IN-pratham-medium": { wps: 2.97, source: "teaser 49651605605: 792 English-source words / about 267s" },
  "piper:fr_FR-siwis-medium": { wps: 2.94, source: "teaser 50598269039: 1,359 words / 462.2s of voice" },
  "piper:ar_JO-kareem-medium": { wps: 2.354, source: "teaser 50008212560: 901 words / 382.7s of voice" },
  "af_heart": { wps: 2.59, source: "teaser 50252179769: 1,686 words / 651.7s of voice" },
};

export function measuredNarrationRate(voice = null) {
  return (voice && MEASURED_VOICE_WPS[voice]) || null;
}

export function masterWordBudget(voice = null) {
  const measured = measuredNarrationRate(voice);
  const wordsPerSecond = measured ? measured.wps : KOKORO_BASELINE_WPS;
  const rateSource = measured
    ? `measured ${measured.source}`
    : !voice || voice.startsWith("piper:")
      ? "provisional Kokoro baseline, narrator not yet calibrated"
      : "Kokoro family baseline 49191794620";
  return {
    targetSeconds: MASTER_BUDGET_SECONDS,
    floorSeconds: MASTER_TARGET_SECONDS,
    wordsPerSecond,
    targetWords: Math.ceil(MASTER_BUDGET_SECONDS * wordsPerSecond),
    rateSource,
  };
}

export function checkUsableWordBudget(usableWords, budget) {
  return { usableWords, requiredWords: budget.targetWords, missingWords: Math.max(0, budget.targetWords - usableWords),
    estimatedSeconds: usableWords / budget.wordsPerSecond };
}

export function logUsableWordBudget(usableWords, budget) {
  const check = checkUsableWordBudget(usableWords, budget);
  // Fill rate in the line (main, 2026-12-20): the number that has to move is how much of the budget
  // the script actually delivered, not how often the extension rescues it.
  const fillPct = check.requiredWords > 0 ? Math.round((usableWords / check.requiredWords) * 100) : 100;
  const line = `Usable word budget after cleanup: ${usableWords}/${check.requiredWords} (${fillPct}% of budget), ${check.missingWords} short; ` +
    `projected voice ${check.estimatedSeconds.toFixed(1)}s vs ${budget.targetSeconds}s at ${budget.wordsPerSecond} words/s (${budget.rateSource}).`;
  if (check.missingWords) console.warn(line);
  else console.log(line);
  return check;
}

export function assertMasterDuration(seconds, filename, stage) {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new Error(`Duration invariant violated before ${stage}: ${filename} has no verified encoded master duration; refusing.`);
  }
  if (seconds < MASTER_TARGET_SECONDS) {
    throw new Error(`Duration invariant violated before ${stage}: ${filename} is ${seconds}s, ${MASTER_TARGET_SECONDS - seconds < 0.001 ? "less than 0.001" : (MASTER_TARGET_SECONDS - seconds).toFixed(3)}s short of ${MASTER_TARGET_SECONDS}s; refusing.`);
  }
  return seconds;
}
