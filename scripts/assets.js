import fetch from "node-fetch";
import fs from "node:fs/promises";
import { assertVideoQuality } from "./render.js";

// Pexels license permits commercial use, including monetized YouTube videos, without attribution
// (attribution appreciated but not required) — https://www.pexels.com/license/
//
// per_page=80 (Pexels' max) instead of 15: a fixed query against Pexels' search returns a
// STABLE ranking, so with only 15 candidates and a deterministic `index % results.length` pick,
// the same keyword resolved to the exact same top clip on every single day a book came back
// around in the rotation — this is the "every AGE ONE video reuses the same familiar scenes"
// bug. A bigger pool plus `avoidIds` (recently-used Pexels video IDs, persisted across runs via
// scene-history.js) means a repeat keyword only lands on a clip actually not used recently,
// instead of deterministically re-picking the same one.
//
// `index` still seeds which candidate is tried first within the (unused, or full if all are
// recently used) pool, so multiple scenes sharing a keyword in the SAME video still tend to land
// on different clips from each other, same as before.
async function fetchStockClipForQuery(keyword, outPath, { index = 0, avoidIds = new Set(), orientation = "landscape", fallbackKeywords = [] } = {}) {
  const url = `https://api.pexels.com/videos/search?query=${encodeURIComponent(keyword)}&orientation=${orientation === "vertical" ? "portrait" : "landscape"}&size=large&per_page=80`;
  let res;
  for (let attempt = 1; attempt <= 4; attempt++) {
    res = await fetch(url, { headers: { Authorization: process.env.PEXELS_API_KEY } });
    if (res.ok) break;
    // Transient upstream failures must not kill the whole day's upload on first sight.
    // Permanent auth/config errors still fail immediately rather than burning the quota.
    if (![429, 500, 502, 503, 504].includes(res.status) || attempt === 4) {
      throw new Error(`Pexels search failed: ${res.status} after ${attempt} attempt(s)`);
    }
    const retryAfter = Number(res.headers.get("retry-after"));
    const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
      ? Math.min(30000, retryAfter * 1000) : attempt * 2500;
    console.warn(`Pexels search ${res.status} for scene keyword, retry ${attempt}/3 in ${waitMs}ms`);
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
  const data = await res.json();
  const [minWidth, minHeight] = orientation === "vertical" ? [1080,1920] : [1920,1080];
  const eligibleFiles = (v) => (v.video_files || []).filter((f) => f.file_type === "video/mp4" && f.width >= minWidth && f.height >= minHeight && (Number(f.fps ?? v.fps) >= 60 || Math.abs(Number(f.fps ?? v.fps)-60000/1001) < 0.00001)).sort((a,b) => a.width*a.height-b.width*b.height);
  const results = (data.videos || []).filter((v) => eligibleFiles(v).length);
  if (!results.length && fallbackKeywords.length) {
    const [next, ...rest] = fallbackKeywords.filter((q) => q && q !== keyword);
    if (next) {
      console.warn(JSON.stringify({illustrativeStockSearch:true,originalQuery:keyword,nextQuery:next,qualityUnchanged:true}));
      return fetchStockClipForQuery(next,outPath,{index,avoidIds,orientation,fallbackKeywords:rest});
    }
  }
  if (!results.length) throw new Error(`No native ${minWidth}x${minHeight}@60 Pexels footage for ${keyword}; no low-quality fallback`);
  const unused = results.filter((v) => !avoidIds.has(String(v.id)));
  const pool = unused.length ? unused : results;
  let lastError;
  for (let candidate = 0; candidate < Math.min(5, pool.length); candidate++) {
    const video = pool[(index + candidate) % pool.length];
    const file = eligibleFiles(video)[0];
    try {
      const clip = await fetch(file.link);
      if (!clip.ok) throw new Error(`Stock download failed: ${clip.status}`);
      const buf = Buffer.from(await clip.arrayBuffer());
      await fs.writeFile(outPath, buf);
      await assertVideoQuality(outPath, { source: true, orientation });
      console.log(JSON.stringify({nativeSource: true, pexelsId: video.id, sourceUrl: video.url, width: file.width, height: file.height, fps: file.fps ?? video.fps}));
      return { outPath, id: String(video.id) };
    } catch (error) {
      lastError = error;
      console.warn(JSON.stringify({rejectedStockCandidate:true,pexelsId:video.id,sourceUrl:video.url,attempt:candidate+1,reason:error.message,qualityUnchanged:true}));
    }
  }
  if (fallbackKeywords.length) {
    const [next,...rest]=fallbackKeywords.filter(q=>q && q!==keyword);
    if (next) return fetchStockClipForQuery(next,outPath,{index,avoidIds,orientation,fallbackKeywords:rest});
  }
  throw new Error(`No measured native60 stock candidate survived bounded attempts for ${keyword}: ${lastError?.message}`);
}


// Generic, high-availability B-roll queries used ONLY when the scene-specific keyword and the
// caller-provided fallback chain have all returned nothing usable. The native 1080p60 quality
// gate is unchanged - only the subject becomes generic scenery instead of aborting the day's
// upload. Pexels API/auth errors do NOT trigger this path (see isStockAvailabilityError).
const LAST_RESORT_STOCK_QUERIES = ["ocean waves", "forest path", "mountain landscape", "sunset sky", "calm nature"];

function isStockAvailabilityError(error) {
  return /No native .* Pexels footage|No measured native60 stock candidate/.test(error.message);
}

export async function fetchStockClip(keyword, outPath, opts = {}) {
  try {
    return await fetchStockClipForQuery(keyword, outPath, opts);
  } catch (error) {
    if (!isStockAvailabilityError(error)) throw error;
    let lastError = error;
    // Relevance beats motion (2026-12-09, main): before ANY unrelated scenery, try every query that
    // is still about this video's own subject (the book's whole stockKeywords list plus its angle),
    // each with the same native 1080p60 gate. Only when none of them has usable footage do the
    // generic scenery queries below run, so the day's upload still never aborts over stock.
    const subjectQueries = [...new Set((opts.subjectKeywords || []).map((q) => String(q || "").trim()).filter(Boolean))]
      .filter((q) => q !== keyword);
    for (const query of subjectQueries) {
      console.warn(JSON.stringify({subjectStockSearch:true,failedQuery:keyword,nextQuery:query,qualityUnchanged:true}));
      try {
        return await fetchStockClipForQuery(query, outPath, { ...opts, fallbackKeywords: [] });
      } catch (retryError) {
        if (!isStockAvailabilityError(retryError)) throw retryError;
        lastError = retryError;
      }
    }
    for (const query of LAST_RESORT_STOCK_QUERIES.filter((q) => q !== keyword)) {
      console.warn(JSON.stringify({lastResortStockSearch:true,failedQuery:keyword,nextQuery:query,qualityUnchanged:true,reason:lastError.message}));
      try {
        return await fetchStockClipForQuery(query, outPath, { ...opts, fallbackKeywords: [] });
      } catch (retryError) {
        if (!isStockAvailabilityError(retryError)) throw retryError;
        lastError = retryError;
      }
    }
    throw new Error(`No native stock footage for ${keyword}, including last-resort generic queries: ${lastError.message}`);
  }
}

// Unsplash: free forever, 50 requests/hour on the demo tier — plenty for the ~1 call/day this
// makes. Photos are free for commercial use under the Unsplash License, but the API Guidelines
// separately require (a) crediting the photographer + Unsplash with a link when a photo pulled
// via the API is displayed, and (b) pinging the download-tracking endpoint whenever a photo is
// actually used, not just searched. Both handled here — see unsplashAttributionLine() below,
// appended to the video description the same way music.js's attribution line is.
export async function fetchUnsplashPhoto(keyword, outPath, index = 0) {
  const accessKey = process.env.UNSPLASH_ACCESS_KEY;
  const searchRes = await fetch(
    `https://api.unsplash.com/search/photos?query=${encodeURIComponent(keyword)}&orientation=landscape&per_page=10`,
    { headers: { Authorization: `Client-ID ${accessKey}` } }
  );
  if (!searchRes.ok) throw new Error(`Unsplash search failed: ${searchRes.status}`);
  const data = await searchRes.json();
  const results = data.results || [];
  if (results.length === 0) throw new Error(`No Unsplash results for "${keyword}"`);
  const photo = results[index % results.length];

  const imgRes = await fetch(photo.urls.regular);
  if (!imgRes.ok) throw new Error(`Unsplash image download failed: ${imgRes.status}`);
  const buf = Buffer.from(await imgRes.arrayBuffer());
  await fs.writeFile(outPath, buf);

  // Required by the API Guidelines whenever a photo is actually used — best-effort, a failure
  // here shouldn't fail the run since the image itself already downloaded successfully.
  try {
    await fetch(`${photo.links.download_location}&client_id=${accessKey}`);
  } catch (e) {
    console.warn("Unsplash download-tracking ping failed (non-fatal):", e.message);
  }

  return {
    photoId: photo.id, // lets callers confirm two fetches actually returned different photos
    photographerName: photo.user.name,
    photographerProfileUrl: `${photo.user.links.html}?utm_source=hdl_group&utm_medium=referral`,
  };
}

export function unsplashAttributionLine({ photographerName, photographerProfileUrl }) {
  return `Thumbnail photo by ${photographerName} on Unsplash (${photographerProfileUrl})`;
}
