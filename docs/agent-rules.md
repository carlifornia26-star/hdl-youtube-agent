# Repo rules for anything working on this pipeline

These are the owner's rules and they are not negotiable. A change that needs one of
them relaxed is a change that does not ship.

## Hypothetical output

A hypothetical output is either labelled as hypothetical on the same line, or it does
not appear at all. It never carries real ids. A real id inside an illustration reads as
evidence, and a reader cannot tell it from one.

## Controls have to be able to fail

A guard that has never fired is a claim, not a control. Prove a guard with a real refusal
in a run log, not by reading its code.

Where a quiet failure is possible, exit non-zero rather than guessing. An empty input that
disables a step silently is worse than a loud stop: an empty `if:` and an empty channel
both switched the slot guard off while every run looked healthy.

## Floors and targets

The 480s floor and the 500s target are the owner's. Never lower a floor, and never loosen
a refusal, to make a run pass. The ceiling is a target; the floor is a gate.

## A gate checks both bounds

A check that measures one bound and reports it is worse than no check, because it produces a green
line that means nothing. The teaser's scene plan printed its ceiling and never its floor on 2 January
2027, and the plan it approved was 57 seconds under the 480s floor before a single scene rendered.
Where a bound is a range, compute both ends from the projection, in the unit the viewer experiences,
and report both.

## Countdown masters

A countdown master publishes PRIVATE. It is read before anything goes public, whatever
the hour: being late is not a reason to skip the review.

A countdown master is not a Short. A video that lands in the same hour as the countdown
slot but is a Short (vertical, about a minute, `#Shorts` in the title) must not refuse the
countdown. Distinguish on the video's own metadata, never on the hour alone, and keep the
refusal loud when it does fire: name the video id, the slot, and both sources.

## Two quotas, two reset times

Anything that dispatches this pipeline has to clear two independent pools, and they reset
six hours apart:

- Workers AI resets 00:00Z. The preflight refuses a run that would pass the day's start
  ceiling, and it prints the figure it used.
- The YouTube Data API resets 00:00 Pacific, which in January is 08:00Z. Uploads, caption
  inserts and every other API call draw on it, and it runs out long before the day does.
A run that clears the first and not the second renders the whole video and then dies at the
upload. It still spends the Workers AI neurons - the expensive half - and produces nothing
that can publish. On 1 January 2027 the countdown was refused three times on the Workers AI
ceiling while the YouTube quota was already gone by 22:09Z, and a dispatch planned for 00:05Z
moved to 08:05Z for exactly this reason.

So when a run has to both build and publish, dispatch it after 08:00Z, not after 00:00Z. When
it only has to build - a render proof, an encode test - the earlier window is fine, and the
report should say it cannot upload and why.

### The quota costs what the docs say, not what we remember

The YouTube Data API's current costs, read from the Quota Calculator on 2 January 2027:

- `videos.insert` is 1 unit and has its own bucket of 100 calls a day, separate from the 10,000.
  `search.list` is the same: 1 unit, its own bucket of 100 a day.
- `captions.insert` is 400 units, `captions.list` 50, `captions.update` 450. Thumbnails and
  playlist inserts are 50 each. Everything else shares 10,000 units a day, reset at midnight Pacific.

So the cost of a video depends entirely on how many caption tracks it carries, and this pipeline
carries SIXTEEN on a countdown: English plus the fifteen translations in `VIDEO_LANGS` (es fr pt de hi
ar id sw ja ru ko zh it tr vi). At 400 units each that is 1 + 6,400 + 50 + 50 = 6,501 units, not the
3,301 this section claimed while it was counting eight tracks. Two fully captioned lanes in one day is
about 13,000 units against a 10,000 pool: they do NOT both fit, and a queue order only decides which
one starves.

The correction is measured, not re-derived. Run 55 on 2 January 2027 was refused before a single
caption landed: "Thumbnail upload failed ... exceeded your quota", "Playlist step failed ... exceeded
your quota", then `captions.insert (en)` attempts 1/4 through 4/4 all refused, and only then the
fifteen translations skipped as debt. The pool was already gone when that run began captioning, and
the run held its video private rather than publishing it without English captions.

The budget split agreed on 2 January 2027, and not yet implemented:
- Countdown keeps all sixteen tracks: 6,400 units.
- The teaser drops to five - English, Spanish, Hindi, Arabic, Portuguese: 2,000 units.
- 8,400 of 10,000, which leaves headroom for a thumbnail and a playlist on both and does not depend on
  which lane runs first. The teaser's five are chosen on market size, not on viewing data; if the watch
  data says a different four, change them.

