// Product target for the full master, not the Short or an internal padding target.
// The floor the gate enforces: nothing shorter than this uploads.
// 480s, and its provenance is worth recording (main, 2026-12-26): it comes from the owner's
// 2026-11-25 instruction that every video be at least eight minutes, and from the belief that a
// longer video can carry mid-roll ads. The channel is NOT monetised yet, so it has never been tested
// whether the floor is a platform rule or an inherited assumption. It is not being changed here -
// but anyone revisiting the countdown's format should know which of those it is, rather than
// treating a number that may have been a guess as if it were a requirement.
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
  // Single sample (main, 2026-12-22): countdown 50930706040, 1,355 caption words over 812.1s of
  // speech with zero gaps. Re-measure on its next run and update this row - one run is a starting
  // point, not a calibration.
  "af_nicole": { wps: 1.67, source: "countdown 50930706040: 1,355 words / 812.1s (single sample, re-measure)" },
  // Measured by the run itself (main, 2026-12-25). Teaser 51710457262 printed "Narration rate
  // (measured): 1031 words over ~380.1s of voice = 2.71 words/sec across 46 voiced scenes" and then
  // refused at 394.1s, 85.9s under the floor. Before this row am_liam had none, so it inherited the
  // 1.67 fallback: the budget asked for 835 words, the model wrote 1,389, and the guessed rate cut 16
  // real scenes against a ceiling that was not real. 2.71 is the rate that voice actually speaks at.
  "am_liam": { wps: 2.71, source: "teaser 51710457262: 1,031 words / 380.1s of voice, 46 scenes (the run's own measurement line)" },
};

// The lowest rate anyone has actually observed. An unmeasured voice is sized at THIS, not at a family
// baseline (main, 2026-12-22): af_nicole had no row, inherited 2.64, spoke at 1.67, and produced a
// 13.5-minute video that every gate passed. Bias the unknown toward short - a short script is rescued
// by the extension and costs a few words; a too-long one costs the run.
// One-call rates, measured on 2026-12-25 by measure-voices run 51742201404: 103 words in a single
// Kokoro call per voice, speed 0.92, every attempt clean. These are NOT the numbers the ceiling may
// read. They are the audio speed of one call and they exclude the per-scene call overhead, which the
// same run measured per voice below. am_liam's one-call 4.629 with 45 extra calls at 3.75s reproduces
// the 2.71 that the 46-scene production teaser 51710457262 actually spoke at, so the two figures
// measure different things and only the effective rate belongs in a conversion that cuts scenes.
// validated:true means a one-call rate for that voice has been cross-checked against a real run.
// Every other row is unvalidated - a number that has never been checked should say so in the table
// rather than look like its neighbours (main, 2026-12-25).
const MEASURED_VOICE_ONE_CALL = {
  "af_heart":    { oneCallWps: 3.861, overheadPerCallS: 3.750, runId: 51742201404, validated: false },
  "am_michael":  { oneCallWps: 3.527, overheadPerCallS: 4.475, runId: 51742201404, validated: false },
  "bf_emma":     { oneCallWps: 4.012, overheadPerCallS: 3.662, runId: 51742201404, validated: false },
  "am_adam":     { oneCallWps: 4.104, overheadPerCallS: 4.238, runId: 51742201404, validated: false },
  "af_bella":    { oneCallWps: 3.752, overheadPerCallS: 4.075, runId: 51742201404, validated: false },
  "bm_george":   { oneCallWps: 3.783, overheadPerCallS: 5.025, runId: 51742201404, validated: false },
  "am_liam":     { oneCallWps: 4.629, overheadPerCallS: 3.750, runId: 51742201404, validated: true },
  "bf_isabella": { oneCallWps: 3.935, overheadPerCallS: 3.750, runId: 51742201404, validated: false },
  "am_fenrir":   { oneCallWps: 4.847, overheadPerCallS: 3.750, runId: 51742201404, validated: false },
  "af_sarah":    { oneCallWps: 3.833, overheadPerCallS: 3.750, runId: 51742201404, validated: false },
  // af_nicole is deliberately absent. Its probe row reported peak=1.06e+10 - a clipped or corrupted
  // sample - so its 2.479 one-call rate is a rate measured off a bad clip and is worse than no rate,
  // because it looks like evidence. Re-measure it before adding a row here (main, 2026-12-25).
};

