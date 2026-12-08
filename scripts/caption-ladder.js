// Per-line mitigation ladder for deterministic Argos garbles (shared copy of the logic in
// repair-captions.js, used by the daily pipeline before it declares a language track failed).
// Normalize the line -> split in halves -> split at clause boundaries -> Workers AI m2m100
// for that one line only, each result still guarded by looks_garbled(). The guard and the
// loud failure are unchanged: if the ladder is exhausted it throws and the track is recorded
// as failed.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const TRANSLATE_SCRIPT = fileURLToPath(new URL("./translate-captions.py", import.meta.url));

// Run the shared translator. Returns { ok, lines, failIndex } - on garble failure it
// parses the {"error","line_index","lang"} JSON the script emits on stderr so we know
// exactly which source line Argos choked on.
function tryTranslate(lines, lang) {
  const res = spawnSync("python3", [TRANSLATE_SCRIPT], {
    input: JSON.stringify({ lines, lang }),
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (res.status !== 0) {
    let failIndex = null;
    const m = /\{[^{}]*"line_index"\s*:\s*(\d+)[^{}]*\}/.exec(res.stderr || "");
    if (m) failIndex = Number(m[1]);
    return { ok: false, failIndex, stderr: (res.stderr || "").trim() };
  }
  const out = JSON.parse(res.stdout);
  if (!Array.isArray(out.lines) || out.lines.length !== lines.length) {
    throw new Error(`translate-captions.py returned ${out.lines?.length} lines for ${lines.length} inputs (${lang})`);
  }
  return { ok: true, lines: out.lines };
}

// Strip control chars / collapse whitespace - invisible junk can push Argos into the
// garble loop.
function normalizeLine(line) {
  return line.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim();
}

function splitHalves(line) {
  const words = line.split(/\s+/);
  if (words.length < 4) return null;
  const mid = Math.ceil(words.length / 2);
  return [words.slice(0, mid).join(" "), words.slice(mid).join(" ")];
}

// Split at clause boundaries (after a comma, semicolon or colon) into segments short enough
// for Argos. Production case (run 48084859031, Dec 8 ch1): a 167-char ar line garbled and
// its 85-char half garbled too; clause segments are shorter still. Fragments too small to
// translate alone are merged into the previous segment. Returns null when no usable split
// exists (single clause, or a segment would be as long as the input).
export function splitClauses(line) {
  const raw = line.split(/(?<=[,;:])\s+/).map((p) => p.trim()).filter(Boolean);
  if (raw.length < 2) return null;
  const parts = [];
  for (const p of raw) {
    if (parts.length && p.split(/\s+/).length < 3) parts[parts.length - 1] += " " + p;
    else parts.push(p);
  }
  if (parts.length < 2) return null;
  if (parts.some((p) => p.split(/\s+/).length < 2)) return null;
  if (Math.max(...parts.map((p) => p.length)) >= line.length) return null;
  return parts;
}

// Last-resort single-line translation via Workers AI m2m100 (same model + short language
// codes the daily pipeline's translateMeta uses). Result is garble-checked by the same
// looks_garbled() guard from scripts/translate-captions.py before it's accepted.
async function translateLineWorkerAI(line, lang) {
  const accountId = process.env.CF_ACCOUNT_ID;
  const token = process.env.CF_API_TOKEN;
  if (!accountId || !token) throw new Error("CF_ACCOUNT_ID/CF_API_TOKEN not set for the Workers AI fallback.");
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/@cf/meta/m2m100-1.2b`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ text: line, source_lang: "english", target_lang: lang }),
  });
  if (!res.ok) throw new Error(`Workers AI m2m100 failed: ${res.status} ${await res.text()}`);
  const json = await res.json();
  if (!json.success) throw new Error(`Workers AI m2m100 error: ${JSON.stringify(json.errors)}`);
  const out = String(json.result?.translated_text || "").trim();
  if (!out) throw new Error("Workers AI m2m100 returned empty text.");
  const check = spawnSync("python3", ["-c",
    "import importlib.util, sys, json; " +
    "spec = importlib.util.spec_from_file_location('tc', '" + TRANSLATE_SCRIPT + "'); " +
    "m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m); " +
    "d = json.load(sys.stdin); sys.exit(1 if m.looks_garbled(d['src'], d['out']) else 0)"],
    { input: JSON.stringify({ src: line, out }), encoding: "utf8" });
  if (check.status !== 0) throw new Error("Workers AI fallback output failed the garble guard too.");
  return out;
}

// Translate all lines, mitigating a deterministic Argos garble on one source line:
// 1) retry with the line normalized, 2) retry with the line split in halves (rejoined
//    after translation), 3) translate ONLY that line via Workers AI m2m100 and splice it
//    into the Argos results for the rest. Still failing => throw (fail loudly, as before).
// Translate every line, mitigating each deterministic Argos garble as it surfaces.
// One line garbling must not doom the rest: work through the failures one at a time
// (normalize -> split in halves -> split at clause boundaries -> Workers AI m2m100 for that
// line only), then keep
// going - a SECOND garbled line (seen in production: ar had two) gets the same
// treatment. Bounded by MAX_MITIGATIONS so a pathological file fails loudly instead
// of looping. Lines already translated are never re-sent, so a resolved line can't
// re-trigger a garble.
const MAX_MITIGATIONS = 8;
export async function translateLines(lines, lang) {
  // work item: { text, out (null until translated), splitTried, mergeGroup }
  // mergeGroup links halves of a split source line so their translations rejoin.
  const work = lines.map((t) => ({ text: t, out: null, splitTried: false, mergeGroup: null }));
  let nextGroup = 1;
  let mitigations = 0;
  for (;;) {
    const pendingIdx = [];
    work.forEach((w, i) => { if (w.out === null) pendingIdx.push(i); });
    if (!pendingIdx.length) break;
    const attempt = tryTranslate(pendingIdx.map((i) => work[i].text), lang);
    if (attempt.ok) {
      pendingIdx.forEach((wi, k) => { work[wi].out = attempt.lines[k]; });
      break;
    }
    const idx = attempt.failIndex;
    if (idx == null || idx >= pendingIdx.length) {
      throw new Error(`translate-captions.py failed for ${lang} without a usable line_index: ${attempt.stderr}`);
    }
    if (mitigations >= MAX_MITIGATIONS) {
      throw new Error(`translate-captions.py still failing for ${lang} after ${mitigations} line mitigations: ${attempt.stderr}`);
    }
    mitigations++;
    const wi = pendingIdx[idx];
    const srcLine = work[wi].text;
    console.error(`Argos garble on ${lang} pending line_index ${idx}: "${srcLine}"`);

    // 1) normalize invisible junk and retry that exact line.
    const normalized = normalizeLine(srcLine);
    if (normalized && normalized !== srcLine) {
      console.error(`Mitigation ${mitigations}: normalized the line, retrying.`);
      work[wi].text = normalized;
      continue;
    }
    // 2) split once into halves; both halves rejoin after translation.
    const halves = !work[wi].splitTried ? splitHalves(normalized) : null;
    if (halves) {
      console.error(`Mitigation ${mitigations}: split the line in halves, retrying.`);
      const group = nextGroup++;
      work.splice(wi, 1,
        { text: halves[0], out: null, splitTried: true, mergeGroup: group },
        { text: halves[1], out: null, splitTried: true, mergeGroup: group });
      continue;
    }
    // 2b) the line (or a half of it) still garbles: split at clause boundaries into even
    // shorter segments. All segments of one source line share its mergeGroup, so they
    // rejoin in order during reassembly. Each segment is marked clauseTried so a garbled
    // segment moves on to the Workers AI rung instead of splitting forever.
    const clauses = !work[wi].clauseTried ? splitClauses(normalized) : null;
    if (clauses) {
      console.error(`Mitigation ${mitigations}: split at clause boundaries into ${clauses.length} segments, retrying.`);
      const group = work[wi].mergeGroup ?? nextGroup++;
      work.splice(wi, 1,
        ...clauses.map((text) => ({ text, out: null, splitTried: true, clauseTried: true, mergeGroup: group })));
      continue;
    }
    // 3) Workers AI m2m100 for this one line, garble-guarded by the same python guard.
    console.error(`Mitigation ${mitigations}: Workers AI m2m100 fallback for this line only.`);
    work[wi].out = await translateLineWorkerAI(normalized, lang);
    console.error(`Workers AI fallback produced: "${work[wi].out}"`);
  }
  // Reassemble, rejoining split halves into their original single line.
  const out = [];
  for (const w of work) {
    const last = out[out.length - 1];
    if (w.mergeGroup != null && last && last.group === w.mergeGroup) {
      last.text = `${last.text} ${w.out}`.trim();
    } else {
      out.push({ group: w.mergeGroup, text: w.out });
    }
  }
  const merged = out.map((o) => o.text);
  if (merged.length !== lines.length) {
    throw new Error(`Internal reassembly error for ${lang}: ${merged.length} lines out for ${lines.length} inputs.`);
  }
  return merged;
}

