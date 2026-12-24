# Why the countdown count gate exists: oVPdhHwxwQ4

Evidence kept for one video (main, 2026-12-24). The video was deleted on 2026-12-24 at 03:54Z,
about six hours before its 16:00Z publishAt, after its own caption track showed it was a "Top 10"
with eight entries and three rank numbers in it.

## What it was

- Run 51454108112, channel 3, built 2026-12-23 for the 18:00Z slot, published private with
  publishAt 2026-12-24T16:00:00Z.
- Voice af_heart, format top10-year, ten shows selected: Furious, Treasure Island, CIA, War,
  The Witness, A Tale Of Two Cities, Love in Sync, Line of Fire, Fightland, Paramount (#10 to #1).
- Script stage: 2,095 words over 26 scenes against 32 requested. Expansion took it to 2,701; the
  repair to 2,737; the clamp cut 44% to 1,544; over-ceiling recovery dropped five whole scenes to
  1,308. Encoded master 556.0s.

## What the narration actually said

Read from the English caption track of the finished cut (read-only transcript workflow, run
51503599663): 27 cues, 1,333 words, 555.8s, no gaps.

- #10 Furious, #9 Treasure Island, #8 CIA, #7 War, #6 The Witness: all present, none states a rank.
- "#5 a tale of two cities": stated.
- "coming in at number 4 love in sync": stated, then Love in Sync runs for nine consecutive cues.
- "#1 paramount": stated.
- Line of Fire: zero occurrences in the transcript. Fightland: zero occurrences.

So the video announced ranks 5, 4 and 1, skipped 3 and 2 entirely, and never numbered its top five.

## Why

The script returned 26 scenes against 32 requested, and the role table assigned roles by position
against the requested count. Every role after the shortfall was mapped against the wrong total, so
the "never drop a reveal" guard protected lines that were never reveals, and the ceiling removed
the scene whose text opened "#6. The Witness." - a real rank reveal. The two missing shows are the
same fault at generation: six fewer scenes than asked, and nothing checked.

## What was built because of it

- A sizing gate that refuses a script whose scene count is not the one requested, before any clip is
  fetched (main, 2026-12-24).
- Roles read from the scenes present: a rank marker at the start of a line opens an entry, and
  within an entry the first scene is the reveal, the second the why, the rest detail
  (assignSceneRoles, main, 2026-12-24). The broken shape is pinned as a fixture in
  tests-offline/countdown-role-map.test.mjs.
- An entry count derived from the budget rather than fixed at ten (deriveEntryCount), so a countdown
  of seven says seven.
