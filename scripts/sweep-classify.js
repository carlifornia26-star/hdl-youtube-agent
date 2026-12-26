// Pure helpers for the daily status sweep (main, 2026-12-25). They live apart from status-sweep.js so
// the decisions can be tested without googleapis or YouTube credentials: the sweep itself needs both,
// and a rule that can only be checked by a live run is a rule nobody checks.
// A monitor that is permanently red for a known reason stops being a signal (main, 2026-12-25). A
// known miss is a manifest entry we have already accounted for - a run that refused at the floor, a
// video deliberately held - recorded with the date and the reason, so the sweep can tell "this one is
// expected to be absent" from "something failed to publish tonight". It never silences the check: a
// known miss is still printed, still counted, and only stops the run going red. Entries carry an
// `until` date so a forgotten record cannot hide a real failure forever.
export function classifyMiss(miss, knownMisses = [], now = Date.now()) {
  const hit = (knownMisses || []).find((k) => {
    if (!k || k.videoId !== miss.videoId) return false;
    if (k.channel && String(k.channel) !== String(miss.channel)) return false;
    if (k.until && Date.parse(k.until) < now) return false;
    return true;
  });
  return hit ? { known: true, reason: hit.reason || "recorded known miss" } : { known: false, reason: null };
}

// How late this run started against its own schedule. GitHub fires crons hours late under load, and a
// sweep measuring "the last three days" from a start time seven hours after the slot is measuring a
// window that has moved. Logged so a false miss can be recognised as a late run rather than a fault.
export function latenessMinutes(now, scheduleHourUtc = 6) {
  const d = new Date(now);
  const scheduled = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), scheduleHourUtc, 0, 0);
  const delta = (d.getTime() - scheduled) / 60000;
  return delta >= 0 ? Math.round(delta) : Math.round(delta + 1440);
}

