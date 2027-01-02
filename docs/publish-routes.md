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
