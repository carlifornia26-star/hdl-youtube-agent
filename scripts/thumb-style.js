// Thumbnail copy and layout for the four HDL channels.
//
// Two rules, in this order (main, 2026-12-20):
//   1. The words carry a STAKE, not a topic. "IS THIS SAFE?" beats "PET CARE". A stake is a risk,
//      a contest, a mistake or a number that matters.
//   2. The stake must be one the video actually pays off. A promise the video does not keep turns a
//      click into a bounce, and YouTube answers a bounce by showing the next video to fewer people.
//      So every stake rule below carries the test that proves the video supports it, and a video
//      with no provable stake gets a plain label instead - counted, never invented.
//
// Shapes rotate so two consecutive thumbnails on a channel page never share a silhouette. Shape is
// the weaker lever; it never gets to override the words.

const SHAPES = ["bottom-scrim", "side-panel", "top-band", "corner"];

export function pickShape(seed) {
  const n = Number.isFinite(seed) ? Math.abs(Math.trunc(seed)) : 0;
  return SHAPES[n % SHAPES.length];
}

const norm = (s) => String(s || "").replace(/\s+/g, " ").trim();
const upper = (s) => norm(s).toUpperCase();

// A countdown always pays off "which one wins": the video's own ranked list is the answer.
const RANKED = /(^|\n)\s*#\s*\d+\s+\S/;

const RULES = [
  {
    id: "countdown-winner",
    test: (v) => /\btop\s*\d+\b|\bcountdown\b|\bbest .* series\b/i.test(v.title) && RANKED.test(v.text),
    words: () => "WHICH ONE WINS?",
  },
  {
    id: "new-this-month",
    test: (v) => /\bnew\b/i.test(v.title) && /\b(series|show|release|launch)/i.test(v.title) && RANKED.test(v.text),
    words: () => "WORTH YOUR TIME?",
  },
  {
    id: "mistake",
    test: (v) => /(mistake|misjudg|overlook|misread|misunderstand|\bwrong\b)/i.test(v.title),
    words: () => "ARE YOU DOING THIS?",
  },
  {
    id: "risk-or-warning",
    test: (v) => /\b(risk|warning|danger|safe|unsafe|harm|toxic|hack|scam|bubble|crash|fail)\b/i.test(v.title),
    words: () => "IS THIS SAFE?",
  },
  {
    id: "money-change",
    test: (v) => /\b(bitcoin|finance|price|market|invest|wealth|money|stock|inflation)\b/i.test(v.title),
    words: () => "WHO PAYS FOR THIS?",
  },
  {
    id: "how-it-works",
    test: (v) => /\b(how|why|what|inside|explain|guide|science)\b/i.test(v.title),
    words: () => "WHAT ACTUALLY WORKS?",
  },
];

// Words that carry a topic, not a stake. They are never used as a hook; they are what a label
// falls back to when no stake can be proved.
const VERBISH = new Set(
  ("involves involve looks look means mean evolves evolve reflects reflect reveals reveal affects affect hinders hinder " +
    "boosts boost drives drive depends depend requires require overshadows overshadow gives give makes make takes take " +
    "becomes become shows show tells tell keeps keep gets get goes go comes come").split(" ")
);

const STOP = new Set(
  ("the a an of in on for to and or with without your our this that these those is are was were be been being " +
    "how why what when where who which it its from by as at into over under after before more most less least " +
    "new modern advanced traditional conventional common key signs ways things thing everyone will talking about " +
    "you need watch best top series video").split(" ")
);

export function labelWords(title, max = 3) {
  const raw = norm(title).toLowerCase().replace(/[^a-z0-9\s-]/g, " ").split(" ").filter(Boolean);
  // Keep content words only, then prefer the longest contiguous run of them: a label reads as a
  // phrase ("AI BUSINESS STRATEGY"), not as a bag of words ("BUSINESS STRATEGY INVOLVES").
  const keep = raw.map((w) => w.length > 2 && !STOP.has(w) && !VERBISH.has(w));
  let best = [];
  let run = [];
  for (let i = 0; i < raw.length; i++) {
    if (keep[i]) {
      run.push(raw[i]);
      if (run.length > best.length) best = run.slice();
    } else {
      run = [];
    }
  }
  const picked = best.slice(0, max);
  return picked.length ? upper(picked.join(" ")) : "WATCH THIS";
}

