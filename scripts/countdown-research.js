// Research for the channel-3 series-countdown pipeline (owner instruction 2026-12-09:
// "it should always be up to date and do research"). Every run fetches CURRENT public
// data - nothing is baked in:
//   1. Wikipedia "2026 in television" (and last year's page for late-year carryover) via
//      the public MediaWiki API: candidate series titles that premiered this year.
//   2. TVMaze (https://api.tvmaze.com, free, no key, no auth): verifies each candidate is a
//      real show and enriches it with rating, genres, network/streamer, premiered date,
//      status and an official summary.
// Only verified, enriched candidates leave this module - the script generator never sees an
// unverified title, so the video can't rank a show that doesn't exist.
import fetch from "node-fetch";

const WIKI_API = "https://en.wikipedia.org/w/api.php";
const TVMAZE = "https://api.tvmaze.com";
const USER_AGENT = "hdl-youtube-agent/series-countdown (GitHub Actions; contact via repo)";

async function getJson(url, label) {
  const res = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
  if (!res.ok) throw new Error(`${label} failed: HTTP ${res.status} for ${url}`);
  return res.json();
}

// Strip HTML tags from TVMaze summaries.
function stripHtml(html) {
  return String(html || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

// Pull candidate series titles out of a Wikipedia "YYYY in television" wikitext page.
// Series names live in tables as wikilinks: [[Series Name]], [[Series Name (TV series)]],
// [[Series Name|Display Text]]. We take every linked title that is not obviously a
// network/person/award article and let TVMaze verification do the real filtering.
function extractWikiCandidates(wikitext) {
  const titles = new Set();
  const linkRe = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g;
  let m;
  while ((m = linkRe.exec(wikitext)) !== null) {
    const raw = m[1].trim();
    if (/^(file|image|category|wikipedia|template|help|draft|user|portal):/i.test(raw)) continue;
    if (/\b(network|channel|company|list of|awards?|emmy|globe|festival|streaming service)\b/i.test(raw)) continue;
    // Drop the disambiguation suffix: "Severance (TV series)" -> "Severance".
    const title = raw.replace(/\s*\((TV|television|miniseries|TV series|American TV|British TV|202\d)[^)]*\)\s*$/i, "").trim();
    if (title.length < 2 || title.length > 80) continue;
    titles.add(title);
  }
  return [...titles];
}

async function fetchWikipediaCandidates(year) {
  // "YYYY in television" is only a disambiguation page; the real series tables live on the
  // country pages. American covers the big streaming originals, British and South Korean add
  // the international hits a global countdown audience expects.
  const pages = [`${year} in American television`, `${year} in British television`, `${year} in South Korean television`];
  const counts = new Map(); // title -> link frequency across all pages
  for (const page of pages) {
    const url = `${WIKI_API}?action=parse&page=${encodeURIComponent(page)}&prop=wikitext&format=json&redirects=1`;
    const data = await getJson(url, `Wikipedia ${page}`);
    const wikitext = data?.parse?.wikitext?.["*"];
    if (!wikitext) {
      console.warn(`Wikipedia page "${page}" returned no wikitext - skipping it.`);
      continue;
    }
    for (const t of extractWikiCandidates(wikitext)) counts.set(t, (counts.get(t) || 0) + 1);
  }
  return counts;
}

// TVMaze singlesearch: exact-title match after normalization (case/punctuation and a "The"
// prefix don't matter; a merely-overlapping name like "Paramount" does NOT match). Returns
// null when the show is unknown or is a different thing. Paced to stay under TVMaze's rate
// limit, with one backoff retry on 429.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function verifyShow(title) {
  const url = `${TVMAZE}/singlesearch/shows?q=${encodeURIComponent(title)}`;
  let data = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
      if (res.status === 404) return null;
      if (res.status === 429 && attempt === 1) {
        await sleep(2500);
        continue;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      data = await res.json();
      break;
    } catch (e) {
      console.warn(`TVMaze lookup failed for "${title}": ${e.message}`);
      return null;
    }
  }
  await sleep(150); // stay well under the public API's rate limit
  if (!data?.name) return null;
  if (/podcast/i.test(data.name)) return null;
  const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const a = norm(title), b = norm(data.name);
  const match = a === b || a === `the ${b}` || b === `the ${a}`;
  if (!match) return null;
  return {
    name: data.name,
    premiered: data.premiered || null,
    year: data.premiered ? Number(String(data.premiered).slice(0, 4)) : null,
    rating: data.rating?.average ?? null,
    genres: data.genres || [],
    network: data.network?.name || data.webChannel?.name || null,
    status: data.status || null,
    summary: stripHtml(data.summary).slice(0, 600),
    url: data.officialSite || data.url || null,
  };
}

// Fetch and verify the current candidate pool. `year` defaults to the current year.
// Selection: series linked on many tables (debuts, schedules, awards, endings) are the
// notable ones, so most lookups go to the highest-frequency candidates; a day-seeded random
// slice adds variety so consecutive days don't always verify the exact same shows. Bounded
// by MAX_LOOKUPS so a noisy Wikipedia table can't fan out into hundreds of API calls.
const MAX_LOOKUPS = 120;
export async function researchSeries({ year = new Date().getUTCFullYear() } = {}) {
  const counts = await fetchWikipediaCandidates(year);
  console.log(`Research: ${counts.size} raw candidates from Wikipedia (${year} country pages).`);

  const byFrequency = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([t]) => t);
  const seed = Number(new Date().toISOString().slice(0, 10).replace(/-/g, ""));
  const jittered = [...counts.keys()].sort((a, b) => ((a.charCodeAt(0) * 31 + a.length + seed) % 97) - ((b.charCodeAt(0) * 31 + b.length + seed) % 97));
  const lookupQueue = [...new Set([...byFrequency.slice(0, 70), ...jittered.slice(0, 50)])].slice(0, MAX_LOOKUPS);

  const verified = [];
  for (const title of lookupQueue) {
    const show = await verifyShow(title);
    if (!show) continue;
    // Keep series that premiered this year or last year (a "best of 2026" countdown in
    // January is mostly late-2025 shows), and anything still running that Wikipedia's
    // current-year page listed (returning seasons).
    if (show.year && show.year >= year - 1) {
      verified.push(show);
    }
  }
  console.log(`Research: ${verified.length} verified series after TVMaze checks (${lookupQueue.length} lookups).`);
  // Data-driven pre-ranking: rated shows first (rating desc), unrated last. The LLM does the
  // final editorial ordering inside the countdown, but it only ever sees this verified pool.
  verified.sort((a, b) => (b.rating ?? -1) - (a.rating ?? -1));
  return verified;
}

// Direct import test hook.
if (process.argv[1] && process.argv[1].endsWith("countdown-research.js") && process.argv[2] === "--selftest") {
  const sample = `| [[The Pitt (TV series)|The Pitt]] || [[Max (streaming service)|Max]]
| [[File:x.jpg|thumb]] || [[2026 Emmy Awards]]`;
  const got = extractWikiCandidates(sample);
  console.log(JSON.stringify(got));
}
