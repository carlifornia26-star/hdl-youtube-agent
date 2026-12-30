# Thumbnail repairs: what was broken, and what happened to each

Written 2026-12-30 so the record says what is true rather than what was attempted.
Two live thumbnails were broken; the audit that found them is on the thumbnail todo.

## "TOP 10 NULL SERIES" (channel 3) - MOOT, the video no longer exists

The thumbnail rendered a missing glyph where a rank should be. It is not repaired and it
cannot be: the video it belonged to, `dwrQ8dbW8EI`, was deleted on 28 December 2026 on the
owner's instruction, so the target is gone.

The attempt is recorded here because it looks like a failure and is not one. Run
52789728044 dispatched the backfill over `videos-manifest-3.json` with limit 1 and upload
on, and the API answered in its own words:

    FAIL dwrQ8dbW8EI  The video that you are trying to insert a thumbnail image for cannot
    be found. Check the value of the request's <code>videoId</code> parameter.

Nothing public was broken by leaving it. The manifest entry should be treated as dead
weight, not as work outstanding.

## "TITLE:" (channel 2) - FOUND, not yet repaired

The thumbnail renders the literal word `TITLE:` followed by the first title words, which is
the drawing code's placeholder escaping into the image.

- Channel: `@HDL-Group` ("HDL Group"), channel 2.
- Video: `u2D0GR7kvug`, "Key Signs Fidelity Bank Peter Obi Trends Influence Bitcoin F...".
- Seen on the public videos tab on 2026-12-30, reading `TITLE:` then `KEY SIGNS` and
  `FIDELITY BANK` over a gold-coin collage.
- Not in the manifest as a defect: `videos-manifest-2.json` has no entry with a missing or
  `TITLE`-named thumbnail, so the backfill workflow cannot select it. It needs a targeted
  regeneration and upload for that one id, in the existing style.

Repairing a thumbnail is a change to a live video, so it waits for a decision rather than
running because the tool can.

## Reading the channel when the watch page lies

On 2026-12-30 every watch page in the browser session answered "Video unavailable" for
videos that were provably public - the channel's videos tab listed them. The channel tab is
the reliable read; the watch page is not, in that session. A channel-filtered YouTube search
by name is the way to find a channel's handle when its watch pages will not open.

## The headline example for the thumbnail style question

Repairing `u2D0GR7kvug` produced the clearest case for the style decision that is waiting on
the owner, and it is worth quoting rather than describing.

The video is called "Key Signs Fidelity Bank Peter Obi Trends Influence Bitcoin Finance
Models". The repaired thumbnail, fetched back and looked at, says:

    FIDELITY BANK
    PETER

No placeholder, no broken glyph - the repair worked. But the style draws stake words it
derives from the title, not the title, so a nine-word title became two words that mean
nothing on their own. That is the existing style working as written, and it applies to every
thumbnail on all four channels, not to this video.

So the style question is not only "which look" but "what the words on the image are": the
full title, a deliberate short hook written for the image, or the stake words as now. This is
the example to show when that question is put to him.
