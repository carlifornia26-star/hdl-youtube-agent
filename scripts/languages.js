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

// A run may use the existing English publication path only when the resolved day
// and the actual selected narrator both say English. No release override at this stage.
export function rotationRequiresPrivate(rotationRun) {
  return rotationRun?.language !== "en" || rotationRun?.narrationLanguage !== "en" ||
    !rotationRun?.voice || rotationRun.voice.startsWith("piper:");
}

export function rotationUploadPolicy(rotationRun, rotationScoped = true) {
  // Legacy non-rotation callers omit the option. Rotation callers pass it explicitly.
  if (!rotationScoped) return { held: false, textLanguage: "en", audioLanguage: "en" };
  const held = rotationRequiresPrivate(rotationRun);
  return {
    held,
    textLanguage: rotationRun?.metadataLanguage || "en",
    // Until scripts and final-audio ASR are localized, do not declare a language
    // for a private test's audio based on the voice model alone.
    audioLanguage: held ? null : "en",
  };
}
