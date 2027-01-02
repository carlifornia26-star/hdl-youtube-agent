# Any floor or ceiling in this pipeline is measured on the projection, never on a rate times a total

Twice in December 2026 a bound was derived from something other than the thing it bounds, and both
times the error looked correct because the naive number was cleared by a hair.

- **The word ceiling** was 2.5% over the planning target: 1,095 words for a 1,068-word script. The
  ten-show format's role minima sum to 1,270, so the log printed two ceilings that could not both be
  met (run 51953376711). The ceiling now comes from the 620s gate at the actual scene count: 1,379
  words at 32 scenes.
- **The floor-reachability check** compared the format's role minima to 480 x the words-per-second
  rate - 1,268 words - as if every second of the master were speech. At 32 scenes the master spends
  87s in scene transitions, so the fitted floor is 1,016 words. The old minima cleared the naive
  number by two words, which is why the invariant stayed green while measuring the wrong thing. It
  measures the projection now.

The rule: a bound is the output of `masterSecondsForWords` / `wordsForMasterSeconds` at the scene
count in hand, with the fitted voice. A rate multiplied by a duration is not a projection - it
assumes the master is speech from first second to last, and this format never is.

Corollary, learned the same week: when a test models the pipeline differently from production it is
worse than no test, because it passes. The entry-count tests now assert the real path - ten shows,
32 scenes, a 1,068-word target, a 499.7s projection - rather than a derivation at 2.4s a scene that
production has not used since the fitted voice model landed.

## 2 January 2027: the teaser planned under its own floor

Both teaser runs that night (53237489660 channel 4, 53232939745 channel 1) logged the same sizing
line before the model answered:

    120 scenes at the 8.35593220338983-word yield is 1003 words, about 387s of speech at 2.59 words/s
    (ceiling 620s)

387s of speech plus 120 scenes at 0.30s of scene overhead is 423s of master against a 480s floor:
57 seconds short, before a single scene rendered, and the line compared only to the 620s ceiling.
Two runs, the same 120 scenes and the same 8.36 divisor - systematic, not a bad roll. The plan is a
projection, so it belongs on both bounds; docs/agent-rules.md now requires the floor to be reported
alongside the ceiling.


## 2 January 2027: the fitted overhead is 4.8x too high

Run 53253686178 printed its six numbers: words=1373, voiced_scenes=32, voice_seconds=534.4,
encoded_master=548.3s, model_seconds=617.5s, implied_overhead_per_scene=0.57s, model_error=-69.2s,
within_5s=false. The model assumes 2.73s of overhead a scene; this encode implies 0.57s.

The direction matters. The run's warning reasons about under-prediction - "a model that under-predicts
goes long, and long is safe under the ceiling" - but this is the other direction: the model predicted
69.2s more than the encode produced. At 32 scenes the planning gate over-estimates runtime by 11%, so a
plan projecting exactly the 480s floor would render about 418s, 62s under it. Nothing ships short,
because the encoded master is checked against the floor after the render; what is miscalibrated is the
planning gate that decides whether to build, and a warning that only covers the safe direction.

Not changed, deliberately: one encode is not a fit. Two consecutive encodes of one shape inside 5s
settle a constant, and this is the first measurement in the direction that matters. Recorded so the next
fit starts from 0.57s rather than from an argument.


## 2 January 2027: the repair pass inflates a script by 13%

Run 53270391861's quality repair took the script from 1,269 to 1,438 words - 169 words, 13% - on a script
that was inside the 1,379-word ceiling before the repair. The sizing gate then refused it at 1,383 against
that ceiling: four words, after a full generation and every repair had been paid for. A repair that can
change the quantity a later gate measures leaves that gate measuring the wrong side of the repair, and the
run now drops the repairs when they push a script over a ceiling it was inside (commit 0fc52bc3d).

The consequence for calibration, recorded and not yet applied: a writer aimed at the ceiling guarantees
that any repair pass doing its job pushes the run over. The target should sit near 1,200 words against a
1,379 ceiling, leaving room for the inflation the repair actually produces. Main's instruction on 2 January
2027 was to record the 13% and not to change the target until today's video is out.

The same fault with the sign flipped sits in the teaser's planning line: it computes the 620s ceiling and
never the 480s floor, and with the fitted 2.73s-per-scene overhead over-predicting by 69.2s at 32 scenes, a
plan projecting exactly 480s renders about 418s. Nothing ships short, because the encoded master is checked
after the render - but the gate that decides whether to build is measuring one bound and reporting it as if
it were both.
