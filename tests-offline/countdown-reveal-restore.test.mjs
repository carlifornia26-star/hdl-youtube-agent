// Run 52808274167 (2026-12-30, the 18:00Z slot) got through all twelve script calls with the clamp
// holding, then the quality repair rewrote 16 of 24 scenes and the final script had 8 of 10 rank
// reveals: #7 "Ransom Canyon" and #2 "Unaccustomed Earth" were gone. The strict gate then failed the
// run before a clip was fetched. The repair is worth keeping - it took repeats from 9 to 1 and the
// shortest scene from 2 words to 8 - so the reveal is restored rather than the repair removed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { restoreDroppedReveals } from "../scripts/countdown-video.js";

const before = () => ([
  { line: "#10. Off Campus. This one starts with a campus and a case that will not close." },
  { line: "#2. Unaccustomed Earth. A collection that moves between three families and two continents." },
  { line: "#7. Ransom Canyon. A ranch family holds on while the land changes hands around them." },
  { line: "You will find the same tension in the closing entry, and it is the one people remember." },
]);

test("a rewrite that changes the sentence AFTER the reveal is restored", () => {
  const after = before();
  after[2] = { line: "A ranch family holds on while the land changes hands around them, and the neighbours sell." };
  const kept = restoreDroppedReveals(after, before());
  assert.equal(kept.restored, 1);
  assert.ok(kept.scenes[2].line.startsWith("#7. Ransom Canyon."), kept.scenes[2].line);
});

test("a rewrite that SHORTENS scene one is restored too", () => {
  const after = before();
  after[0] = { line: "A campus and a case that will not close." };
  const kept = restoreDroppedReveals(after, before());
  assert.equal(kept.restored, 1);
  assert.ok(kept.scenes[0].line.startsWith("#10. Off Campus."), kept.scenes[0].line);
});

test("two losses in one pass, which is what happened", () => {
  const after = before();
  after[1] = { line: "Three families, two continents, and a collection that keeps moving." };
  after[2] = { line: "A ranch family holds on while the land changes hands around them." };
  const kept = restoreDroppedReveals(after, before());
  assert.equal(kept.restored, 2);
  assert.ok(kept.scenes[1].line.startsWith("#2. Unaccustomed Earth."));
  assert.ok(kept.scenes[2].line.startsWith("#7. Ransom Canyon."));
});

test("a rewrite that KEEPS the reveal is left alone", () => {
  const after = before();
  after[2] = { line: "#7. Ransom Canyon. The ranch holds on while the land changes hands." };
  const kept = restoreDroppedReveals(after, before());
  assert.equal(kept.restored, 0);
  assert.equal(kept.scenes[2].line, after[2].line);
});

test("a scene that never had a reveal is not touched", () => {
  const after = before();
  after[3] = { line: "The closing entry carries the same tension, and people remember it." };
  const kept = restoreDroppedReveals(after, before());
  assert.equal(kept.restored, 0);
  assert.equal(kept.scenes[3].line, after[3].line);
});