// The probe's word count, so the effective rate below is derived from the same measurement.
const VOICE_PROBE_WORDS = 103;

// Effective words per second for a script of `sceneCount` scenes: the audio itself plus one call of
// overhead per extra scene. The effective rate is not a constant per voice - it falls as the scene
// count rises - so it is computed for the run's actual shape instead of being stored (main,
// 2026-12-25). A stored constant is only right for one shape of run, which is how am_liam ended up
// sized at 1.67 for a 46-scene script.
export function effectiveVoiceWps(voice, sceneCount, words = VOICE_PROBE_WORDS) {
  const row = voice ? MEASURED_VOICE_ONE_CALL[voice] : null;
  const scenes = Number(sceneCount);
  const w = Number(words);
  if (!row || !Number.isFinite(scenes) || scenes < 1 || !Number.isFinite(w) || w <= 0) return null;
  const speechSeconds = w / row.oneCallWps;
  const totalSeconds = speechSeconds + (scenes - 1) * row.overheadPerCallS;
  return {
    wps: w / totalSeconds,
    oneCallWps: row.oneCallWps,
    overheadPerCallS: row.overheadPerCallS,
    sceneCount: scenes,
    runId: row.runId,
    validated: row.validated,
  };
}

// The most words a voice can speak inside `seconds` when the script is cut into `sceneCount` calls.
// The audio is linear in words and the overhead is linear in scenes, so the ceiling solves exactly
// rather than dividing seconds by an average rate: words = oneCall * (seconds - (scenes-1) * overhead).
// am_liam at the 480s floor over 46 scenes gives 1,440 words, and the 46-scene production run that
// spoke 1,031 words in 380.1s lands on the same line.
export function voiceWordCeiling(voice, sceneCount, seconds) {
  const row = voice ? MEASURED_VOICE_ONE_CALL[voice] : null;
  const scenes = Number(sceneCount);
  const secs = Number(seconds);
  if (!row || !Number.isFinite(scenes) || scenes < 1 || !Number.isFinite(secs) || secs <= 0) return null;
  const usable = secs - (scenes - 1) * row.overheadPerCallS;
  return {
    maxWords: Math.max(0, Math.floor(usable * row.oneCallWps)),
    oneCallWps: row.oneCallWps,
    overheadPerCallS: row.overheadPerCallS,
    sceneCount: scenes,
    seconds: secs,
    runId: row.runId,
    validated: row.validated,
  };
}

// The master timeline model, fitted to this pipeline's own production encodes (main, 2026-12-26).
//
// Two af_heart encodes, two shapes, and one rate that fits both:
//   countdown 51678337681: 1,007 words, 23 scenes, 451.6s  ->  1,007/2.59 + 23 x 2.73 = 451.6s
//   teaser    50252179769: 1,686 words, 47 scenes, 668.8s  ->  1,686/2.59 + 47 x 0.38 = 668.8s
// The countdown's hold, 2.73s, is the code's own SCENE_OVERHEAD_SECONDS (2.4) plus PADDING_SECONDS
// (0.3) to the decimal, and that run's own pre-encode estimate was 451s against an encoded 451.6s -
// so the hold is what the pipeline budgets, not a residual invented after the fact.
//
// The one-call probe rows are NOT a sizing input and must not become one again: applied to the same
// two encodes, af_heart's 3.861 implies a 4.94s hold on the teaser and 8.30s on the countdown, and a
// property of a voice cannot be two numbers. A voice with no fitted encode has no rate that may size
// a script - the caller fails and names the voice rather than falling back to a probe number.
export const FITTED_VOICE = {
  af_heart: {
    wps: 2.59,
    countdownHoldSeconds: 2.73,
    teaserHoldSeconds: 0.38,
    source: "countdown 51678337681 (1,007 words, 23 scenes, 451.6s) and teaser 50252179769 (1,686 words, 47 scenes, 668.8s)",
  },
};

