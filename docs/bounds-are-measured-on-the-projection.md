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
