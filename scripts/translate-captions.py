#!/usr/bin/env python3
"""Local caption translation via Argos Translate (open-source, runs on the runner CPU).
Replaces the per-line Workers AI m2m100 calls for caption tracks, so translated
captions cost zero neurons. Reads {"lines": [...], "lang": "es"} on stdin, writes
{"lines": [...]} on stdout (same order, empty lines pass through untranslated -
same skip rule as the m2m100 path's Sep 23 empty-line fix).

NO ENGLISH-AS-TRANSLATION: a line that stays garbled or untranslated after
MAX_ATTEMPTS attempts fails the WHOLE language track (exit 2, JSON error on stderr:
{"error", "line_index", "lang"}). The caller records that language as an explicit
recoverable failure instead of uploading a track containing English or corrupt text.

Quality guards (evidence: 2026-11-06 offline matrix + stability runs over all 15
pairs): Argos/CTranslate2 occasionally emits DEGENERATE output - runaway repetition
("的这个的这个...", "BBBB...", "の 、 、"), or the source echoed back untranslated
(production m2m100 does this systematically: 60% of ja lines in the community-post
draft corpus). These garbles are nondeterministic near-tie beam flips, so each
flagged line is retried (fresh decode each attempt) before the track is failed.
Semantic hallucinations at normal length cannot be string-detected - stated
residual risk, same model class as m2m100.
"""
import sys, json, re, inspect, pickle
from collections import Counter

MAX_ATTEMPTS = 4  # first try + 3 retries; garbles observed to be nondeterministic

def _repeated_substring_flood(text):
    # Catches CJK garbles like "的这个的这个..." where tokens are not space-separated.
    # A real flood DOMINATES the output (the repeated unit covers most of the text);
    # short natural substrings ("e " in Romance languages) repeat legitimately, so
    # presence alone is not enough - require coverage of at least half the output.
    for n in (2, 3, 4):
        for i in range(0, max(0, len(text) - n * 4)):
            sub = text[i:i + n]
            if sub.strip() and text.count(sub) >= 4 and text.count(sub) * n * 2 >= len(text):
                return True
    return False

def looks_garbled(source, out):
    """True when a translation shows a degenerate pattern. Conservative: only flags
    patterns that are never a legitimate translation of a caption line."""
    if not out:
        return True
    src = (source or "").strip()
    # Length blowup (same rule as the m2m100 path's runaway guard).
    if len(out) > max(200, len(src) * 3):
        return True
    # Any single character repeated 10+ times in a row ("BBBB...").
    if re.search(r"(.)\1{9,}", out, re.S):
        return True
    # Space-separated token flooding ("の 、 、 、 ...").
    toks = out.split()
    if len(toks) >= 6:
        word, count = Counter(toks).most_common(1)[0]
        if count >= max(5, len(toks) // 2):
            return True
    # Short-substring flooding for unsegmented scripts (short caption lines only).
    if len(out) >= 30 and _repeated_substring_flood(out):
        return True
    # SRT structure injection would corrupt the caption file's timing blocks.
    if "-->" in out:
        return True
    # Echoed back untranslated: identical non-trivial English line. Lines dominated by
    # proper nouns/brand terms are allowed to round-trip (a real translation can leave
    # "Bitcoin Standard" unchanged), so count only lowercase content words.
    if src and out == src and len(re.findall(r"\b[a-z]{4,}", src)) >= 3:
        return True
    return False


TORCH_LOAD_COMPAT_MARKER = "_argos_weights_only_compat"


def install_torch_load_compat():
    """Keep stanza's packaged model checkpoints loadable when torch changes its default.

    argostranslate 1.11 pins stanza 1.10.1 for sentence-boundary detection, and stanza
    loads its own tokenizer models with torch.load(path, ..., weights_only=True). Those
    models are non-zip (pre-1.6) checkpoints, so on a torch whose weights_only path
    refuses them the load raises:
        UnpicklingError: Cannot use ``weights_only=True`` with a checkpoint that is not
        in the zipfile format
    On 2026-12-18 all 15 caption languages failed that way (run 50252179769).

    Those files are local models installed by argospm/stanza from the Argos index, not
    user input, so the pre-2.6 trust boundary is the right one for them. The wrapper
    passes the caller's own arguments through first and only retries with
    weights_only=False when that specific refusal is what came back, so it changes
    nothing on a torch that loads these files fine and nothing on a build too old to
    accept the keyword. Returns what it did so the caller can log it.
    """
    try:
        import torch
    except Exception:
        return "no-torch"
    load = getattr(torch, "load", None)
    if load is None or getattr(load, TORCH_LOAD_COMPAT_MARKER, False):
        return "unchanged"
    try:
        params = inspect.signature(load).parameters
    except (TypeError, ValueError):
        return "uninspectable"
    if "weights_only" not in params:
        return "unsupported"
    if params["weights_only"].default is False:
        return "not-needed"  # torch < 2.6 already loads these checkpoints
    def _load(*args, **kwargs):
        try:
            return load(*args, **kwargs)
        except pickle.UnpicklingError as exc:
            # stanza 1.10.1 asks for weights_only=True explicitly, and the only files it
            # loads that way are its own packaged models, which are legacy (non-zip)
            # checkpoints. Retry those once with the pre-2.6 default; every other
            # unpickling error is re-raised untouched.
            if kwargs.get("weights_only") is False or "weights_only" not in str(exc):
                raise
            kwargs["weights_only"] = False
            return load(*args, **kwargs)
    setattr(_load, TORCH_LOAD_COMPAT_MARKER, True)
    torch.load = _load
    return "patched"


def main():
    compat = install_torch_load_compat()
    if compat == "patched":
        sys.stderr.write("torch-load-compat: torch defaults torch.load(weights_only=True); loading local Argos/stanza model checkpoints with weights_only=False\n")
    req = json.load(sys.stdin)
    lines = req["lines"]
    lang = req["lang"]
    from argostranslate import translate as argos_translate
    installed = {l.code: l for l in argos_translate.get_installed_languages()}
    pkg_translation = installed["en"].get_translation(installed[lang])
    out = []
    for idx, line in enumerate(lines):
        if not line or not str(line).strip():
            out.append(line or "")
            continue
        result = None
        for attempt in range(MAX_ATTEMPTS):
            if attempt > 0:
                # Retries run on a FRESH engine instance: garbles correlate within a
                # process (near-tie beam state), so same-process retry alone is weak.
                pkg_translation.translator = None
            candidate = pkg_translation.translate(line).strip()
            # A translated caption must be one line of display text; normalize any
            # embedded newlines so the SRT block structure cannot be broken.
            candidate = " ".join(candidate.split())
            if not looks_garbled(line, candidate):
                result = candidate
                break
            result = None  # retry: garbles observed to be nondeterministic
            last_rejected = candidate
        if result is None:
            # Diagnostic only (no behavior change): record what the guard rejected.
            sys.stderr.write("GUARD_DIAG " + json.dumps({"lang": lang, "line_index": idx, "source": str(line)[:300], "rejected": str(last_rejected)[:300], "rejected_len": len(str(last_rejected))}, ensure_ascii=False) + "\n")
            json.dump({"error": "persistent garbled/untranslated line after retries",
                       "line_index": idx, "lang": lang}, sys.stderr)
            sys.stderr.write("\n")
            sys.exit(2)
        out.append(result)
    json.dump({"lines": out}, sys.stdout, ensure_ascii=False)

if __name__ == "__main__":
    main()
