# YouTube's altered / synthetic content disclosure: what applies and how to set it

Written 2026-12-22 after the Cloud Palat trailer upload, because the question "is the AI disclosure
ticked on this video?" had no cheap answer and the obvious route does not work.

## What the policy actually requires

From YouTube Help, "Disclosing use of GenAI content"
(https://support.google.com/youtube/answer/14328491), quoted rather than paraphrased:

> We require creators to disclose AI-generated or altered content that seems realistic.
>
> Creators must disclose GenAI content that:
> - Makes a real person appear to say or do something they didn't do.
> - Alters footage of a real event or place.
> - Generates a realistic scene that didn't actually occur.
> - Creates music that's the main focus of the video.

And the exemption that covers most of what this pipeline does:

> Creators don't need to disclose non-realistic content that's made with AI, or edits to realistic
> content that are minor. Minor edits are ones that are primarily aesthetic, and don't alter the
> content in a way that could mislead the viewer about what actually happened.
>
> Examples of content, edits, or video assistance that creators don't need to disclose:
> [...] Production assistance, like using generative AI tools to create or improve a video outline,
> script, thumbnail, title, or infographic [...] Caption creation [...] Idea generation [...]

Applying that here: an AI-written script, synthetic narration of that script, stock footage that is
not altered, and background music that is not the main focus of the video all sit outside the
disclosure requirement. A trailer of real product screens and credited stock photography, assembled
with AI-assisted tools, sits outside it too. What does require disclosure is a realistic depiction of
a real person, place or event that did not happen, or AI-generated music that is the main focus.

## The gap: it cannot be set through the API

`status.containsSyntheticMedia` is not returned by `videos.list` for these videos - not `false`,
absent from the object entirely - and a `videos.update` carrying it returns success and changes
nothing (verified by reading the status back; run 50968437700, scripts/altered-content.js). So the
disclosure cannot be read or written through the Data API as things stand, and any process that
assumes it can is wrong.

## How to set it when it is needed

YouTube Studio, per video, by hand:

1. Studio, the channel that owns the video, Content, open the video.
2. Details, "Show more".
3. "Altered content" - answer Yes.
4. Save.

The signed-in Google account used by the automation owns only @theseriescountdown and
@matchdaydailytv. Channels 1 (@Highdefinitionlearning), 2 and 4 refuse Studio with "Oops, something
went wrong", and their credentials exist only as Actions secrets, which cannot open a Studio session.
So for channels 1, 2 and 4 this step needs an account that owns the channel.

`scripts/altered-content.js` (workflow `altered-content.yml`) reads and attempts the write; its job is
to tell us the moment the API starts returning the field, so the manual step can be dropped.

## Recording what a video contains

Every published video's manifest entry records `music_track` and `music_attribution`, so "what music
is in that video?" is answerable from the manifest instead of from memory.
