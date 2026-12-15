// One video/day, English narration only. These 15 languages get a translated caption track AND
// a translated title/description (via YouTube's `localizations` field) on that one video.
//
// This is the "top 15 most spoken languages" list (Ethnologue, 2026), with two substitutions:
// Nigerian Pidgin and Egyptian Arabic aren't supported as distinct languages by the translation
// model (m2m100), so they're swapped for Swahili and Vietnamese — the next-largest languages the
// model actually covers, keeping the list at a genuine 15.
export const CAPTION_LANGUAGES = [
  "zh", // Mandarin Chinese
  "hi", // Hindi
  "es", // Spanish
  "ar", // Standard Arabic
  "fr", // French
  "bn", // Bengali
  "pt", // Portuguese
  "id", // Indonesian
  "ur", // Urdu
  "ru", // Russian
  "de", // German
  "ja", // Japanese
  "sw", // Swahili (substitute for Nigerian Pidgin)
  "vi", // Vietnamese (substitute for Egyptian Arabic)
];
// English itself is the video's base language, not in this list — 14 translated + English = 15 total.

// --- Weekly narration rotation (owner instruction, 2026-12-14) --------------------------------
// Each day's video is narrated, titled and described in that day's language, with English captions
// uploaded every time so YouTube's dubbing still has a source. Monday Chinese, Tuesday Hindi,
// Wednesday Spanish, Thursday Arabic, Friday English, Saturday Portuguese, Sunday French. Sunday
// was Bengali in the owner's list; Bengali has no free local voice licensed for commercial use, so
// French stands in and he was told (2026-12-14).
//
// Keyed by UTC day-of-week, 0 = Sunday, which is what getUTCDay() returns. The rotation is
// deterministic from the date, so a run needs no stored state and a late run still knows its day.
export const ROTATION_LANGUAGES = {
  1: "zh",
  2: "hi",
  3: "es",
  4: "ar",
  5: "en",
  6: "pt",
  0: "fr",
};

export const ROTATION_LANGUAGE_NAMES = {
  zh: "Chinese (Simplified)",
  hi: "Hindi",
  es: "Spanish",
  ar: "Modern Standard Arabic",
  en: "English",
  pt: "Portuguese",
  fr: "French",
};

// ROTATION_LANGUAGE pins the day (for a manual check or a repair run); otherwise the UTC date decides.
export function pickTodaysLanguage(date = new Date()) {
  const override = process.env.ROTATION_LANGUAGE;
  if (override) return override;
  return ROTATION_LANGUAGES[date.getUTCDay()] || "en";
}

// --- Rotation hold (main, 2026-12-15) ---------------------------------------------------------
// The first rotation video must not go public until it has been reviewed: audio in the day's
// language, metadata in that language, captions, and the final-audio check. So every non-English
// rotation day uploads private with no publishAt unless ROTATION_ALLOW_PUBLISH=true is set
// deliberately. English is untouched: it keeps its normal 16:00 UTC schedule.
//
// It works by setting DRY_RUN_PRIVATE, which uploadVideo and publishVideo already honour, so the
// hold covers the whole upload path (main video and Short) without a second code path that could
// drift from the real one.
export function rotationHoldActive(language = pickTodaysLanguage()) {
  if (language === "en") return false;
  return process.env.ROTATION_ALLOW_PUBLISH !== "true";
}

export function applyRotationHold({ date = new Date(), language = null } = {}) {
  const lang = language || pickTodaysLanguage(date);
  if (!rotationHoldActive(lang)) return { held: false, language: lang };
  process.env.DRY_RUN_PRIVATE = "true";
  console.log(
    `ROTATION HOLD: ${lang} (${ROTATION_LANGUAGE_NAMES[lang] || lang}) day. Both videos upload PRIVATE with no publishAt; ` +
      `nothing goes public until the first rotation video has been reviewed. Set ROTATION_ALLOW_PUBLISH=true to release.`
  );
  return { held: true, language: lang };
}
