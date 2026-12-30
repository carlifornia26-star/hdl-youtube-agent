// Backfill thumbnails for a channel's existing videos.
//
// Why this exists (main, 2026-12-20): a channel page where four old thumbnails sit under new ones
// looks worse than where we started, so the whole catalogue moves to the new style at once. The
// style itself is scripts/thumb-style.js: stake words with a refusal check, four rotating shapes.
//
// Safe by design:
//   - dry run by default; nothing is uploaded unless --upload is passed;
//   - a video whose words cannot be grounded is skipped and counted, never given invented drama;
//   - an auth failure stops the channel immediately and is reported, rather than hammering the API;
//   - it never touches a credential.
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { planThumbnail, thumbnailFilter, pickColor } from "./thumb-style.js";
import { fetchUnsplashPhoto } from "./assets.js";
import { uploadThumbnail } from "./youtube.js";

const execFileAsync = promisify(execFile);

const args = process.argv.slice(2);
const arg = (name, dflt = null) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.split("=").slice(1).join("=") : dflt;
};
const flag = (name) => args.includes(`--${name}`);

const MANIFEST = arg("manifest", "videos-manifest-3.json");
const LIMIT = Number(arg("limit", "0")) || 0;
// A folder of generated backgrounds (scripts/image-lane.js), one per book slug. When a slug has one
// it is used instead of a stock photo, because a generated background can carry the book's own
// image where an Unsplash search returns whatever is vaguely on topic. A missing file falls back to
// the stock photo, so a half-filled folder degrades instead of failing.
const BACKGROUND_DIR = arg("background-dir", null);
const UPLOAD = flag("upload");
const INCLUDE_LABELS = flag("include-labels");
// 2026-12-30: a specific broken thumbnail has to be repairable by id. Without this the only scope
// was limit=N, which takes whatever comes first in the manifest - so a repair aimed at one video
// could thumbnail a different one. An id that matches nothing is an error, not an empty run.
const ONLY = arg("only", null);
const CHANNEL = arg("channel", "3");

// A photo query per book/topic, rotated by index so consecutive videos never share a photo.
const QUERIES = {
  "series-countdown": ["cinema seats dark", "television remote dark", "popcorn bowl night", "streaming screen glow"],
  "art-of-joy": ["person smiling outdoors", "calm light window", "friends laughing together"],
  "science-of-feeling-great": ["morning light stretching", "healthy food table", "walking outdoors green"],
  "bitcoin-standard": ["bitcoin coin dark", "stock chart screen", "banknotes macro"],
  "age-one": ["office desk laptop dark", "city skyline night", "server room lights"],
  "pet-friendly": ["dog portrait close", "cat face close", "puppy grass"],
  "youtube-algorithms": ["person laptop night", "camera studio light", "phone screen dark"],
};
const DEFAULT_QUERIES = ["dark moody portrait", "high contrast object", "city night light"];

const FONT_CANDIDATES = [
  "/usr/share/fonts/truetype/quicksand/Quicksand-Bold.ttf",
  "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
];

async function pickFont() {
  for (const f of FONT_CANDIDATES) {
    try {
      await fs.access(f);
      return f;
    } catch {
      /* try next */
    }
  }
  return null;
}

const BACKGROUND_EXTS = [".jpg", ".jpeg", ".png", ".webp"];

// First match wins, in extension order, so a slug with both a png and a jpg is deterministic.
async function findBackground(dir, slug) {
  if (!slug) return null;
  for (const ext of BACKGROUND_EXTS) {
    const candidate = path.join(dir, `${slug}${ext}`);
    try {
      const st = await fs.stat(candidate);
      if (st.isFile() && st.size > 0) return candidate;
    } catch {
      // not there - try the next extension
    }
  }
  return null;
}

async function renderThumbnail({ imagePath, outPath, filter, font }) {
  const vf = font ? filter : filter.replace(/fontfile=[^:]*:/g, "");
  await execFileAsync("ffmpeg", ["-y", "-loglevel", "error", "-i", imagePath, "-vf", vf, "-frames:v", "1", outPath], {
    maxBuffer: 32 * 1024 * 1024,
  });
  const st = await fs.stat(outPath);
  if (st.size > 2 * 1024 * 1024) throw new Error(`thumbnail is ${st.size} bytes, over YouTube's 2MB cap`);
  return outPath;
}

function queryFor(bookSlug, index) {
  const pool = QUERIES[bookSlug] || DEFAULT_QUERIES;
  return pool[index % pool.length];
}

