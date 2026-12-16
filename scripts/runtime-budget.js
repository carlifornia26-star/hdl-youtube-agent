// Product target for the full master, not the Short or an internal padding target.
export const MASTER_TARGET_SECONDS = 480;
export const KOKORO_BASELINE_WPS = 2.64; // teaser 49191794620: 883 words / 334.3s
const HINDI_PIPER_TEST_WPS = 2.97; // teaser 49651605605: 792 English-source words / about 267s

export function masterWordBudget(voice = null) {
  const hindiTest = voice === "piper:hi_IN-pratham-medium";
  const wordsPerSecond = hindiTest ? HINDI_PIPER_TEST_WPS : KOKORO_BASELINE_WPS;
  const rateSource = hindiTest ? "Piper Hindi voice, English-source test 49651605605"
    : !voice || voice.startsWith("piper:") ? "provisional Kokoro baseline, narrator not yet calibrated"
    : "Kokoro family baseline 49191794620";
  return { targetSeconds: MASTER_TARGET_SECONDS, wordsPerSecond, targetWords: Math.ceil(MASTER_TARGET_SECONDS * wordsPerSecond), rateSource };
}

export function checkUsableWordBudget(usableWords, budget) {
  return { usableWords, requiredWords: budget.targetWords, missingWords: Math.max(0, budget.targetWords - usableWords),
    estimatedSeconds: usableWords / budget.wordsPerSecond };
}

export function logUsableWordBudget(usableWords, budget) {
  const check = checkUsableWordBudget(usableWords, budget);
  const line = `Usable word budget after cleanup: ${usableWords}/${check.requiredWords}, ${check.missingWords} short; ` +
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
