# Publishing a video file the pipeline did not build

Asked 2027-01-01 and closed the same day. Recorded because the answer took an hour to establish and
the next person should not have to establish it again.

## The question

Can the pipeline publish a finished mp4 that was rendered somewhere else - the repost lane's 34.88s
1080x1920 60fps Short for The Series Countdown - without that file being built inside a run?

## What exists, and is enough

- `scripts/youtube.js:107` `uploadVideo({ videoPath, title, description, ... })` takes any local
  path. It does not care where the file came from. It runs `ensureOutputQuality` on it (measure
  1080p60, repair once if short, refuse if still short), applies the long-form floor only to
  long-form, and uploads with the channel's own OAuth.
- `scripts/countdown-video.js:245` `assertShortExport(filePath, { expectedSeconds })` - duration,
  tolerance and minimum byte size, for a Short.
- `scripts/render.js:43` `probeDuration` and `:93` `assertVideoQuality` - the measurements those
  checks are built on.

So the capability is present and path-agnostic. Nothing in the upload path assumes pipeline
provenance.

## What does not exist, and is the real gap

- No workflow takes a path, a URL or a file as a dispatch input. Every caller of `uploadVideo` builds
  its own file first (`countdown-video.js:2543`, `:2697`, `generate-video.js:1757`, `:1967`, `:1985`).
- There is no upload action in the agent tool surface either, and no Google sign-in is permitted.
- **The bytes are the hard part, not the upload.** An agent workspace is not reachable from a GitHub
  runner. A supplied file reaches a runner only by being committed to the repo (about 25 MB through
  the web editor; a binary per repost, wrong for a daily lane) or by being served from a URL the
  runner can fetch (one Cloudflare Pages project or R2 bucket, one-time).

## The smallest thing that would have made it possible

One workflow, `publish-supplied-video.yml`, with inputs `url`, `title`, `channel`: curl the URL, run
`assertShortExport` and `ensureOutputQuality` on what arrived so a wrong-shaped file is refused
before any upload, call `uploadVideo` with that channel's credentials, write a minimal manifest
entry. Roughly forty lines, almost all reuse. After that a repost is one dispatch - no code change
per video.

## Why it was not built

Main, 2027-01-01: the pipeline already publishes a daily Short on all four channels and those Shorts
get nought to five views, so the question the repost lane existed to answer - does a daily Short do
anything - is already answered. A better-made Short might do better, but there is no audience to
measure against yet, and that is not worth a bucket, a Pages project, a new workflow and a daily
dispatch.

Revisit if views climb off the floor. The mapping above is what makes revisiting cheap.

## The general lesson

When a lane says "we cannot publish", the first question is where the file is, not whether an API
exists. In this case the API existed, was documented, and was never the obstacle.
