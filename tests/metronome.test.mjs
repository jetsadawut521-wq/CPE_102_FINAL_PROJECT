import test from "node:test";
import assert from "node:assert/strict";
import { clampBpm, computeNextBeatInVideo, computeTapTempoBpm } from "../lib/metronome.ts";

test("clampBpm enforces 40..240 bounds and handles invalid values", () => {
  assert.equal(clampBpm(10), 40);
  assert.equal(clampBpm(300), 240);
  assert.equal(clampBpm(127.6), 128);
  assert.equal(clampBpm(Number.NaN), 120);
});

test("computeTapTempoBpm computes BPM from recent tap intervals", () => {
  assert.equal(computeTapTempoBpm([1000]), null);
  // 500ms interval -> 120 BPM
  assert.equal(computeTapTempoBpm([0, 500, 1000, 1500]), 120);
  // Gap > 2500ms resets sequence; uses only [5000, 5600] -> 600ms -> 100 BPM
  assert.equal(computeTapTempoBpm([0, 500, 5000, 5600]), 100);
});

test("computeNextBeatInVideo aligns beats to offsetSec and wraps 4/4 bar", () => {
  // 120 BPM = 0.5s per beat, offset = 1.0s
  const b0 = computeNextBeatInVideo({ videoTime: 1.0, bpm: 120, offsetSec: 1.0 });
  assert.equal(b0.beatTimeSec, 1.0);
  assert.equal(b0.beatIndex, 0);

  const b1 = computeNextBeatInVideo({ videoTime: 1.1, bpm: 120, offsetSec: 1.0 });
  assert.equal(b1.beatTimeSec, 1.5);
  assert.equal(b1.beatIndex, 1);

  const b4 = computeNextBeatInVideo({ videoTime: 2.8, bpm: 120, offsetSec: 1.0 });
  assert.equal(b4.beatTimeSec, 3.0);
  assert.equal(b4.beatIndex, 0);
});