export function fittedVoiceFor(voice) {
  return voice ? FITTED_VOICE[voice] || null : null;
}

// Pure: what a script of `words` words over `scenes` voiced scenes encodes to in this shape.
export function masterSecondsForWords(words, scenes, fit, { shape = "countdown" } = {}) {
  const w = Number(words); const n = Number(scenes);
  const hold = shape === "teaser" ? fit?.teaserHoldSeconds : fit?.countdownHoldSeconds;
  if (!fit || !Number.isFinite(fit.wps) || fit.wps <= 0 || !Number.isFinite(hold)) return null;
  if (!Number.isFinite(w) || w < 0 || !Number.isFinite(n) || n < 0) return null;
  return w / fit.wps + n * hold;
}

// The inverse: the most words that still encode inside `seconds` at that scene count.
export function wordsForMasterSeconds(seconds, scenes, fit, { shape = "countdown" } = {}) {
  const s = Number(seconds); const n = Number(scenes);
  const hold = shape === "teaser" ? fit?.teaserHoldSeconds : fit?.countdownHoldSeconds;
  if (!fit || !Number.isFinite(fit.wps) || fit.wps <= 0 || !Number.isFinite(hold)) return null;
  if (!Number.isFinite(s) || s <= 0 || !Number.isFinite(n) || n < 0) return null;
  return Math.floor(Math.max(0, s - n * hold) * fit.wps);
}

export const PESSIMISTIC_WPS = Math.min(...Object.values(MEASURED_VOICE_WPS).map((v) => v.wps));

export function measuredNarrationRate(voice = null) {
  return (voice && MEASURED_VOICE_WPS[voice]) || null;
}

