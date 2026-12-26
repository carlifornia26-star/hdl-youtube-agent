# A flag is not verified until you have watched the thing it disables not happen

2026-12-26. `series-countdown.yml`'s `script_only` dispatch input is a choice carrying `"true"` and
`"false"`; the script compared `SCRIPT_ONLY` to `"1"`. Every script-only run that day was safe
because it failed during the script calls, not because it was dry. A run that had got past the
script would have fetched clips, voiced them, rendered and uploaded: the 18:00 encode, dispatched
by hand at 15:52 with most of the day's neuron allowance already spent. Run 51957088389 was
cancelled during setup for it.

## What to do instead

- Prove a gate by watching the gated step NOT run: read the step list or the run summary for the
  stop line, never the absence of a failure. Five green-looking "dry" runs were five failures.
- A `choice` or `boolean` input arrives as the string `"true"`/`"false"`; a `string` input arrives as
  typed. Never compare one form to another. Normalise where the value is read
  (`scriptOnlyRequested()` in `scripts/countdown-video.js`) and map it explicitly in the workflow
  (`${{ inputs.script_only == 'true' && '1' || '0' }}`), so either side alone is enough.
- A flag that gates money, a publish, or a delete gets the same treatment as a flag that gates a
  render. The difference between a wasted run and a wrong upload is one comparison.

## The audit that came with it

- `verify-upload.yml`'s `inventory_only` is a boolean and `scripts/verify-upload.js` compares it to
  `"true"`, which is the form a boolean arrives in. Consistent.
- No other workflow input in this repo has the mismatch.
- `daily-video.yml` passes a `force` choice input into `FORCE`, and nothing in `scripts/` reads it.
  That is the same fault with the opposite symptom: a switch that does nothing rather than a switch
  that does too much. Left as found, noted here.
