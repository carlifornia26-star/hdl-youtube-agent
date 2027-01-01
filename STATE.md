# State and standing rules

Rules here are binding on every agent that touches this repository. They are written down so a wake
reads them instead of re-deciding them from a message.

## The countdown lane retires if the next run fails on anything but the reveal defect

Set by main on 2026-12-30, after six days of one-more-fix.

- 2026-12-30 18:00Z run 52808274167 started on time (39 seconds after the slot), completed all twelve
  script calls with the clamp holding, and failed only because the quality repair dropped two rank
  reveals. That was a different kind of failure from the six before it, so it earned one more fix:
  the reveal is now restored from the pre-repair line (scripts/countdown-video.js,
  restoreDroppedReveals).
- THE STOP: if the next countdown run fails on anything other than that defect, the countdown lane
  is retired, not repaired again. Not one more after that. The pipeline stays for the other three
  channels.
- If it produces, the private-for-review rule applies before anything goes public.

## A video that is uploaded gets a schedule

- Uploads carry no publishAt so a caption failure leaves nothing scheduled. That is deliberate.
- Whatever is already uploaded when a run is cancelled is scheduled by the cancelled() step in
  .github/workflows/daily-video.yml, reading build/qc/uploaded-ids.json. Set after HeMRLSR01yE sat
  private and invisible for twelve hours on 2026-12-30.

## Channel ids are case sensitive

- See docs/channel-ids.md. Channel 4 is UCZv9QcBMtyi4n2PkuxTCiPg with a capital Z; a lowercase z
  produces a bare YouTube shell and a 404 feed, which reads as a broken channel rather than a typo.

## "Private" means two different things, and only one field tells them apart

- HELD: privacyStatus private, no publishAt. Nothing will publish it, ever, until someone sets one.
- SCHEDULED: privacyStatus private WITH status.publishAt set. It goes public by itself at that time.
- The two are identical on the watch page ("This video is private"), identical in a run log, and
  identical in the manifest. Only status.publishAt distinguishes them.
- Read it with the state report (.github/workflows/channel-state-report.yml), which calls
  videos.list part=status with the channel's own OAuth and prints publishAt and privacyStatus per
  video. A log line and a page check cannot settle this - on 2026-12-31 two lanes disagreed for an
  hour, each quoting a true log line from a different time.
- Worked example, 2026-12-31: ktPaHkUBEtA read private with publishAt 2026-12-31T16:00:00Z. Held
  would have looked the same except that publishAt would have been absent.

## Do not widen a credential to answer a question

- The vault holds GitHub tokens that were issued for other projects (Cloud Palat, the Cloudflare slot
  trigger). Using one to read this repository's Actions, or to call the YouTube API, is widening a
  credential - not reusing it - and it is not a shortcut anyone here may take to save a minute.
- When a question needs YouTube state, the routes are the channel's own OAuth through
  .github/workflows/channel-state-report.yml, or the scheduled status file that workflow writes. If
  neither can answer, ask main. Do not reach for a token that was scoped elsewhere.
- 2026-12-31: this was the tempting shortcut when the Actions dispatch panel would not submit and a
  question needed answering in two minutes. The answer was a signed-out watch page and an honest
  statement of what it could and could not prove.

## Commits without a push credential: fetch a commit sha, write the whole file

- This box has no git push credential (main, 2027-01-01). Commits go through the GitHub web editor,
  which edits one file at a time and starts from whatever that page loaded.
- Fetch the base from a commit sha, never from a branch: raw.githubusercontent.com/<repo>/<sha>/<path>.
  A branch URL can serve a cached copy, and the editor then writes that stale copy back over whatever
  landed since - silently reverting other commits.
- Write the whole file in one edit. Patching a moving base by string replacement means a stale fetch
  and a fresh one produce a file that is neither.
- Verify every commit from the artefact, not from the commit existing: git show origin/main:<path> |
  diff - <your tested copy>. Then re-parse what changed - YAML parses, node --check on embedded JS -
  and where the change can run, let one run prove it.
- 2027-01-01: three attempts at one workflow file left main with `const rows` declared twice (a
  runtime error), a reverted cron and a reverted `contents: write`, all behind a successful-looking
  commit. Diffing main against the tested copy caught it; the repair was a rebuild from a fixed sha
  in a single edit, not another patch.
