// The Piper voice for each rotation language, in a module with NO dependencies.
//
// Why it lives on its own (2026-12-20): the daily piper smoke test (.github/workflows/piper-smoke.yml)
// has to read this list, and importing scripts/voice.js would drag in node-fetch, kokoro-js and the
// rest of the narration stack - the first run of the smoke test failed exactly there, with
// ERR_MODULE_NOT_FOUND for node-fetch on a runner that had installed no npm dependencies. This file
// imports nothing, so `node -e "import('./scripts/piper-voices.js')"` works on a bare runner, and
// there is still only one copy of the list: voice.js re-exports it.
//
// The voices themselves: kokoro-js 1.2.1 phonemizes only English, so non-English narration goes
// through Piper, which carries its own per-language espeak-ng phonemisation and round-tripped
// cleanly for all seven languages below (ASR detected each at 0.99-1.00 with a faithful transcript).
export const PIPER_LANG_VOICES = {
  ar: "ar_JO-kareem-medium", // Modern Standard Arabic, male
  es: "es_ES-davefx-medium", // Spanish (Spain), male
  fr: "fr_FR-siwis-medium", // French, female
  hi: "hi_IN-pratham-medium", // Hindi, male
  pt: "pt_BR-faber-medium", // Portuguese (Brazil), male
  ru: "ru_RU-irina-medium", // Russian, female
  zh: "zh_CN-huayan-medium", // Chinese Simplified, female
};

// Arabic and Russian come out of Piper at full scale (sample peak 1.000). Trim at synthesis so the
// mixed master starts from headroom instead of relying on loudness normalisation later.
export const PIPER_TRIM_DB = { ar: -3, ru: -3 };
