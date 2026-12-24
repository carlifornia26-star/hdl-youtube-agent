// The ordering rule between the two lanes (main, 2026-12-23): the countdown owns the Workers AI
// allowance for its UTC day, and the teaser must not spend it first. Run 51189431978 died at its
// first model call with 0 neurons of its own spent because the day's teaser runs had already emptied
// the pool.
//
// The gate asks whether the countdown is FINISHED, never whether it succeeded (main, 2026-12-23).
// Completed, failed and cancelled all mean the pool is no longer being spent by it. Keying on success
// would deadlock the two lanes: a countdown that dies on quota would hold the teaser, and the teaser
// never running is one reason the countdown keeps dying.
//
// Second clause, same instruction: if the countdown has not even started by the time the teaser is
// due, waiting achieves nothing but a lost day, so past a grace window from the slot it counts as
// finished and the teaser runs.
const RUNNING = new Set(["in_progress", "queued", "requested", "waiting", "pending"]);

export const COUNTDOWN_SLOT_HOUR_UTC = 18;
export const COUNTDOWN_GRACE_MINUTES = 240;
// The teaser's own slot, and the window in which a run still belongs to the previous UTC day.
// The teaser is scheduled at 22:20Z but GitHub starts it hours later - run 51493466393, the first
// run under the 22:20Z cron, was created at 02:39:58Z the NEXT day. Keying the ordering day on
// "today" therefore asked for the wrong day's countdown: at 02:40Z on 24 Dec it looked for a
// 24 Dec countdown, found none (that one is not due until 18:00Z), and held the teaser for a
// countdown that was still 15 hours away.
export const TEASER_SLOT_HOUR_UTC = 22;
export const SLOT_DAY_ROLLOVER_HOUR_UTC = 12;

export function orderingDay(at, rolloverHourUtc = SLOT_DAY_ROLLOVER_HOUR_UTC) {
  const when = at instanceof Date ? at : new Date(at);
  const day = new Date(when.getTime());
  if (day.getUTCHours() < rolloverHourUtc) day.setUTCDate(day.getUTCDate() - 1);
  return day.toISOString().slice(0, 10);
}

export function countdownGate({ runs = [], now = new Date(), slotHourUtc = COUNTDOWN_SLOT_HOUR_UTC, graceMinutes = COUNTDOWN_GRACE_MINUTES } = {}) {
  const at = now instanceof Date ? now : new Date(now);
  const day = orderingDay(at);
  const todays = (runs || []).filter((r) => String(r && r.created_at || "").startsWith(day));

  if (todays.some((r) => r.status === "completed")) {
    return { decision: "run", state: "finished", reason: `a countdown run for ${day} has finished` };
  }
  if (todays.some((r) => RUNNING.has(r.status))) {
    return { decision: "hold", state: "running", reason: `a countdown run for ${day} is still running` };
  }
  if (todays.length === 0) {
    const slot = new Date(`${day}T${String(slotHourUtc).padStart(2, "0")}:00:00Z`);
    const minutesPast = (at.getTime() - slot.getTime()) / 60000;
    if (minutesPast >= graceMinutes) {
      return {
        decision: "run",
        state: "never-started",
        reason: `no countdown run for ${day} and ${Math.round(minutesPast)} minutes past its slot, so it is not coming`,
      };
    }
    return { decision: "hold", state: "not-started", reason: `the countdown for ${day} has not started yet (${Math.round(minutesPast)} minutes past its slot)` };
  }
  // Runs exist for today, none finished, none running: cancelled or unknown states count as finished.
  return { decision: "run", state: "finished", reason: `countdown runs for ${day} are not running` };
}
