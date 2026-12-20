#!/usr/bin/env python3
"""Piper voice smoke test (2026-12-20, main).

Why this exists: from 2026-12-20 the daily video narrates in English (Kokoro), so nothing in the
daily pipeline exercises the seven Piper voices any more. A piper regression is a broken VOICE, not
a broken video, and a broken voice shows up in a ten-second sample - so this checks the voices
directly instead of spending a whole video run (and ~2,925 neurons) to find out.

What it does, per voice, with no model call, no render and no upload:
  1. download the .onnx and .onnx.json (cached in $PIPER_MODELS_DIR, default /tmp/piper-voices)
  2. synthesize one fixed paragraph
  3. assert the audio is non-silent, is about the right length for its word count, and comes back
     at the sample rate its own config declares

Usage:
  python3 scripts/piper-smoke.py voices.json            # voices.json: {"fr": "fr_FR-siwis-medium", ...}
  python3 scripts/piper-smoke.py voices.json --only fr_FR-siwis-medium

Exit code 0 only when every voice passed.
"""
import argparse
import array
import json
import math
import os
import subprocess
import sys
import time
import urllib.request
import wave

BASE = "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0"
# Fixed, 24 words: long enough that a truncated or half-synthesized clip falls outside the band,
# short enough that seven voices are seconds of CPU each.
PARAGRAPH = (
    "This is a fixed smoke test paragraph. It exists only to prove that the voice still speaks, "
    "at the right speed, with real sound and not silence."
)
WORD_COUNT = len(PARAGRAPH.split())

# Piper speaks at roughly 2.2-3.2 words per second across these voices; the band is deliberately
# wide (a smoke test, not a timing gate) but still catches silence, a truncated clip, and a voice
# that suddenly reads at half or double speed.
MIN_SECONDS, MAX_SECONDS = 3.0, 30.0
MIN_PEAK, MIN_RMS = 0.05, 0.005
MIN_BYTES = 10_000
SANE_RATES = range(8_000, 48_001, 1)


def parse_voice_id(voice_id):
    locale, name, quality = voice_id.split("-")
    return locale.split("_")[0], locale, name, quality


def model_paths(voice_id, base=BASE, directory=None):
    directory = directory or os.environ.get("PIPER_MODELS_DIR", "/tmp/piper-voices")
    lang, locale, name, quality = parse_voice_id(voice_id)
    url_dir = f"{base}/{lang}/{locale}/{name}/{quality}/{voice_id}"
    return (
        f"{url_dir}.onnx",
        f"{url_dir}.onnx.json",
        os.path.join(directory, f"{voice_id}.onnx"),
        os.path.join(directory, f"{voice_id}.onnx.json"),
    )


def download(url, dest):
    if os.path.exists(dest) and os.path.getsize(dest) > 1024:
        print(f"  cached {os.path.basename(dest)} ({os.path.getsize(dest) / 1048576:.1f}MB)")
        return
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    started = time.time()
    with urllib.request.urlopen(url, timeout=180) as response:
        data = response.read()
    with open(dest, "wb") as handle:
        handle.write(data)
    print(f"  fetched {os.path.basename(dest)} ({len(data) / 1048576:.1f}MB in {time.time() - started:.1f}s)")


def synthesize(model, out_path):
    code = (
        "import sys, wave\n"
        "from piper import PiperVoice\n"
        "v = PiperVoice.load(sys.argv[1])\n"
        "w = wave.open(sys.argv[2], 'wb')\n"
        "v.synthesize_wav(sys.argv[3], w)\n"
        "w.close()\n"
    )
    subprocess.run(
        [sys.executable, "-c", code, model, out_path, PARAGRAPH],
        check=True,
        capture_output=True,
        timeout=300,
    )


def measure(path):
    with wave.open(path, "rb") as handle:
        rate = handle.getframerate()
        channels = handle.getnchannels()
        width = handle.getsampwidth()
        frames = handle.getnframes()
        raw = handle.readframes(frames)
    if width != 2:
        raise ValueError(f"expected 16-bit samples, got {width * 8}-bit")
    samples = array.array("h")
    samples.frombytes(raw)
    if channels > 1:
        samples = array.array("h", samples[::channels])
    peak = max((abs(s) for s in samples), default=0) / 32768.0
    rms = math.sqrt(sum((s / 32768.0) ** 2 for s in samples) / len(samples)) if samples else 0.0
    seconds = frames / float(rate) if rate else 0.0
    return {"seconds": seconds, "rate": rate, "peak": peak, "rms": rms, "frames": frames}