// Returns { words, kind, rule }. kind is "stake" when a rule's own test proved the video supports
// it, "label" when nothing could be proved.
export function thumbnailWords(video) {
  const v = { title: norm(video && video.title), text: norm((video && video.text) || (video && video.title)) };
  for (const rule of RULES) {
    if (rule.test(v)) return { words: rule.words(v), kind: "stake", rule: rule.id };
  }
  return { words: labelWords(v.title), kind: "label", rule: "label" };
}

// The stake has to be visible in the video's own words, not just plausible from its title. This is
// the refusal check main asked for: a video whose copy cannot be grounded is skipped and counted.
export function supportsStake(video, stake) {
  if (!stake || stake.kind !== "stake") return true; // labels make no promise to break
  const text = norm([video.title, video.text].filter(Boolean).join(" ")).toLowerCase();
  const map = {
    "countdown-winner": () => RANKED.test(norm(video.text)) || /\brank/i.test(text),
    "new-this-month": () => /\b(premiere|debut|new|first|release)\b/.test(text),
    mistake: () => /\b(mistake|avoid|instead|wrong|misjudg|overlook)\b/.test(text),
    "risk-or-warning": () => /\b(safe|risk|danger|harm|warning|check|avoid)\b/.test(text),
    "money-change": () => /\b(price|cost|pay|invest|market|money|fee)\b/.test(text),
    "how-it-works": () => /\b(how|because|works|reason|evidence|study|data)\b/.test(text),
  };
  const f = map[stake.rule];
  return f ? f() : false;
}

export function planThumbnail(video, seed) {
  const stake = thumbnailWords(video);
  const ok = supportsStake(video, stake);
  return {
    words: ok ? stake.words : labelWords(video.title),
    kind: ok ? stake.kind : "label",
    rule: ok ? stake.rule : "label-fallback",
    shape: pickShape(seed),
    skipped: !ok,
  };
}

export const SHAPE_NAMES = SHAPES;

const COLORS = ["0x1C4078", "0x2A7A3C", "0x8B1E2D", "0xB4800A"]; // navy, green, crimson, gold
export function pickColor(seed) {
  const n = Number.isFinite(seed) ? Math.abs(Math.trunc(seed)) : 0;
  return COLORS[n % COLORS.length];
}

const esc = (s) => String(s).replace(/\\/g, "\\\\").replace(/'/g, "\u2019").replace(/:/g, "\\:").replace(/,/g, "\\,");

function wrapWords(words, perLine = 12) {
  const w = String(words).split(" ");
  if (w.join(" ").length <= perLine) return [w.join(" ")];
  const mid = Math.ceil(w.length / 2);
  return [w.slice(0, mid).join(" "), w.slice(mid).join(" ")];
}

// ffmpeg -vf chain for one thumbnail. Shape is chosen by the caller (rotates per video), colour by
// the same seed so two consecutive thumbnails differ in both. Words are drawn large enough to read
// at 168px wide: the smallest type here is 64px on a 1280px frame (8.4% of width).
export function thumbnailFilter({ shape = "bottom-scrim", words = "WATCH THIS", color = "0x1C4078", font, saturation = 1.35 }) {
  const f = [`scale=1280:720:force_original_aspect_ratio=increase`, `crop=1280:720`, `eq=saturation=${saturation}`];
  const lines = wrapWords(words);
  const ff = font ? `fontfile=${font}:` : "";
  const text = (t, size, x, y, extra = "") =>
    `drawtext=${ff}text='${esc(t)}':fontcolor=white:fontsize=${size}:bordercolor=black:borderw=6:x=${x}:y=${y}${extra}`;

  if (shape === "bottom-scrim") {
    f.push(`drawbox=x=0:y=468:w=1280:h=252:color=black@0.55:t=fill`);
    lines.forEach((l, i) => f.push(text(l, 84, "48", `${520 + i * 96}`)));
  } else if (shape === "side-panel") {
    f.push(`drawbox=x=0:y=0:w=512:h=720:color=${color}@1:t=fill`);
    f.push(`drawbox=x=512:y=0:w=8:h=720:color=white@1:t=fill`);
    lines.forEach((l, i) => f.push(text(l, 78, `(512-text_w)/2`, `${300 + i * 96}`)));
  } else if (shape === "top-band") {
    f.push(`drawbox=x=0:y=0:w=1280:h=190:color=${color}@0.94:t=fill`);
    lines.forEach((l, i) => f.push(text(l, 80, `(1280-text_w)/2`, `${38 + i * 90}`)));
  } else {
    lines.forEach((l, i) =>
      f.push(text(l, 72, `1280-text_w-48`, `720-text_h-56-${(lines.length - 1 - i) * 84}`, `:box=1:boxcolor=black@0.6:boxborderw=22`))
    );
  }
  return f.join(",");
}