async function main() {
  const raw = JSON.parse(await fs.readFile(MANIFEST, "utf8"));
  const videos = Array.isArray(raw.videos) ? raw.videos : [];
  const selected = ONLY
    ? videos.filter((v) => v.video_id === ONLY || v.short_video_id === ONLY)
    : videos;
  if (ONLY && selected.length === 0) {
    console.error(`No entry in ${MANIFEST} matches --only=${ONLY}`);
    process.exit(1);
  }
  const target = LIMIT > 0 ? selected.slice(0, LIMIT) : selected;
  const font = await pickFont();
  const buildDir = path.resolve("build-thumbs");
  await fs.mkdir(buildDir, { recursive: true });

  const report = { channel: CHANNEL, manifest: MANIFEST, upload: UPLOAD, planned: [], skipped: [], uploaded: [], failed: [] };
  console.log(`Backfill: ${target.length} of ${videos.length} videos from ${MANIFEST} (upload=${UPLOAD}, labels=${INCLUDE_LABELS}${ONLY ? `, only=${ONLY}` : ""})`);

  for (let i = 0; i < target.length; i++) {
    const v = target[i];
    const plan = planThumbnail({ title: v.title, text: v.description || "" }, i);
    const row = { index: i, video_id: v.video_id, title: v.title, ...plan };
    if (plan.skipped && !INCLUDE_LABELS) {
      report.skipped.push(row);
      console.log(`SKIP  ${v.video_id}  ${plan.words}  (${v.title})`);
      continue;
    }
    report.planned.push(row);
    if (!UPLOAD) {
      console.log(`PLAN  ${v.video_id}  [${plan.shape}]  "${plan.words}"  <- ${v.title}`);
      continue;
    }
    try {
      // 2026-12-30: a recovered entry can carry book_slug null - the channel API does not know which
      // book a video was made for. queryFor(null) falls through to DEFAULT_QUERIES, so this would
      // fetch generic stock imagery and paint it onto a book video's thumbnail, which is worse than
      // leaving the thumbnail alone. Skip it and say why.
      if (!v.book_slug) {
        report.skipped.push({ ...row, reason: "no book_slug (recovered entry)" });
        console.log(`SKIP  ${v.video_id}  no book_slug (recovered entry) - not substituting generic imagery`);
        continue;
      }
      const query = queryFor(v.book_slug, i);
      const src = path.join(buildDir, `src-${v.video_id}.jpg`);
      const generated = BACKGROUND_DIR ? await findBackground(BACKGROUND_DIR, v.book_slug) : null;
      let photo = null;
      if (generated) {
        await fs.copyFile(generated, src);
        console.log(`BG    ${v.video_id}  generated background ${generated}`);
      } else {
        if (BACKGROUND_DIR) console.log(`BG    ${v.video_id}  no generated background for "${v.book_slug}", using stock`);
        photo = await fetchUnsplashPhoto(query, src, i % 10);
      }
      const out = path.join(buildDir, `thumb-${v.video_id}.jpg`);
      const filter = thumbnailFilter({ shape: plan.shape, words: plan.words, color: pickColor(i), font });
      await renderThumbnail({ imagePath: src, outPath: out, filter, font });
      await uploadThumbnail({ videoId: v.video_id, imagePath: out });
      report.uploaded.push({ ...row, query, photoId: photo && photo.photoId, file: out });
      console.log(`SET   ${v.video_id}  [${plan.shape}]  "${plan.words}"  <- ${v.title}`);
    } catch (e) {
      const msg = String(e && e.message ? e.message : e);
      report.failed.push({ ...row, error: msg });
      console.error(`FAIL  ${v.video_id}  ${msg}`);
      if (/401|403|invalid_grant|unauthor/i.test(msg)) {
        console.error("Auth failure - stopping this channel rather than retrying. No credential was touched.");
        break;
      }
    }
  }

  const outFile = path.resolve(`thumb-backfill-report-${CHANNEL}.json`);
  await fs.writeFile(outFile, JSON.stringify(report, null, 2) + "\n");
  console.log(
    `\nSummary: planned=${report.planned.length} uploaded=${report.uploaded.length} skipped=${report.skipped.length} failed=${report.failed.length} -> ${outFile}`
  );
  if (report.failed.length) process.exitCode = 1;
}

main().catch((e) => {
  console.error("Backfill crashed:", e && e.stack ? e.stack : e);
  process.exitCode = 1;
});
