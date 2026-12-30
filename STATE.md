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
