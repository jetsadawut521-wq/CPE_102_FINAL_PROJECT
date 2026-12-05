"use client";

import { useEffect, useRef, useState } from "react";
import {
  DEFAULT_BEATS_PER_BAR,
  DEFAULT_BPM,
  MAX_BPM,
  MIN_BPM,
  MetronomeScheduler,
  clampBpm,
  computeTapTempoBpm,
} from "@/lib/metronome";

const METRONOME_VOLUME_KEY = "muverse:metronome:volume";
const metronomeVideoKey = (videoId: string) => `muverse:metronome:${videoId}`;

interface MetronomePanelProps {
  videoId: string;
  playing: boolean;
  rate: number;
  getVideoTime: () => number;
  currentTime: number;
  seekVersion?: number;
  language?: string;
}

export default function MetronomePanel({
  videoId,
  playing,
  rate,
  getVideoTime,
  currentTime,
  seekVersion = 0,
  language = "English",
}: MetronomePanelProps) {
  const th = language === "ไทย";
  const tr = (english: string, thai: string) => (th ? thai : english);

  const [enabled, setEnabled] = useState(false);
  const [bpm, setBpm] = useState(DEFAULT_BPM);
  const [offsetSec, setOffsetSec] = useState(0);
  const [volume, setVolume] = useState(75);
  const [activeBeat, setActiveBeat] = useState<number | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [detectStatus, setDetectStatus] = useState<"idle" | "detecting" | "done" | "error">("idle");
  const [detectMessage, setDetectMessage] = useState("");
  const detectAbortRef = useRef<AbortController | null>(null);

  const tapTimesRef = useRef<number[]>([]);
  const getVideoTimeRef = useRef(getVideoTime);
  getVideoTimeRef.current = getVideoTime;

  const schedulerRef = useRef<MetronomeScheduler | null>(null);

  // Load saved volume once
  useEffect(() => {
    try {
      const savedVol = Number(window.localStorage.getItem(METRONOME_VOLUME_KEY));
      if (Number.isFinite(savedVol) && savedVol >= 0 && savedVol <= 100) {
        setVolume(savedVol);
      }
    } catch {
      // Ignore storage errors
    }
  }, []);

  // Load per-video BPM & beat offset when videoId changes
  useEffect(() => {
    detectAbortRef.current?.abort();
    detectAbortRef.current = null;
    setDetectStatus("idle");
    setDetectMessage("");
    setActiveBeat(null);
    try {
      const raw = window.localStorage.getItem(metronomeVideoKey(videoId));
      if (raw) {
        const parsed = JSON.parse(raw) as { bpm?: unknown; offsetSec?: unknown };
        setBpm(typeof parsed.bpm === "number" ? clampBpm(parsed.bpm) : DEFAULT_BPM);
        setOffsetSec(typeof parsed.offsetSec === "number" && Number.isFinite(parsed.offsetSec) ? parsed.offsetSec : 0);
        return;
      }
    } catch {
      // Ignore storage errors
    }
    setBpm(DEFAULT_BPM);
    setOffsetSec(0);
  }, [videoId]);

  // Persist per-video settings
  useEffect(() => {
    try {
      window.localStorage.setItem(
        metronomeVideoKey(videoId),
        JSON.stringify({ bpm, offsetSec: Number(offsetSec.toFixed(3)) }),
      );
    } catch {
      // Ignore storage errors
    }
  }, [videoId, bpm, offsetSec]);

  // Persist volume
  useEffect(() => {
    try {
      window.localStorage.setItem(METRONOME_VOLUME_KEY, String(volume));
    } catch {
      // Ignore storage errors
    }
  }, [volume]);

  // Initialize & dispose Web Audio scheduler
  useEffect(() => {
    const scheduler = new MetronomeScheduler({
      enabled: false,
      playing: false,
      bpm: DEFAULT_BPM,
      rate: 1,
      offsetSec: 0,
      volume: 75,
      beatsPerBar: DEFAULT_BEATS_PER_BAR,
      getVideoTime: () => getVideoTimeRef.current(),
      onBeat: (beatIndex) => setActiveBeat(beatIndex),
    });
    schedulerRef.current = scheduler;
    return () => {
      scheduler.dispose();
      schedulerRef.current = null;
    };
  }, []);

  // Sync scheduler state whenever controls or video playback state change
  useEffect(() => {
    if (!enabled || !playing) {
      setActiveBeat(null);
    }
    schedulerRef.current?.updateState({
      enabled,
      playing,
      bpm,
      rate,
      offsetSec,
      volume,
      beatsPerBar: DEFAULT_BEATS_PER_BAR,
      getVideoTime: () => getVideoTimeRef.current(),
      onBeat: (beatIndex) => setActiveBeat(beatIndex),
    });
  }, [enabled, playing, bpm, rate, offsetSec, volume]);

  // Re-anchor beat phase on seek / loop / offset change
  useEffect(() => {
    schedulerRef.current?.resync();
  }, [seekVersion, offsetSec, bpm, videoId]);

  function toggleEnabled() {
    const next = !enabled;
    if (next) {
      void schedulerRef.current?.ensureContext();
      setExpanded(true);
    }
    setEnabled(next);
  }

  function handleTapTempo() {
    const now = performance.now();
    const prev = tapTimesRef.current;
    const last = prev[prev.length - 1];
    const nextTaps = last && now - last > 2500 ? [now] : [...prev.slice(-7), now];
    tapTimesRef.current = nextTaps;
    const detected = computeTapTempoBpm(nextTaps);
    if (detected !== null) {
      setBpm(detected);
    }
  }

  function anchorBeatOneHere() {
    const t = getVideoTimeRef.current();
    setOffsetSec(Number((Number.isFinite(t) ? t : currentTime).toFixed(3)));
    schedulerRef.current?.resync();
  }

  function nudgeOffset(deltaSec: number) {
    setOffsetSec((prev) => Number((prev + deltaSec).toFixed(3)));
    schedulerRef.current?.resync();
  }

  async function detectFromAudio() {
    detectAbortRef.current?.abort();
    const ac = new AbortController();
    detectAbortRef.current = ac;
    setDetectStatus("detecting");
    setDetectMessage(tr("Analyzing audio…", "กำลังวิเคราะห์เสียง…"));
    const started = Date.now();

    const poll = async (): Promise<void> => {
      try {
        const res = await fetch(`/api/youtube/audio-highlights?v=${encodeURIComponent(videoId)}`, {
          signal: AbortSignal.any([ac.signal, AbortSignal.timeout(8000)]),
          cache: "no-store",
        });
        if (!res.ok) throw new Error("Audio service unavailable");
        const data = (await res.json()) as {
          status?: string;
          engine?: string;
          tempo?: { bpm?: number; firstBeatSec?: number; songStartSec?: number };
        };
        if (ac.signal.aborted) return;

        const maxWaitMs = data.engine === "fast" ? 30000 : 210000;
        if (["queued", "processing", "busy"].includes(data.status ?? "") && Date.now() - started < maxWaitMs) {
          await new Promise((r) => setTimeout(r, 2000));
          if (!ac.signal.aborted) await poll();
          return;
        }

        if (data.status === "ready" && data.tempo && typeof data.tempo.bpm === "number") {
          const nextBpm = clampBpm(data.tempo.bpm);
          const nextOffset = typeof data.tempo.firstBeatSec === "number" ? data.tempo.firstBeatSec : 0;
          setBpm(nextBpm);
          setOffsetSec(nextOffset);
          schedulerRef.current?.resync();
          setDetectStatus("done");
          setDetectMessage(
            tr(
              `Detected ${nextBpm} BPM · Beat 1 at ${nextOffset.toFixed(2)}s`,
              `ตรวจพบ ${nextBpm} BPM · จังหวะ 1 ที่ ${nextOffset.toFixed(2)} วิ`,
            ),
          );
          return;
        }

        setDetectStatus("error");
        setDetectMessage(
          data.status === "disabled"
            ? tr("Audio worker not configured — use Tap or Set Beat 1.", "ยังไม่ได้ตั้งค่าตัววิเคราะห์เสียง — ใช้ปุ่มแตะจังหวะหรือตั้งจังหวะ 1 เอง")
            : tr("Could not detect BPM automatically — use Tap or Set Beat 1.", "ไม่สามารถตรวจจับ BPM อัตโนมัติได้ — ใช้ปุ่มแตะจังหวะหรือตั้งจังหวะ 1 เอง"),
        );
      } catch {
        if (!ac.signal.aborted) {
          setDetectStatus("error");
          setDetectMessage(tr("Audio worker unreachable — use Tap or Set Beat 1.", "เชื่อมต่อตัววิเคราะห์เสียงไม่ได้ — ใช้ปุ่มแตะจังหวะหรือตั้งจังหวะ 1 เอง"));
        }
      }
    };

    void poll();
  }

  const effectiveBpm = Math.round(bpm * rate);

  return (
    <section className="yp-metronome" aria-label={tr("Metronome", "เมโทรนอม")}>
      <div className="yp-metronome__header">
        <button
          type="button"
          className={`yp-tool-pill yp-metronome__toggle ${enabled ? "is-active" : ""}`}
          aria-pressed={enabled}
          onClick={toggleEnabled}
        >
          <span>{enabled ? "●" : "○"}</span>
          <span>{tr("Metronome", "เมโทรนอม")}</span>
          <span className="yp-metronome__badge">{bpm} BPM</span>
        </button>

        <div className="yp-metronome__beats" aria-label={tr("Beat indicator", "ตัวนับจังหวะ")}>
          {Array.from({ length: DEFAULT_BEATS_PER_BAR }, (_, idx) => (
            <span
              key={idx}
              className={`yp-metronome__dot ${activeBeat === idx ? (idx === 0 ? "is-accent" : "is-active") : ""}`}
            >
              {idx + 1}
            </span>
          ))}
        </div>

        <button
          type="button"
          className="yp-metronome__expand"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? tr("Hide", "ซ่อน") : tr("Tune", "ปรับ")}
        </button>
      </div>

      {expanded && (
        <div className="yp-metronome__body">
          <div className="yp-metronome__bpm-row">
            <label className="yp-metronome__bpm-label">
              <span>BPM</span>
              <div className="yp-metronome__stepper">
                <button
                  type="button"
                  aria-label={tr("Decrease BPM", "ลด BPM")}
                  onClick={() => setBpm((v) => clampBpm(v - 1))}
                >
                  −
                </button>
                <input
                  type="number"
                  min={MIN_BPM}
                  max={MAX_BPM}
                  value={bpm}
                  aria-label="BPM"
                  onChange={(e) => setBpm(clampBpm(Number(e.target.value)))}
                />
                <button
                  type="button"
                  aria-label={tr("Increase BPM", "เพิ่ม BPM")}
                  onClick={() => setBpm((v) => clampBpm(v + 1))}
                >
                  +
                </button>
              </div>
            </label>

            <button
              type="button"
              className="yp-metronome__tap"
              onClick={handleTapTempo}
              title={tr("Tap repeatedly to match the song tempo", "แตะตามจังหวะเพลงเพื่อหาค่า BPM")}
            >
              {tr("Tap", "แตะจังหวะ")}
            </button>
          </div>

          <input
            type="range"
            className="yp-metronome__slider"
            min={MIN_BPM}
            max={MAX_BPM}
            value={bpm}
            aria-label={tr("Metronome BPM slider", "แถบปรับ BPM")}
            onChange={(e) => setBpm(clampBpm(Number(e.target.value)))}
          />

          <div className="yp-metronome__sync-row">
            <button
              type="button"
              className="yp-metronome__beat1"
              onClick={anchorBeatOneHere}
              title={tr("Set Beat 1 to the current video timestamp", "ตั้งจังหวะที่ 1 ณ เวลาปัจจุบันของคลิป")}
            >
              {tr("Set Beat 1 here", "ตั้งจังหวะ 1 ที่นี่")}
            </button>
            <button
              type="button"
              className="yp-metronome__detect"
              disabled={detectStatus === "detecting"}
              onClick={detectFromAudio}
              title={tr("Use the audio analyzer to estimate BPM and song start", "ใช้ตัววิเคราะห์เสียงช่วยหา BPM และจุดเริ่มเพลง")}
            >
              {detectStatus === "detecting" ? tr("Detecting…", "กำลังวิเคราะห์…") : tr("Auto-detect BPM", "หา BPM อัตโนมัติ")}
            </button>
            <div className="yp-metronome__nudge">
              <button type="button" onClick={() => nudgeOffset(-0.01)} title="-10ms">
                −10ms
              </button>
              <button type="button" onClick={() => nudgeOffset(0.01)} title="+10ms">
                +10ms
              </button>
              {offsetSec !== 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setOffsetSec(0);
                    schedulerRef.current?.resync();
                  }}
                  title={tr("Reset Beat 1 offset", "รีเซ็ตจุดเริ่มจังหวะ")}
                >
                  {tr("Reset", "รีเซ็ต")}
                </button>
              )}
            </div>
          </div>

          {detectMessage && (
            <small className={`yp-metronome__detect-msg is-${detectStatus}`} role="status">
              {detectMessage}
            </small>
          )}

          <div className="yp-metronome__footer">
            <small className="yp-metronome__status">
              {rate !== 1
                ? tr(`Speed ×${rate} → ${effectiveBpm} BPM`, `ความเร็ว ×${rate} → ${effectiveBpm} BPM`)
                : tr(`Beat 1 offset: ${offsetSec.toFixed(2)}s`, `จุดเริ่มจังหวะ 1: ${offsetSec.toFixed(2)} วิ`)}
              {enabled && !playing ? ` · ${tr("Waiting for video play", "รอคลิปเล่น")}` : ""}
            </small>
            <label className="yp-metronome__volume">
              <span>{tr("Click vol", "เสียงคลิก")}</span>
              <input
                type="range"
                min={0}
                max={100}
                value={volume}
                onChange={(e) => setVolume(Number(e.target.value))}
              />
            </label>
          </div>
        </div>
      )}
    </section>
  );
}
