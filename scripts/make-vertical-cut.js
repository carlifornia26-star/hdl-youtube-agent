// Vertical cut of a landscape master, for a Short beside a long video.
//
// Why this exists (main, 2026-12-24): channel 3 has published long videos with no Short beside
// them since 9 December, while the other three channels get one daily. The countdown master is
// 1920x1080 and the first ~55 seconds carry the hook and the first reveal, which is the part worth
// cutting.
//
// It never crops the sides off. A countdown frame is text-heavy and a centre crop to 9:16 would
// cut the words; instead the whole frame is scaled to 1080 wide and laid over a blurred, filled
// copy of itself. The output is 1080x1920 at 60 fps, which is the owner's standing rule for
// anything published, Shorts included.
//
// It is deliberately a pure function of two paths: no upload, no manifest, no channel. The caller
// decides what to do with the file, and a failure here is the caller's to treat as non-fatal.
import { spawn } from "node:child_process";

function run(cmd, args, timeoutMs = 0) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let timer = null;
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        // A time budget lets the Short fail alone (main, 2026-12-24): the long video is already
        // scheduled by the time this runs, so a slow cut must not hold the job open.
        try { child.kill("SIGKILL"); } catch { /* already gone */ }
        reject(new Error(`${cmd} exceeded its ${Math.round(timeoutMs / 1000)}s budget and was killed`));
      }, timeoutMs);
    }
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { out += d.toString(); });
    child.stderr.on("data", (d) => { err += d.toString(); });
    child.on("error", (e) => { if (timer) clearTimeout(timer); reject(e); });
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error(`${cmd} exited ${code}: ${err.slice(-800)}`));
    });
  });
}

export async function probe(file) {
  const out = await run("ffprobe", [
    "-v", "error", "-print_format", "json",
    "-show_streams", "-show_format", file,
  ]);
  const data = JSON.parse(out);
  const video = (data.streams || []).find((s) => s.codec_type === "video") || null;
  return {
    duration: Number(data.format?.duration || 0),
    width: video?.width || 0,
    height: video?.height || 0,
    fps: video?.r_frame_rate || "",
  };
}

export async function makeVerticalCut({ input, output, seconds = 55, start = 0, timeoutMs = 8 * 60_000, log = console.log }) {
  if (!input || !output) throw new Error("makeVerticalCut needs an input and an output path");
  const src = await probe(input);
  if (!src.duration) throw new Error(`cannot read a duration from ${input}`);
  const take = Math.min(seconds, Math.max(1, Math.floor(src.duration)));
  if (take < 5) throw new Error(`master is only ${src.duration.toFixed(1)}s - too short to cut a Short from`);

  log(`Vertical cut: ${take}s from ${input} (${src.width}x${src.height}, ${src.duration.toFixed(1)}s master)`);

  const filter = [
    "[0:v]split=2[bg][fg]",
    "[bg]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,gblur=sigma=28[bgb]",
    "[fg]scale=1080:-2[fgs]",
    "[bgb][fgs]overlay=(W-w)/2:(H-h)/2,fps=60,format=yuv420p[v]",
  ].join(";");

  await run("ffmpeg", [
    "-y", "-hide_banner", "-loglevel", "error",
    "-ss", String(start),
    "-t", String(take),
    "-i", input,
    "-filter_complex", filter,
    "-map", "[v]", "-map", "0:a?",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-profile:v", "high", "-level", "4.2",
    "-c:a", "aac", "-b:a", "128k", "-ar", "48000",
    "-movflags", "+faststart",
    output,
  ], timeoutMs);

  const out = await probe(output);
  const problems = [];
  if (out.width !== 1080 || out.height !== 1920) problems.push(`is ${out.width}x${out.height}, not 1080x1920`);
  // r_frame_rate arrives as "60/1". Anything under 59.5 fps breaks the owner's 1080p60 rule.
  const [fpsNum, fpsDen] = String(out.fps).split("/");
  const fps = Number(fpsNum) / (Number(fpsDen) || 1);
  if (!(fps >= 59.5)) problems.push(`is ${out.fps} fps, not 60`);
  if (out.duration < take - 1.5) problems.push(`is ${out.duration.toFixed(1)}s against ${take}s requested`);
  if (problems.length) throw new Error(`vertical cut failed its own check: ${problems.join("; ")}`);

  log(`Vertical cut ready: ${output} (${out.width}x${out.height}, ${out.fps} fps, ${out.duration.toFixed(1)}s)`);
  return { path: output, seconds: out.duration, width: out.width, height: out.height, fps: out.fps };
}

// CLI: node scripts/make-vertical-cut.js <input> <output> [seconds]
if (import.meta.url === `file://${process.argv[1]}`) {
  const [input, output, seconds] = process.argv.slice(2);
  makeVerticalCut({ input, output, seconds: seconds ? Number(seconds) : 55 })
    .then((r) => console.log(JSON.stringify(r)))
    .catch((e) => { console.error("make-vertical-cut failed:", e.message); process.exit(1); });
}
