import fetch from "node-fetch";
import fs from "node:fs/promises";
import { assertVideoQuality, renderNeutralSceneClip } from "./render.js";

const PEXELS_BASE = process.env.PEXELS_API_BASE_URL || "https://api.pexels.com";

// Pexels search returns a stable ranking for a given query, so re-asking the same phrase for every
// scene that happens to share it burns quota to get an identical answer. Cache the usable candidate
// list per (orientation, query) for the whole run, including "this query has nothing usable", so a
// dead phrase is asked once per run instead of once per scene. A run that shares one subject across
// 34 scenes used to make ~178 searches; the cache is what stops the quota being the binding limit.
const searchCache = new Map();

export function resetStockSearchCacheForTests() {
  searchCache.clear();
}

export function stockSearchCacheKey(keyword, orientation = "landscape") {
  return `${orientation}|${String(keyword || "").trim().toLowerCase().replace(/\s+/g, " ")}`;
}

// 429 means the account's request window is spent. Waiting seconds does not clear that; the wait has
// to be long enough to cross into the next window. The ladder is minutes, not the seconds the old
// code used, and it honours Retry-After when Pexels sends one. Tests shorten it via
// PEXELS_RETRY_WAITS_MS because the real ladder would make an offline test take minutes.
const DEFAULT_RETRY_WAITS_MS = [15000, 45000, 90000, 180000];
function retryWaitsMs() {
  const raw = process.env.PEXELS_RETRY_WAITS_MS;
  if (!raw) return DEFAULT_RETRY_WAITS_MS;
  const parsed = raw.split(",").map((n) => Number(n.trim())).filter((n) => Number.isFinite(n) && n >= 0);
  return parsed.length ? parsed : DEFAULT_RETRY_WAITS_MS;
}

export function stockRetryWaitMs(attempt, retryAfterHeader) {
  const waits = retryWaitsMs();
  const retryAfter = Number(retryAfterHeader);
  if (Number.isFinite(retryAfter) && retryAfter > 0) return Math.min(300000, retryAfter * 1000);
  return waits[Math.min(attempt - 1, waits.length - 1)];
}

export function isPexelsRateLimitError(error) {
  return Boolean(error && error.pexelsRateLimited === true);
}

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
  const [minWidth, minHeight] = orientation === "vertical" ? [1080,1920] : [1920,1080];
  const eligibleFiles = (v) => (v.video_files || []).filter((f) => f.file_type === "video/mp4" && f.width >= minWidth && f.height >= minHeight && (Number(f.fps ?? v.fps) >= 60 || Math.abs(Number(f.fps ?? v.fps)-60000/1001) < 0.00001)).sort((a,b) => a.width*a.height-b.width*b.height);
  const cacheKey = stockSearchCacheKey(keyword, orientation);
  let results = searchCache.get(cacheKey);
  if (!results) {
    const url = `${PEXELS_BASE}/videos/search?query=${encodeURIComponent(keyword)}&orientation=${orientation === "vertical" ? "portrait" : "landscape"}&size=large&per_page=80`;
    const maxAttempts = retryWaitsMs().length + 1;
    let res;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      res = await fetch(url, { headers: { Authorization: process.env.PEXELS_API_KEY } });
      if (res.ok) break;
      // Transient upstream failures must not kill the whole day's upload on first sight.
      // Permanent auth/config errors still fail immediately rather than burning the quota.
      if (![429, 500, 502, 503, 504].includes(res.status) || attempt === maxAttempts) {
        const err = new Error(`Pexels search failed: ${res.status} after ${attempt} attempt(s)`);
        if (res.status === 429) err.pexelsRateLimited = true;
        throw err;
      }
      const waitMs = stockRetryWaitMs(attempt, res.headers.get("retry-after"));
      console.warn(`Pexels search ${res.status} for scene keyword, retry ${attempt}/${maxAttempts - 1} in ${waitMs}ms`);
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
    const data = await res.json();
    results = (data.videos || []).filter((v) => eligibleFiles(v).length);
    searchCache.set(cacheKey, results);
  }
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


// Last resort when no footage about this video's own subject exists at native 1080p60.
//
// It used to be generic scenery ("ocean waves", "forest path", ...). That is wrong for whole
// categories of subject: water is fine under a wellness book and wrong under a Bitcoin one, where
// it reads as filler to anyone watching. An unrelated specific scene cannot be made correct, so the
// last resort is now a NEUTRAL treatment that cannot contradict the topic: a plain typographic card
// carrying the scene's own phrase on a dark gradient, rendered locally (no stock, no network).
// Subjects that do have matching footage are untouched - this only runs after every subject query
// has already come back empty.
function isStockAvailabilityError(error) {
  return /No native .* Pexels footage|No measured native60 stock candidate/.test(error.message);
}

async function renderNeutralFallback(keyword, outPath, opts, extra = {}) {
  const render = opts.renderNeutralClip || renderNeutralSceneClip;
  const text = String(opts.neutralText || keyword || "").trim();
  console.warn(JSON.stringify({ neutralFallbackClip: true, failedQuery: keyword, ...extra }));
  await render({ text, outPath, variant: opts.index || 0, orientation: opts.orientation || "landscape", label: opts.neutralLabel || "HDL GROUP" });
  return { outPath, id: `neutral-${opts.index || 0}`, neutral: true };
}

export async function fetchStockClip(keyword, outPath, opts = {}) {
  try {
    return await fetchStockClipForQuery(keyword, outPath, opts);
  } catch (error) {
    // A spent request window is not a reason to lose a day's upload: the scene gets the neutral
    // card and the run carries on. Auth/config errors (401/403) still fail loudly.
    if (isPexelsRateLimitError(error)) return renderNeutralFallback(keyword, outPath, opts, { rateLimited: true, reason: error.message });
    if (!isStockAvailabilityError(error)) throw error;
    let lastError = error;
    // Relevance beats motion (2026-12-09, main): before ANY neutral card, try every query that is
    // still about this video's own subject (the book's whole stockKeywords list plus its angle),
    // each with the same native 1080p60 gate. Only when none of them has usable footage does the
    // neutral card below run, so the day's upload still never aborts over stock.
    const subjectQueries = [...new Set((opts.subjectKeywords || []).map((q) => String(q || "").trim()).filter(Boolean))]
      .filter((q) => q !== keyword);
    for (const query of subjectQueries) {
      console.warn(JSON.stringify({subjectStockSearch:true,failedQuery:keyword,nextQuery:query,qualityUnchanged:true}));
      try {
        return await fetchStockClipForQuery(query, outPath, { ...opts, fallbackKeywords: [] });
      } catch (retryError) {
        if (isPexelsRateLimitError(retryError)) return renderNeutralFallback(keyword, outPath, opts, { rateLimited: true, reason: retryError.message, atQuery: query });
        if (!isStockAvailabilityError(retryError)) throw retryError;
        lastError = retryError;
      }
    }
    // Every query about this video's own subject came back empty at native 1080p60. Before this
    // change the next step was generic scenery, which is how a Bitcoin video ended up on ocean
    // waves. Neutral card instead - it cannot be wrong for the topic.
    try {
      return await renderNeutralFallback(keyword, outPath, opts, { reason: lastError.message, subjectQueriesTried: subjectQueries.length });
    } catch (renderError) {
      throw new Error(`No native stock footage for ${keyword}, and the neutral fallback clip failed: ${renderError.message} (${lastError.message})`);
    }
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
