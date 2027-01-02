# Every route that can publish must leave a record

Written 2 January 2027, after a morning spent answering a question that should take a minute: what
did we actually put out? The answer took hours because five different doors can publish and only two
of them write anything down.

## The routes, as they stand

| # | Route | What it can do | Credentials | Writes a manifest entry? |
| --- | --- | --- | --- | --- |
| 1 | `daily-video.yml` -> `scripts/generate-video.js` | uploads and publishes the daily teaser | `YT_CLIENT_ID/_SECRET/_REFRESH_TOKEN` and the `_2`, `_3`, `_4` sets per channel | yes |
| 2 | `series-countdown.yml` -> `scripts/countdown-video.js` | uploads and publishes the countdown | channel 3's set | yes |
| 3 | `fix-private-videos.yml` -> `scripts/fix-private-videos.js` | schedules named held videos (`PUBLISH_HOUR_UTC` fixed at 16) | per channel | **no** |
| 4 | `schedule-video.yml` | sets a `publishAt` on an existing upload and reads it back | C1-C4 sets, throws if a set is missing | only via its optional repair step |
| 5 | `hold-video.yml` -> `scripts/hold-video.js` | takes a scheduled video back to private | C1-C4 | yes - `markHeld` |
| 6 | `delete-video.yml` -> `scripts/delete-video.js` | deletes a private video, irreversibly | C1-C4 | yes - `markDeleted` |
| 7 | `upload-trailer.yml` -> `scripts/upload-trailer.js` | uploads and publishes finished renders to channel 1 | channel 1's set | **no** |
| 8 | `set-channel-trailer.yml` | changes which existing video plays automatically | per channel | not applicable - no upload |

Metadata-only workflows (`altered-content.yml`, `fix-title.yml`, `append-description-credit.yml`,
`metadata-export.yml`) call `videos.update` and cannot publish; they are out of scope.

## The rule this asks for

A route that publishes, schedules or deletes a video must leave a manifest entry that says so, or it
must refuse to complete. Not a report that says it should have: the route fails, loudly, naming the
video and the channel.

The shape, for the three gaps:

1. **After a successful publish or schedule**, call one shared helper -
   `assertRecorded({ channel, videoId, route, action })` - which reads that channel's manifest and
   fails the route when the video has no entry. The helper lives beside `manifest-writeback.js` so
   `markHeld` and `markDeleted` and this all speak the same language.
2. **Where the route knows enough to write the entry itself**, it writes it rather than failing:
   `fix-private-videos` knows the video id, the channel and the publish moment it just set, which is
   everything an entry needs. It should write a declared-partial entry (the shape
   `recover-entry.yml` already uses: every field YouTube returned is true, every field it could not
   return is null, and the entry says so) and then assert it.
3. **`upload-trailer`** knows its title, its channel and its publish time. Same treatment.

## Why this is not a nicety

- `ktPaHkUBEtA` was published by `fix-private-videos` on 31 December and the manifest did not learn
  about it. A hand-written provenance note had to be added the next day, and until then the sweep
  reported the channel as disagreeing with its own record.
- `c8O2YH99pig` (public 2026-12-31T05:59:26Z) and `_6sIxIfvi_M` (public 2026-12-30T06:14:18Z) are
  on channel 3 and in no manifest at all. Nothing in the repository can attribute them to a route,
  which is exactly what a missing entry costs: a video nobody can account for.

## Scope of the work

- The helper and its tests.
- The three gaps wired: `fix-private-videos`, `upload-trailer`, and `schedule-video`'s repair step
  made mandatory rather than optional.
- A test per route that a publish with the entry removed fails the route, so the guard is proved by
  a refusal rather than by a green run.
- Not in scope: the two lanes, which already write entries, and the metadata routes, which cannot
  publish.

## Not to be done today

2 January 2027: a countdown run was in flight while this was written, and changing publish paths
underneath it is how the next fault gets made. This is the next piece of work, with the route list
above as its scope.

## A run whose output cannot be read is a failed run

Added 2 January 2027, after three unreadable logs in one week: the teaser's step 18 (truncated by
GitHub itself, which the page says only in a line you have to scroll to), repair-captions run 33,
and Verify Uploaded Videos run 36. Each of those runs existed to answer a question. Each reported
success. None of them told anyone anything, because the log viewer rendered no lines at all.

A green badge over an unreadable log is the same fault as a hold with no notification and a state
file that records one of two publish paths: the answer exists and nothing can see it. So a workflow
whose purpose is to report must write its answer somewhere that renders, or it has not done its job.

The pattern, applied first to `verify-upload.yml`: capture the script's output with `tee`, then
append it to `$GITHUB_STEP_SUMMARY` in a fenced block under `if: always()`, so a failed run leaves its
answer too. Every read-only workflow in this repository should do the same - they are the ones whose
only product is an answer.

## A search that returns the wrong forty results looks exactly like a search that found nothing

Added 2 January 2027, same day, the fault above one step removed. A countdown run scheduled both
videos and then failed at its state push, so `countdown-state.json` was left one entry short. Two of
us read that run's log and both concluded the format it chose was nowhere in its output. It was:
`Countdown format today: fresh-picks`, printed eight lines into the run.

The searches that missed it: one looked for `format.id` and `formatId`, and the line says "format
today"; the other was a broad match on `format` capped at forty results, and all forty were ffmpeg
install lines from apt. Neither was a log with no answer in it. Both were a query that could not have
returned the answer even though the answer was there.

So a claim that a run's output lacks something needs a query that could have found it: the words the
run actually prints, no cap, and the whole log. A capped or narrowed search has not run yet, and its
empty result is not evidence.

The refusal that came out of it stands, and is the point: the missing entry was not written from a
derivation. The title and `lastFormatIds` both pointed at `top10-year`; the run had used
`fresh-picks`. Writing the derived value would have put the wrong format into the rotation, which is
worse than the visible gap it was meant to fill. It was written once the run's own line supplied the
format, and the rotation read against it then chose a different format for the next day and excluded
all ten of that day's shows.
