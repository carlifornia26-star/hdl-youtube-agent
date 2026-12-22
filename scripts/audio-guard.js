// Refuse degenerate narration audio before it can reach a rendered scene (main, 2026-12-22).
//
// Why this exists: the voice measurement job produced peak 1.06e10 audio for af_nicole, four times in
// one run and twice across two runs, deterministically, through the pipeline's own synthesizeVoice
// wrapper. voice.js already guards the samples it gets back from Kokoro, but a check at that one point
// only covers that one path: a corrupted file that reaches the scene builder from anywhere else - a
// fallback voice, a cached file, a re-used path - would be assembled and published. A run that fails
// on bad audio costs one night; a video published with a burst of digital noise costs the channel.
//
// The check is on the FILE, not on the numbers in memory: ffmpeg decodes it and reports the peak, so
// it catches a bad encode as well as a bad buffer. Valid speech sits within about +/-1 full scale, so
// anything peaking above 4x full scale is refused. Fail loudly, name the voice and the scene, and let
// the caller decide whether to retry or abort - this function never silently substitutes.
import { execFile } from "node:child_process";

export const MAX_PEAK_DB = 12; // 4x full scale, matching voice.js's TTS_SAMPLE_HARD_LIMIT

// Parse ffmpeg's volumedetect output. Split out so the parsing is testable without ffmpeg.
export function parsePeakDb(stderr) {
  const m = /max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/.exec(String(stderr || ""));
  if (!m) return null;
  return Number(m[1]);
}

export function peakIsSane(peakDb) {
  return Number.isFinite(peakDb) && peakDb <= MAX_PEAK_DB;
}

// Throws when the file's peak is beyond the sane range, or when it cannot be measured at all: an
// unmeasurable narration file is not evidence of good audio.
export async function assertSaneAudioFile(filePath, { label = "", voice = null, scene = null } = {}) {
  const where = [label, voice ? `voice=${voice}` : null, scene !== null ? `scene=${scene}` : null].filter(Boolean).join(" ");
  const stderr = await new Promise((resolve, reject) => {
    execFile(
      "ffmpeg",
      ["-hide_banner", "-nostats", "-i", filePath, "-af", "volumedetect", "-f", "null", "-"],
      { maxBuffer: 8 * 1024 * 1024 },
      (err, _stdout, errOut) => {
        // volumedetect writes its report to stderr; ffmpeg exits 0 for a decode it completed.
        if (err && !/max_volume/.test(String(errOut || ""))) reject(err);
        else resolve(String(errOut || ""));
      }
    );
  });
  const peakDb = parsePeakDb(stderr);
  if (peakDb === null) {
    throw new Error(`Audio guard: could not measure the peak of ${filePath} (${where || "unlabelled"}) - refusing to assemble unverified narration.`);
  }
  if (!peakIsSane(peakDb)) {
    throw new Error(
      `Audio guard: ${filePath} peaks at ${peakDb} dB (limit ${MAX_PEAK_DB} dB, about 4x full scale) - ` +
        `degenerate narration refused before assembly (${where || "unlabelled"}).`
    );
  }
  return { peakDb };
}
