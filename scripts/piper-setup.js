// Make the day's Piper voice available before any narration happens.
//
// Why this is a script and not a workflow step: the repository's automation token cannot write
// files under .github/workflows (GitHub requires the workflows permission for that), so a YAML step
// would have to be committed by hand through the web editor every time it changed. Both video
// entry points call this instead, which means both workflows get it, and the language logic lives
// in one testable place rather than in a shell case duplicated across two YAML files.
//
// What it does, in order:
//   1. Ask the rotation which language today is. English needs nothing: Kokoro is already there.
//   2. Install piper-tts if the Python module is missing.
//   3. Download the day's voice (.onnx and .onnx.json, about 63MB) into PIPER_MODELS_DIR unless it
//      is already there.
//   4. Print what it did, with sizes and elapsed time, so a rotation day's setup cost is a number
//      in the log rather than a guess.
//
// Cost note (owner constraint, 2026-12-15): the 63MB download and Piper's CPU time count against
// the same measured 10,000 rolling daily neuron allowance as everything else. They are not Workers
// AI calls, so they spend no neurons, but they do spend wall-clock inside the run, and the run's
// slot budget has to absorb it.
import fs from "node:fs/promises";
import { execFile } from "node:child_process";
import { pickTodaysLanguage, ROTATION_LANGUAGE_NAMES } from "./languages.js";
import { PIPER_LANG_VOICES } from "./voice.js";

export const PIPER_MODEL_BASE = "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0";

// "zh_CN-huayan-medium" -> { lang: "zh", locale: "zh_CN", name: "huayan", quality: "medium" }
export function parseVoiceId(voiceId) {
  const m = /^([a-z]{2,3}_[A-Z]{2})-([a-zA-Z0-9_]+)-(x_low|low|medium|high)$/.exec(String(voiceId));
  if (!m) throw new Error(`Unrecognised Piper voice id: ${voiceId}`);
  return { locale: m[1], name: m[2], quality: m[3], lang: m[1].split("_")[0] };
}

// The two files a Piper voice needs, in the order they are fetched.
export function voiceModelUrls(voiceId, base = PIPER_MODEL_BASE) {
  const { lang, locale, name, quality } = parseVoiceId(voiceId);
  const dir = `${base}/${lang}/${locale}/${name}/${quality}/${voiceId}`;
  return { model: `${dir}.onnx`, config: `${dir}.onnx.json` };
}

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { maxBuffer: 10 * 1024 * 1024, ...opts }, (err, stdout, stderr) =>
      err ? reject(new Error(`${cmd} failed: ${String(stderr || err.message).slice(0, 300)}`)) : resolve(stdout)
    );
  });
}

async function piperImportable() {
  try {
    await run("python3", ["-c", "import piper"]);
    return true;
  } catch {
    return false;
  }
}

async function ensurePiperInstalled() {
  if (await piperImportable()) {
    console.log("piper-tts: already importable");
    return;
  }
  const started = Date.now();
  // Newer runner images mark the system Python as externally managed, so the plain install can
  // refuse. --break-system-packages is the documented escape on those images; both forms are tried
  // in order and the one that worked is logged.
  const attempts = [
    ["-m", "pip", "install", "--quiet", "piper-tts"],
    ["-m", "pip", "install", "--quiet", "--break-system-packages", "piper-tts"],
  ];
  let lastErr = null;
  for (const args of attempts) {
    try {
      await run("python3", args);
      if (await piperImportable()) {
        console.log(`piper-tts: installed with "${args.join(" ")}" in ${Math.round((Date.now() - started) / 1000)}s`);
        return;
      }
      lastErr = new Error("pip reported success but the module still does not import");
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(`Could not install piper-tts: ${lastErr ? lastErr.message : "unknown error"}`);
}

async function downloadIfMissing(url, dest) {
  try {
    const stat = await fs.stat(dest);
    if (stat.size > 1024) {
      console.log(`piper voice: ${dest} already present (${(stat.size / 1048576).toFixed(1)}MB)`);
      return false;
    }
  } catch {
    // not there yet
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download failed ${res.status} for ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  await fs.mkdir(dest.slice(0, dest.lastIndexOf("/")), { recursive: true });
  await fs.writeFile(dest, buf);
  console.log(`piper voice: downloaded ${(buf.length / 1048576).toFixed(1)}MB from ${url}`);
  return true;
}

// Returns { language, voiceId, prepared } - prepared false when nothing was needed (English).
export async function ensurePiperVoiceForDay({ date = new Date(), dir = process.env.PIPER_MODELS_DIR || "/tmp/piper-voices", language = null } = {}) {
  const lang = language || pickTodaysLanguage(date);
  const voiceId = PIPER_LANG_VOICES[lang];
  if (!voiceId) {
    console.log(`piper: today's language is ${lang} (${ROTATION_LANGUAGE_NAMES[lang] || "unknown"}), which needs no Piper voice`);
    return { language: lang, voiceId: null, prepared: false };
  }
  const started = Date.now();
  await ensurePiperInstalled();
  const urls = voiceModelUrls(voiceId);
  await downloadIfMissing(urls.model, `${dir}/${voiceId}.onnx`);
  await downloadIfMissing(urls.config, `${dir}/${voiceId}.onnx.json`);
  const seconds = Math.round((Date.now() - started) / 1000);
  console.log(
    `piper: ${lang} (${ROTATION_LANGUAGE_NAMES[lang] || lang}) ready as ${voiceId} in ${dir}, ${seconds}s of setup`
  );
  return { language: lang, voiceId, prepared: true, seconds };
}

if (process.argv[1] && process.argv[1].endsWith("piper-setup.js")) {
  ensurePiperVoiceForDay()
    .then((r) => {
      console.log(`piper-setup: done (${r.language}${r.voiceId ? `, ${r.voiceId}` : ", no voice needed"})`);
    })
    .catch((err) => {
      console.error(`piper-setup FAILED: ${err.message}`);
      process.exit(1);
    });
}
