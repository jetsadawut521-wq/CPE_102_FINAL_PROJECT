import { finishAutomaticHighlights, getFinalHighlights, recordHighlightMetadata } from "@/lib/analysis-store";
import { cachedAudio, requestAudio } from "@/lib/audio-worker";
import { analyzeHighlightMetadata } from "@/lib/highlight-metadata";

const g = globalThis as unknown as { muversePrefetch?: { queue: string[]; running: boolean } };
const state = (g.muversePrefetch ??= { queue: [], running: false });
const MAX_QUEUE = 100;
const POLL_MS = 3000;
const MAX_WAIT_MS = 4 * 60_000;

async function collectMetadata(videoId: string) {
  if (getFinalHighlights(videoId)) return;
  const signal = AbortSignal.timeout(30_000);
  const { body } = await analyzeHighlightMetadata(videoId, signal);
  if ("eligible" in body && body.eligible && !signal.aborted) recordHighlightMetadata(videoId, body);
}

async function collectAudio(videoId: string) {
  if (await cachedAudio(videoId)) return true;
  const started = Date.now();
  while (Date.now() - started < MAX_WAIT_MS) {
    const { status } = await requestAudio(videoId);
    if (!["queued", "processing", "busy"].includes(status)) return true;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return false;
}

async function runQueue() {
  if (state.running) return;
  state.running = true;
  try {
    while (state.queue.length) {
      const videoId = state.queue[0];
      try {
        const [, audio] = await Promise.allSettled([collectMetadata(videoId), collectAudio(videoId)]);
        // Use the available evidence after the worker has returned a terminal status.
        if (audio.status === "fulfilled" && audio.value) finishAutomaticHighlights(videoId, true);
      } catch (error) {
        console.error("[analysis-prefetch]", videoId, error);
      } finally {
        state.queue.shift();
      }
    }
  } finally {
    state.running = false;
  }
}

export async function prefetchAnalysis(videoId: string): Promise<"cached" | "queued" | "already-queued" | "queue-full" | "disabled"> {
  if (!process.env.AUDIO_ANALYSIS_URL && !process.env.YOUTUBE_API_KEY) return "disabled";
  if (getFinalHighlights(videoId) && (!process.env.AUDIO_ANALYSIS_URL || await cachedAudio(videoId))) return "cached";
  if (state.queue.includes(videoId)) return "already-queued";
  if (state.queue.length >= MAX_QUEUE) return "queue-full";
  state.queue.push(videoId);
  void runQueue();
  return "queued";
}