This section said 1,600 units per upload until 2 January 2027, and that was wrong: it is the cost
from before the upload bucket existed. The mistake mattered, because it made two lanes in a day look
impossible and the arithmetic was then used to justify writing off a publish. Read the current Quota
Calculator before quoting a cost.

The pipeline never budgeted an upload cost of its own: scripts/youtube.js has no pre-flight quota
estimate, and its only quota control is `quotaLatched`, which trips after the API returns a real
quota error and then refuses that run's remaining calls. A refusal from it is evidence, not an
assumption.

### Do not shard the quota

Google's developer policies forbid it in as many words: "you can't create multiple apps or multiple
Google Cloud projects to artificially acquire more API quota (aka sharding) for a single API service
or use case". Enforcement reaches revocation of API keys and termination of the account, and this
account owns the channels.

Recorded as existing exposure, not acted on: the pipeline already runs four Google Cloud projects,
one per channel, feeding one publishing automation, which stretches the "exactly one API Project for
that API Client" rule. No fifth project, and no restructuring today.

If more quota is ever needed, the sanctioned route is Google's free API Compliance Audit and Quota
Extension form. Uploading the owner's own videos to his own channels is a clean case for it.

## State

An entry that records upload time as publication time is worse than a null. When publishAt
is absent, `published_at` is null with a reason. A null with a reason beats a plausible value.

## Credentials

Never put a token in the repo, a committed file, a workflow file, a log or a message.
Report entry names and secret names only. Never widen an existing credential.


## Titles

One shaping path for every title, Short or main. `finaliseTitle` (sanitise, acronyms, cap) for a
model answer, `shortTitleFrom` for a Short, and never a bare `slice`.

2026-12-30, channel 1: the main video's title was corrected and the Short's was not, because the
Short was built as `` `${enTitle.slice(0, 91)} #Shorts` `` while the main video went through
`finaliseTitle`. One line produced three faults at once - a duplicated title the model had echoed
survived, the 91-character cut landed mid-word, and `Ai` was never corrected to `AI`. The same
class of fault then had to be repaired by hand on seventeen published Shorts.

The countdown lane's Short had no ceiling at all (`` `${enTitle} #Shorts` ``, no cap): a title
with no limit only shows up when a title is long enough, which means it would have shipped
eventually, on the worst possible entry. Both lanes now use `shortTitleFrom`.

A published title that is wrong is repaired by hand, one video at a time, and read back from the
watch page. Mechanical corrections - a dropped echo, a word-boundary cut, an acronym's casing -
can be applied in one pass; anything that would change what the title says about the video is a
question, not a correction.

## An unreadable log is not an empty log

If a job log does not render, say the log did not render. Never let a failed read become a
finding: "no line mentions X" and "I could not see the lines" are different statements, and
only the first is evidence. Twice on 2 January the GitHub log viewer returned no line text
while expanding thirty steps; both times the honest answer was "the log would not render",
and either time a guess would have entered the record as a fact.

This is the same fault as an open window called a miss, one layer out: a check that cannot
run is not a pass.

## A report says what it was proved on

A monitor proved on a sample says so in its own output, not only in the message that
delivered it. The slot report pages to 500 runs but was proved against the most recent 100;
a reader of the report has to be able to see how much history it actually read, or a
truncated sample looks like a finding.


## A wholesale write is a bet that nobody else touched the file

Two lanes write to this repository, so a file on main is not necessarily the file in your
clone. Writing your local copy over it is a bet that the other lane did not change it, and
that bet loses quietly: on 2 January the countdown workflow on main carried the repair
lane's "Extract the frames the visual check needs" step and the local clone did not, so a
straight write would have deleted a step another lane had just added and needed.

So the order is: fetch the file as main serves it now, apply your insertion to that
content, write the rebuilt file, then fetch it back and diff it against the copy you
rebuilt. A post-commit fetch that is byte-identical to the rebuilt copy is the proof, not
an extra step. It is the same shape as the duplicate `const` and the deployment that
vanished because two lanes wrote to one project: a check that the artefact is what you
meant, run on the artefact.

## A record must be able to say "I did not look"

Inheriting a neighbour's answer is worse than having none, because it reads as evidence.
Channel 2's health record carried channel 3's caption status for ktPaHkUBEtA for exactly
this reason: one shared captions-status.json, filed under whichever channel happened to be
writing. The record now attributes the shared file, and when it is not this channel's own
run the field becomes a visible null with the reason - `captionTracks: null`,
`captionTracksAttribution: "unattributable:ngyRCsfC9zU"` - so "I did not look" is a state
the file can express, next to "nothing is wrong" and "I look weekly".
