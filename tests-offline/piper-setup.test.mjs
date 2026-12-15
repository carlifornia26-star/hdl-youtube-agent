// The weekly narration rotation (owner instruction 2026-12-14, main 2026-12-15): each day's
// language decides the engine, and the voice model has to exist before narration starts.
import test from "node:test";
import assert from "node:assert/strict";
import { ROTATION_LANGUAGES, pickTodaysLanguage } from "../scripts/languages.js";
import { PIPER_LANG_VOICES, pickTodaysNarrationVoice, piperVoiceForLanguage } from "../scripts/voice.js";
import { ensurePiperVoiceForDay, parseVoiceId, voiceModelUrls } from "../scripts/piper-setup.js";

// A date for each UTC weekday, so the mapping is checked by weekday and not by a remembered date.
const dayOf = (iso) => new Date(`${iso}T12:00:00Z`);

test("the week maps to the owner's rotation, Monday through Sunday", () => {
  const cases = [
    ["2026-12-14", "zh"], // Monday
    ["2026-12-15", "hi"], // Tuesday
    ["2026-12-16", "es"], // Wednesday
    ["2026-12-17", "ar"], // Thursday
    ["2026-12-18", "en"], // Friday
    ["2026-12-19", "pt"], // Saturday
    ["2026-12-20", "fr"], // Sunday (French stands in for Bengali)
  ];
  for (const [iso, lang] of cases) {
    assert.equal(dayOf(iso).getUTCDay(), Object.keys(ROTATION_LANGUAGES).find((k) => ROTATION_LANGUAGES[k] === lang) * 1, `weekday for ${iso}`);
    assert.equal(pickTodaysLanguage(dayOf(iso)), lang, `${iso} is ${lang}`);
  }
});

test("English keeps Kokoro, every other rotation day is a Piper voice", () => {
  delete process.env.ROTATION_LANGUAGE;
  const friday = pickTodaysNarrationVoice(dayOf("2026-12-18"), 0);
  assert.ok(!String(friday).startsWith("piper:"), `Friday stays on Kokoro, got ${friday}`);
  for (const iso of ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-19", "2026-12-20"]) {
    const voice = pickTodaysNarrationVoice(dayOf(iso), 0);
    assert.ok(String(voice).startsWith("piper:"), `${iso} uses Piper, got ${voice}`);
  }
  assert.equal(piperVoiceForLanguage("zh"), `piper:${PIPER_LANG_VOICES.zh}`);
  assert.equal(piperVoiceForLanguage("en"), null);
});

test("a voice id resolves to the two files Piper needs", () => {
  assert.deepEqual(parseVoiceId("zh_CN-huayan-medium"), { locale: "zh_CN", name: "huayan", quality: "medium", lang: "zh" });
  const urls = voiceModelUrls("ar_JO-kareem-medium");
  assert.equal(urls.model, "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/ar/ar_JO/kareem/medium/ar_JO-kareem-medium.onnx");
  assert.equal(urls.config, `${urls.model}.json`);
  assert.throws(() => parseVoiceId("not-a-voice"));
});

test("every rotation voice in the map parses to a download path", () => {
  for (const [lang, voiceId] of Object.entries(PIPER_LANG_VOICES)) {
    const urls = voiceModelUrls(voiceId);
    assert.match(urls.model, new RegExp(`/${lang}/${lang}_[A-Z]{2}/`), `${voiceId} sits under its language`);
  }
});

test("an English day needs no Piper setup and touches nothing", async () => {
  const result = await ensurePiperVoiceForDay({ date: dayOf("2026-12-18"), language: "en" });
  assert.equal(result.prepared, false);
  assert.equal(result.voiceId, null);
  assert.equal(result.language, "en");
});

test("one run configuration survives both directions across UTC midnight", async () => {
  const { resolveRotationRun } = await import("../scripts/voice.js");
  const { rotationUploadPolicy } = await import("../scripts/languages.js");
  for (const [before, after, from, to] of [
    ["2026-12-17T23:59:59.999Z", "2026-12-18T00:00:00.000Z", "ar", "en"],
    ["2026-12-18T23:59:59.999Z", "2026-12-19T00:00:00.000Z", "en", "pt"],
  ]) {
    const clock = new Date(before);
    const run = resolveRotationRun(clock);
    const selectedVoice = run.voice;
    clock.setTime(Date.parse(after));
    assert.equal(resolveRotationRun(clock).language, to);
    assert.equal(run.language, from);
    assert.equal(run.narrationLanguage, from);
    assert.equal(run.voice, selectedVoice);
    assert.ok(Object.isFrozen(run));
    assert.equal(rotationUploadPolicy(run).held, from !== "en");
    assert.equal(rotationUploadPolicy(run).audioLanguage, from === "en" ? "en" : null);
  }
});

test("missing, non-English and mismatched selected narrators cannot schedule or publish", async () => {
  const { rotationUploadPolicy } = await import("../scripts/languages.js");
  const { publishVideo } = await import("../scripts/youtube.js");
  const english = { language: "en", narrationLanguage: "en", voice: "af_heart", metadataLanguage: "en" };
  assert.equal(rotationUploadPolicy(english).held, false);
  assert.equal(rotationUploadPolicy(undefined, false).held, false, "legacy caller unchanged");
  for (const run of [undefined, null, {}, { ...english, voice: null },
    { ...english, narrationLanguage: null }, { ...english, language: "ar" },
    { ...english, narrationLanguage: "ar", voice: "piper:ar_JO-kareem-medium" },
    { ...english, voice: "piper:ar_JO-kareem-medium" }]) {
    assert.equal(rotationUploadPolicy(run).held, true);
    const client = new Proxy({}, { get() { throw new Error("publish tried to reach YouTube"); } });
    assert.deepEqual(await publishVideo({ videoId: "fixture", rotationRun: run, allowImmediate: true, youtubeClient: client }),
      { scheduled: false, publishAt: null, confirmed: false });
  }
});
