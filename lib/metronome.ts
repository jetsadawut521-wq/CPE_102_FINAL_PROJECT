// Web Audio API lookahead metronome engine and beat-sync math helpers.

export const MIN_BPM = 40;
export const MAX_BPM = 240;
export const MAX_CLICK_VOLUME = 250;
export const DEFAULT_BPM = 120;
export const DEFAULT_BEATS_PER_BAR = 4;

export function clampBpm(bpm: number): number {
  if (!Number.isFinite(bpm)) return DEFAULT_BPM;
  return Math.min(MAX_BPM, Math.max(MIN_BPM, Math.round(bpm)));
}

/**
 * Computes BPM from an array of tap timestamps in milliseconds.
 * Ignores intervals longer than 2.5 seconds (treated as a fresh tap sequence).
 */
export function computeTapTempoBpm(tapsMs: number[]): number | null {
  if (tapsMs.length < 2) return null;
  const intervals: number[] = [];
  for (let i = tapsMs.length - 1; i > 0; i--) {
    const delta = tapsMs[i] - tapsMs[i - 1];
    if (delta <= 0 || delta > 2500) break;
    intervals.push(delta);
    if (intervals.length >= 6) break;
  }
  if (intervals.length === 0) return null;
  const avgMs = intervals.reduce((sum, v) => sum + v, 0) / intervals.length;
  return clampBpm(60000 / avgMs);
}

/**
 * Given a video timestamp, BPM, and Beat-1 anchor offset (in video seconds),
 * returns the next beat's video timestamp and its 0-based index within the bar.
 */
export function computeNextBeatInVideo(params: {
  videoTime: number;
  bpm: number;
  offsetSec: number;
  beatsPerBar?: number;
}): { beatTimeSec: number; beatIndex: number; beatNumber: number } {
  const { videoTime, bpm, offsetSec, beatsPerBar = DEFAULT_BEATS_PER_BAR } = params;
  const safeBpm = clampBpm(bpm);
  const beatDuration = 60 / safeBpm;
  const elapsedFromOffset = videoTime - offsetSec;
  // Find the smallest integer k such that offsetSec + k * beatDuration >= videoTime - 1e-6
  const k = Math.ceil((elapsedFromOffset - 1e-6) / beatDuration);
  const beatTimeSec = offsetSec + k * beatDuration;
  const beatNumber = Math.max(0, k);
  const beatIndex = ((k % beatsPerBar) + beatsPerBar) % beatsPerBar;
  return { beatTimeSec, beatIndex, beatNumber };
}

export interface MetronomeScheduleState {
  enabled: boolean;
  playing: boolean;
  bpm: number;
  rate: number;
  offsetSec: number;
  volume: number; // Percent of the original click level.
  beatsPerBar: number;
  getVideoTime: () => number;
  onBeat?: (beatIndex: number) => void;
}

/**
 * Sample-accurate Web Audio lookahead metronome synced to video playback time & rate.
 */
export class MetronomeScheduler {
  private ctx: AudioContext | null = null;
  private timerId: number | null = null;
  private lastScheduledBeatNumber: number | null = null;
  private state: MetronomeScheduleState;

  constructor(initialState: MetronomeScheduleState) {
    this.state = initialState;
  }

  updateState(next: MetronomeScheduleState) {
    const wasRunning = this.timerId !== null;
    const shouldRun = next.enabled && next.playing;
    this.state = next;

    if (shouldRun && !wasRunning) {
      this.start();
    } else if (!shouldRun && wasRunning) {
      this.stop();
    }
  }

  /** Call when the user seeks, loops, or changes beat offset so the next beat is re-anchored. */
  resync() {
    this.lastScheduledBeatNumber = null;
  }

  async ensureContext(): Promise<AudioContext | null> {
    if (typeof window === "undefined") return null;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.ctx) {
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === "suspended") {
      try {
        await this.ctx.resume();
      } catch {
        // Ignore autoplay restriction until next user gesture
      }
    }
    return this.ctx;
  }

  private start() {
    if (this.timerId !== null) return;
    this.lastScheduledBeatNumber = null;
    void this.ensureContext().then(() => {
      if (!this.state.enabled || !this.state.playing || this.timerId !== null) return;
      this.tick();
      this.timerId = window.setInterval(() => this.tick(), 25);
    });
  }

  stop() {
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
    this.lastScheduledBeatNumber = null;
  }

  dispose() {
    this.stop();
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }

  private tick() {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== "running" || !this.state.enabled || !this.state.playing) return;

    const rate = Math.max(0.25, this.state.rate || 1);
    const lookaheadVideoSec = 0.12 * rate;
    const videoTime = this.state.getVideoTime();
    const beatDuration = 60 / clampBpm(this.state.bpm);

    let { beatTimeSec, beatIndex, beatNumber } = computeNextBeatInVideo({
      videoTime,
      bpm: this.state.bpm,
      offsetSec: this.state.offsetSec,
      beatsPerBar: this.state.beatsPerBar,
    });

    // If we jumped backwards (seek/loop), reset tracking.
    if (this.lastScheduledBeatNumber !== null && beatNumber < this.lastScheduledBeatNumber - 1) {
      this.lastScheduledBeatNumber = null;
    }

    // Schedule any beats falling within the lookahead window.
    let guard = 0;
    while (beatTimeSec <= videoTime + lookaheadVideoSec && guard < 4) {
      guard++;
      if (this.lastScheduledBeatNumber === null || beatNumber > this.lastScheduledBeatNumber) {
        const deltaVideoSec = Math.max(0, beatTimeSec - videoTime);
        const audioTime = ctx.currentTime + deltaVideoSec / rate;
        this.scheduleClick(ctx, audioTime, beatIndex === 0);
        this.lastScheduledBeatNumber = beatNumber;

        const delayMs = Math.max(0, (deltaVideoSec / rate) * 1000);
        const capturedBeat = beatIndex;
        window.setTimeout(() => {
          if (this.state.enabled && this.state.playing) {
            this.state.onBeat?.(capturedBeat);
          }
        }, delayMs);
      }
      beatNumber += 1;
      beatTimeSec += beatDuration;
      beatIndex = ((beatNumber % this.state.beatsPerBar) + this.state.beatsPerBar) % this.state.beatsPerBar;
    }
  }

  private scheduleClick(ctx: AudioContext, when: number, isAccent: boolean) {
    const vol = Math.min(MAX_CLICK_VOLUME, Math.max(0, this.state.volume)) / 100;
    if (vol <= 0.001) return;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = "triangle";
    osc.frequency.setValueAtTime(isAccent ? 1175 : 880, when);

    const peak = (isAccent ? 0.35 : 0.22) * vol;
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.exponentialRampToValueAtTime(peak, when + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.055);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(when);
    osc.stop(when + 0.06);
  }
}
