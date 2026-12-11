import assert from "node:assert/strict";
import test from "node:test";
import { youtubePlaybackStart } from "../lib/youtube.ts";

test("playing at the final frame restarts from the clip or practice range start", () => {
  assert.equal(youtubePlaybackStart(191.54, 191.54), 0);
  assert.equal(youtubePlaybackStart(191.51, 191.54, 24), 24);
  assert.equal(youtubePlaybackStart(192, 191.54), 0);
});

test("playing from an earlier seek position resumes there", () => {
  assert.equal(youtubePlaybackStart(190, 191.54), 190);
  assert.equal(youtubePlaybackStart(0.25, 0), 0.25);
  assert.equal(youtubePlaybackStart(0, 0.03), 0);
});