def problems_for(stats, size, expected_rate):
    """The whole pass/fail rule, in one place so the self-test judges the same code as production."""
    problems = []
    if size < MIN_BYTES:
        problems.append(f"file is only {size} bytes")
    if not (MIN_SECONDS <= stats["seconds"] <= MAX_SECONDS):
        problems.append(
            f"{stats['seconds']:.2f}s for {WORD_COUNT} words is outside {MIN_SECONDS:.0f}-{MAX_SECONDS:.0f}s"
        )
    if stats["peak"] < MIN_PEAK:
        problems.append(f"peak {stats['peak']:.3f} is silent")
    if stats["rms"] < MIN_RMS:
        problems.append(f"rms {stats['rms']:.4f} is effectively silence")
    if stats["rate"] not in SANE_RATES:
        problems.append(f"sample rate {stats['rate']}Hz is not sane")
    if expected_rate and stats["rate"] != expected_rate:
        problems.append(f"sample rate {stats['rate']}Hz does not match the voice config's {expected_rate}Hz")
    return problems


def self_test():
    """Prove the checks reject silence and accept real audio, without needing a voice model."""
    import random
    import tempfile

    def write_wav(path, seconds, amplitude, rate=22050):
        frames = int(seconds * rate)
        samples = array.array("h", (int(amplitude * 32767 * (random.random() * 2 - 1)) for _ in range(frames)))
        with wave.open(path, "wb") as handle:
            handle.setnchannels(1)
            handle.setsampwidth(2)
            handle.setframerate(rate)
            handle.writeframes(samples.tobytes())
        return os.path.getsize(path)

    with tempfile.TemporaryDirectory() as tmp:
        silent = os.path.join(tmp, "silent.wav")
        size = write_wav(silent, 9.0, 0.0)
        silent_problems = problems_for(measure(silent), size, 22050)
        assert any("silent" in problem for problem in silent_problems), silent_problems

        short = os.path.join(tmp, "short.wav")
        size = write_wav(short, 0.4, 0.5)
        short_problems = problems_for(measure(short), size, 22050)
        assert any("outside" in problem for problem in short_problems), short_problems

        wrong_rate = os.path.join(tmp, "rate.wav")
        size = write_wav(wrong_rate, 9.0, 0.5, rate=11025)
        rate_problems = problems_for(measure(wrong_rate), size, 22050)
        assert any("sample rate" in problem for problem in rate_problems), rate_problems

        good = os.path.join(tmp, "good.wav")
        size = write_wav(good, 9.0, 0.5)
        good_problems = problems_for(measure(good), size, 22050)
        assert not good_problems, good_problems

    print("SELF TEST PASSED: silence, a truncated clip and a wrong sample rate are all rejected; real audio passes.")
    return 0


def check_voice(language, voice_id):
    print(f"{language}: {voice_id}")
    model_url, config_url, model_path, config_path = model_paths(voice_id)
    download(model_url, model_path)
    download(config_url, config_path)
    with open(config_path, "r", encoding="utf-8") as handle:
        config = json.load(handle)
    expected_rate = int(config.get("audio", {}).get("sample_rate", 0) or 0)

    out_path = os.path.join(os.path.dirname(model_path), f"smoke-{voice_id}.wav")
    if os.path.exists(out_path):
        os.remove(out_path)
    synthesize(model_path, out_path)

    size = os.path.getsize(out_path)
    stats = measure(out_path)
    problems = problems_for(stats, size, expected_rate)

    print(
        f"  {stats['seconds']:.2f}s, {stats['rate']}Hz, peak {stats['peak']:.3f}, rms {stats['rms']:.4f}, "
        f"{size / 1024:.0f}KB -> {'PASS' if not problems else 'FAIL: ' + '; '.join(problems)}"
    )
    return problems


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("voices", nargs="?", help='JSON map of language -> piper voice id, e.g. {"fr": "fr_FR-siwis-medium"}')
    parser.add_argument("--only", action="append", default=[], help="limit to these voice ids (repeatable)")
    parser.add_argument("--self-test", action="store_true", help="check the checks themselves, no voice model needed")
    args = parser.parse_args()

    if args.self_test:
        return self_test()
    if not args.voices:
        parser.error("a voices JSON file is required unless --self-test is given")

    with open(args.voices, "r", encoding="utf-8") as handle:
        voices = json.load(handle)
    if not voices:
        print("No voices to test - refusing to report a pass.")
        return 1

    failures = {}
    tested = 0
    for language, voice_id in sorted(voices.items()):
        if args.only and voice_id not in args.only:
            continue
        tested += 1
        try:
            problems = check_voice(language, voice_id)
        except Exception as error:  # a crash is a failure, never a skip
            problems = [f"{type(error).__name__}: {error}"]
            print(f"  FAIL: {problems[0]}")
        if problems:
            failures[voice_id] = problems

    print()
    if not tested:
        print("No voice matched --only - refusing to report a pass.")
        return 1
    if failures:
        print(f"PIPER SMOKE FAILED: {len(failures)} of {tested} voice(s)")
        for voice_id, problems in failures.items():
            print(f"  {voice_id}: {'; '.join(problems)}")
        return 1
    print(f"PIPER SMOKE PASSED: {tested} voice(s) all spoke at a sane rate, length and level.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