export function masterWordBudget(voice = null, { wordsPerSecond: explicitRate, sceneCount = null } = {}) {
  const measured = measuredNarrationRate(voice);
  // With a scene count, derive the effective rate for this run's shape rather than trusting a
  // constant that was measured on a different one.
  const ceiling = Number.isFinite(explicitRate) && explicitRate > 0 ? null : voiceWordCeiling(voice, sceneCount, MASTER_BUDGET_SECONDS);
  // The validated-row guard lives HERE, inside the one function that sizes a script (main,
  // 2026-12-26), rather than in each caller. A row that has never been cross-checked against a
  // production run may not size anything: the probe rows this table was built from were refuted by
  // this pipeline's own encodes, and a guard a caller can forget is the same seam that let the
  // sizing gate and the prompt disagree about the scene count.
  if (ceiling && ceiling.validated !== true) {
    console.warn(
      `Voice row for ${voice} is not validated (run ${ceiling.runId}): refusing to size from a one-call ` +
        `probe that no production encode has confirmed. Falling back to a measured or pessimistic rate.`
    );
  }
  if (ceiling && ceiling.validated === true) {
    const source = `derived for ${ceiling.sceneCount} scenes from ${ceiling.oneCallWps} words/s one-call + ${ceiling.overheadPerCallS}s per extra call (run ${ceiling.runId}${ceiling.validated ? ", cross-checked against production" : ", NOT yet cross-checked against a production run"})`;
    return {
      measured: true,
      targetSeconds: MASTER_BUDGET_SECONDS,
      floorSeconds: MASTER_TARGET_SECONDS,
      wordsPerSecond: Math.round((ceiling.maxWords / MASTER_BUDGET_SECONDS) * 1000) / 1000,
      targetWords: ceiling.maxWords,
      rateSource: source,
    };
  }
  // Unmeasured voice: size at the pessimistic end of what has been observed, never at a baseline.
  const wordsPerSecond = Number.isFinite(explicitRate) && explicitRate > 0
    ? explicitRate
    : measured
      ? measured.wps
      : PESSIMISTIC_WPS;
  const rateSource = Number.isFinite(explicitRate) && explicitRate > 0
    ? "caller-supplied measured rate"
    : measured
      ? `measured ${measured.source}`
      : `UNMEASURED VOICE - sized at the lowest observed rate (${PESSIMISTIC_WPS} words/s), not a family baseline`;
  return {
    measured: Boolean(measured),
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

// Speech ceiling for the teaser path (main, 2026-12-21). The 480s gate is a floor; until now nothing
// bounded the top, and run 50762100996 published a 982-second master against a 500-second budget -
// 196% of target, and twice the longest long-form on the channel. The ceiling keeps the cut inside
// the shape that already works rather than shortening good writing: nothing already written is
// rewritten, the tail is dropped whole-scene at a scene boundary, and the log records the word count
// it fired at and the first scene it did not keep.
// 620s, not 780 (main, 2026-12-21): the teaser budget is 500s and the countdown bounds itself at
// about 1.03x its own budget, so 780 was 1.56x - generous enough to let a 982s outlier through again
// with room to spare. 620 is 1.24x: a genuinely long script keeps its content, it stays inside the
// channel's existing 5-to-13-minute shape, and a 16-minute cut is stopped while it is still a
// long-form. Warn at 540, before the ceiling, so a run that is merely long says so.
export const TEASER_CEILING_SECONDS = 620;
export const TEASER_CEILING_WARN_SECONDS = 540;

// Pure: takes the per-scene word counts (computed with the same counter the budget uses) and decides
// how much of the tail to drop. Never returns fewer than one scene, and never splits a scene.
export function applySpeechCeiling({
  sceneWords,
  wordsPerSecond,
  ceilingSeconds = TEASER_CEILING_SECONDS,
  warnSeconds = TEASER_CEILING_WARN_SECONDS,
  // A ceiling is in SECONDS; converting it to words needs a real rate (main, 2026-12-25). On 24 Dec
  // the voice was sized at the pessimistic 1.67 words/s guess, the model wrote 1,389 words, and this
  // function cut 16 scenes to fit 620 seconds at 1.67 - 1,031 words that actually spoke at 2.71 and
  // landed 86 seconds under the floor. A guessed rate cutting real scenes is how a run becomes
  // structurally impossible. With no measured rate the cut is skipped and the encoded-master seconds
  // gate - the real one - decides.
  rateMeasured = true,
} = {}) {
  const words = Array.isArray(sceneWords) ? sceneWords : [];
  const totalWords = words.reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0);
  const seconds = wordsPerSecond > 0 ? totalWords / wordsPerSecond : 0;
  const result = {
    totalWords,
    totalSeconds: seconds,
    warned: seconds > warnSeconds,
    cut: false,
    keepScenes: words.length,
    droppedScenes: 0,
    beforeWords: totalWords,
    afterWords: totalWords,
    beforeSeconds: seconds,
    afterSeconds: seconds,
    ceilingSeconds,
    warnSeconds,
  };
  if (!(seconds > ceilingSeconds) || words.length === 0) return result;
  if (!rateMeasured) {
    console.warn(
      `Speech ceiling NOT applied: no measured rate for this voice, so ${totalWords} words cannot be ` +
        `converted to seconds honestly (${seconds.toFixed(1)}s at the ${wordsPerSecond} guess, ceiling ${ceilingSeconds}s). ` +
        `The encoded-master seconds gate decides.`
    );
    result.skippedForUnmeasuredRate = true;
    return result;
  }

  let keep = words.length;
  let running = totalWords;
  while (keep > 1 && running / wordsPerSecond > ceilingSeconds) {
    keep--;
    running -= Number.isFinite(words[keep]) ? words[keep] : 0;
  }
  result.cut = true;
  result.keepScenes = keep;
  result.droppedScenes = words.length - keep;
  result.afterWords = running;
  result.afterSeconds = running / wordsPerSecond;
  return result;
}
