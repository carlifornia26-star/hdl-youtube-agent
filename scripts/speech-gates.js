// The four defects that made run 50 unshippable, as checks rather than habits (main, 2026-12-31).
//
// Run 50's transcript read "hash ten" through "hash one", four ISO dates as "2026 to 05 to13", a
// stray "0:00:00" in the outro, and it ended with no card and no hold. Each of those was found by a
// person reading or watching, which is the most expensive way to find them and the least reliable.
// toSpeechText() fixes the first three at the source; these functions are the check that says so on
// the final text, and they can fail.
//
// The outro voice check is the same idea for a different fault: two runs in a row wrote the subscribe
// ask as something the narrator was doing ("We are subscribing now for more countdowns", "I am
// subscribing to this channel for more countdowns"). The prompt now says who the ask is addressed to,
// and this names it when it happens anyway.

const ISO_DATE = /\b\d{4}-\d{2}-\d{2}\b/;
const TIMECODE = /\b\d{1,2}:\d{2}(:\d{2})?\b/;
const HASH = /#/;

// Returns an array of reasons the text is not speakable. Empty means clean. It is applied to the text
// that will be SPOKEN, after toSpeechText has shaped it, so a failure here means the shaping path
// broke rather than that the writer wrote a date.
export function speechDefects(spokenText) {
  const text = String(spokenText ?? "");
  const reasons = [];
  const iso = text.match(ISO_DATE);
  if (iso) reasons.push(`raw ISO date in spoken text: "${iso[0]}"`);
  const tc = text.match(TIMECODE);
  if (tc) reasons.push(`timecode in spoken text: "${tc[0]}"`);
  const hash = text.match(HASH);
  if (hash) reasons.push(`"#" in spoken text - a rank must be spoken as words`);
  return reasons;
}

// First person is the tell: the narrator is a voice, not a person in the story, and an ask written in
// the narrator's own voice tells the viewer that the video is subscribing rather than inviting them
// to. Third-person descriptions of the narrator acting ("the narrator subscribes") are caught by the
// verb list as well.
const SELF_VOICE = [
  /\bI\s+am\b/i, /\bI'm\b/i, /\bI\s+will\b/i, /\bI'll\b/i, /\bI\s+have\b/i, /\bI've\b/i,
  /\bwe\s+are\b/i, /\bwe're\b/i, /\bwe\s+will\b/i, /\bwe'll\b/i, /\bwe\s+have\b/i, /\bwe've\b/i,
  /\bmy\b/i, /\bour\b/i, /\bme\b/i, /\bus\b/i,
  /\bthe narrator\b/i, /\bthis (video|channel) (subscribes|asks|invites)\b/i,
];

// Returns null when the line is fine, or the reason it is not.
export function outroVoiceProblem(line) {
  const text = String(line ?? "");
  for (const pattern of SELF_VOICE) {
    const hit = text.match(pattern);
    if (hit) return `the outro speaks as the narrator ("${hit[0]}") - the ask belongs to the viewer`;
  }
  return null;
}
