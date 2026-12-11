import assert from "node:assert/strict";
import test from "node:test";
import { fitFormationPlanToVideo, rippleInsertFormationSection, seedFormationPlan, validateFormationPlan } from "../lib/formation-plan.ts";

test("automatic formations still fit when the preview reports a shorter duration", () => {
  const snapshots = [0, 8, 16, 24].map((time) => ({ time, points: [] }));
  const seeded = seedFormationPlan(snapshots, 0, "Formation");
  const fitted = fitFormationPlanToVideo(seeded, 18);

  assert.deepEqual(fitted.map(({ start, end }) => [start, end]), [[0, 8], [8, 16], [16, 18]]);
  assert.equal(fitted[2].id, seeded[2].id);
  assert.equal(validateFormationPlan(fitted, 18), null);
});

test("imported plans are clipped to the video without moving valid formations", () => {
  const section = (id, start, end) => ({ id, name: id, start, end, points: [] });
  const valid = section("valid", 10, 12);
  const plan = [section("outside", 22, 24), valid, section("clip start", -2, 4),
    section("overlap", 3, 8), section("empty", 9, 9), section("clip end", 15, 25)];
  const fitted = fitFormationPlanToVideo(plan, 20);

  assert.deepEqual(fitted.map(({ start, end }) => [start, end]), [[0, 4], [4, 8], [10, 12], [15, 20]]);
  assert.equal(fitted[2], valid);
  assert.equal(validateFormationPlan(fitted, 20), null);
});

test("inserting at a section start shifts that section and later sections without changing their spacing", () => {
  const section = (id, start, end) => ({ id, name: id, start, end, points: [] });
  const first = section("first", 0, 3);
  const next = section("new", 3, 5);
  const result = rippleInsertFormationSection([first, section("second", 3, 7), section("third", 9, 11)], next);

  assert.deepEqual(result, [first, section("second", 5, 9), section("third", 11, 13), next]);
  assert.equal(validateFormationPlan(result, 13), null);
  assert.equal(validateFormationPlan(result, 12), "range");
});
