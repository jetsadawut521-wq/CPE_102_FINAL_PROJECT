"use client";

import { useEffect, useRef, useState } from "react";
import {
  DEFAULT_BEATS_PER_BAR,
  DEFAULT_BPM,
  MAX_BPM,
  MAX_CLICK_VOLUME,
  MIN_BPM,
  MetronomeScheduler,
  clampBpm,
  computeTapTempoBpm,
} from "@/lib/metronome";

import { readMainMetronome, saveOriginalMetronome } from "@/lib/analysis-storage";
import { clearPersonalTempo, fetchPersonalTempo, readPersonalTempo, savePersonalTempo, type PersonalTempo } from "@/lib/metronome-storage";

const METRONOME_VOLUME_KEY = "muverse:metronome:volume";

interface MetronomePanelProps {
  videoId: string;
  playing: boolean;
  rate: number;
  getVideoTime: () => number;
  currentTime: number;
  seekVersion?: number;
  language?: string;
  /** admin ตั้งค่าที่ปรับอยู่เป็น BPM กลางของคลิปได้ */
  isAdmin?: boolean;
  /** ชื่อคลิป เก็บไว้ในประวัติ BPM กลางให้ admin อ่านง่าย */
  videoTitle?: string;
}

export default function MetronomePanel({
  videoId,
  playing,
  rate,
  getVideoTime,
  currentTime,
  seekVersion = 0,
  language = "English",
  isAdmin = false,
  videoTitle = "",
}: MetronomePanelProps) {
  const th = language === "ไทย";
  const tr = (english: string, thai: string) => (th ? thai : english);

  const [enabled, setEnabled] = useState(false);
  const [bpm, setBpm] = useState(DEFAULT_BPM);
  const [bpmDraft, setBpmDraft] = useState<string | null>(null);
  const [offsetSec, setOffsetSec] = useState(0);
  const [volume, setVolume] = useState(75);
  const [activeBeat, setActiveBeat] = useState<number | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [detectStatus, setDetectStatus] = useState<"idle" | "detecting" | "done" | "error">("idle");
  const [detectMessage, setDetectMessage] = useState("");
  const detectAbortRef = useRef<AbortController | null>(null);

  const settingsChanged = useRef(false);
  const personalTempo = useRef<PersonalTempo | null>(null);
  const [confirmDetect, setConfirmDetect] = useState(false);
  const [originalStep, setOriginalStep] = useState<"idle" | "confirm" | "saving" | "saved" | "error">("idle");
  const tapTimesRef = useRef<number[]>([]);
  const getVideoTimeRef = useRef(getVideoTime);
  getVideoTimeRef.current = getVideoTime;

  const schedulerRef = useRef<MetronomeScheduler | null>(null);

  // Load saved volume once
  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(METRONOME_VOLUME_KEY);
      if (stored === null) return;
      const savedVol = Number(stored);
      if (Number.isFinite(savedVol) && savedVol >= 0 && savedVol <= MAX_CLICK_VOLUME) {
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
    setBpmDraft(null);
    setConfirmDetect(false);
    setOriginalStep("idle");
    settingsChanged.current = false;

    // BPM: ค่าส่วนตัว (ถ้าปรับเอง) ไม่งั้นใช้ค่ากลางจากการวิเคราะห์ครั้งแรก
    // ตำแหน่งจังหวะ: ของผู้ใช้คนนี้ ถ้ายังไม่เคยตั้งใช้จังหวะแรกจากการวิเคราะห์เป็นค่าเริ่มต้น
    let alive = true;
    personalTempo.current = readPersonalTempo(videoId);
    const applyTempo = () => {
      const main = readMainMetronome(videoId);
      const personal = personalTempo.current;
      settingsChanged.current = personal !== null;
      setBpm(clampBpm(personal?.bpm ?? main?.bpm ?? DEFAULT_BPM));
      setOffsetSec(personal?.offsetSec ?? main?.offsetSec ?? 0);
    };
    const onSynced = (event: Event) => {
      if ((event as CustomEvent<string[]>).detail.includes(videoId)) applyTempo();
    };
    applyTempo();
    void fetchPersonalTempo(videoId).then((personal) => {
      if (!alive || personal === undefined) return;
      personalTempo.current = personal;
      applyTempo();
    });
    window.addEventListener("muverse:analysis-synced", onSynced);
    return () => {
      alive = false;
      detectAbortRef.current?.abort();
      window.removeEventListener("muverse:analysis-synced", onSynced);
    };
  }, [videoId]);

  function saveTempo(nextBpm: number, nextOffset = offsetSec) {
    settingsChanged.current = true;
    setOriginalStep("idle");
    setBpm(nextBpm);
    setOffsetSec(nextOffset);
    const mainBpm = readMainMetronome(videoId)?.bpm ?? DEFAULT_BPM;
    const personal: PersonalTempo = { bpm: nextBpm !== mainBpm ? nextBpm : null, offsetSec: nextOffset };
    personalTempo.current = personal;
    savePersonalTempo(videoId, personal);
  }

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
      saveTempo(detected);
    }
  }

  function anchorBeatOneHere() {
    const t = getVideoTimeRef.current();
    saveTempo(bpm, Number((Number.isFinite(t) ? t : currentTime).toFixed(3)));
    schedulerRef.current?.resync();
  }

  function nudgeOffset(deltaSec: number) {
    saveTempo(bpm, Number((offsetSec + deltaSec).toFixed(3)));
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
      if (ac.signal.aborted) return;
      try {
        const res = await fetch(`/api/youtube/audio-highlights?v=${encodeURIComponent(videoId)}&tempo=1`, {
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
          settingsChanged.current = false;
          setBpm(nextBpm);
          setOffsetSec(nextOffset);
          personalTempo.current = null;
          clearPersonalTempo(videoId);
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
            <div className="yp-metronome__bpm-label" role="group" aria-label="BPM">
              <span>BPM</span>
              <div className="yp-metronome__stepper">
                <button
                  type="button"
                  aria-label={tr("Decrease BPM", "ลด BPM")}
                  onClick={() => saveTempo(clampBpm(bpm - 1))}
                >
                  −
                </button>
                <input
                  type="number"
                  inputMode="numeric"
                  min={MIN_BPM}
                  max={MAX_BPM}
                  value={bpmDraft ?? bpm}
                  aria-label="BPM"
                  onChange={(event) => setBpmDraft(event.currentTarget.value)}
                  onBlur={(event) => {
                    const value = event.currentTarget.valueAsNumber;
                    if (bpmDraft !== null && Number.isFinite(value)) saveTempo(clampBpm(value));
                    setBpmDraft(null);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                      event.preventDefault();
                      event.currentTarget.blur();
                    } else if (event.key === "Escape") {
                      setBpmDraft(null);
                    }
                  }}
                />
                <button
                  type="button"
                  aria-label={tr("Increase BPM", "เพิ่ม BPM")}
                  onClick={() => saveTempo(clampBpm(bpm + 1))}
                >
                  +
                </button>
              </div>
            </div>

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
            onChange={(e) => saveTempo(clampBpm(Number(e.target.value)))}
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
              onClick={() => {
                // Ask first when it would replace the BPM / beat 1 this user set themselves.
                if (personalTempo.current) setConfirmDetect(true);
                else void detectFromAudio();
              }}
              aria-expanded={confirmDetect || undefined}
              title={tr("Use the audio analyzer to estimate BPM and song start", "ใช้ตัววิเคราะห์เสียงช่วยหา BPM และจุดเริ่มเพลง")}
            >
              {detectStatus === "detecting" ? tr("Detecting…", "กำลังวิเคราะห์…") : tr("Auto-detect BPM", "หา BPM อัตโนมัติ")}
            </button>
            {confirmDetect && <div className="yp-metronome__confirm" role="alertdialog" aria-labelledby="yp-metronome-confirm-text">
              <p id="yp-metronome-confirm-text">{tr(
                "Replace your BPM and beat 1 with the detected values? Your current settings will be removed.",
                "แทนที่ BPM และจังหวะที่ 1 ที่คุณตั้งไว้ด้วยค่าที่ตรวจได้ไหม? ค่าที่ตั้งไว้จะถูกลบ")}</p>
              <button type="button" onClick={() => { setConfirmDetect(false); void detectFromAudio(); }}>{tr("Replace", "แทนที่")}</button>
              <button type="button" autoFocus onClick={() => setConfirmDetect(false)}>{tr("Keep mine", "ใช้ค่าเดิมของฉัน")}</button>
            </div>}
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
                    saveTempo(bpm, 0);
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
            {isAdmin && (() => {
              const main = readMainMetronome(videoId);
              const differs = !main || main.bpm !== bpm || Math.abs(main.offsetSec - offsetSec) > 0.005;
              if (originalStep === "saved") return <small className="yp-metronome__original-msg" role="status">{tr("Saved as the Original BPM.", "ตั้งเป็น BPM กลางแล้ว")}</small>;
              if (!differs && originalStep !== "error") return null;
              if (originalStep === "confirm" || originalStep === "saving") return <div className="yp-metronome__confirm" role="alertdialog" aria-labelledby="yp-metronome-original-text">
                <p id="yp-metronome-original-text">{tr(
                  `Use ${bpm} BPM with beat 1 at ${offsetSec.toFixed(2)}s for everyone? People who set their own BPM keep it. The current value is kept in the admin history.`,
                  `ใช้ ${bpm} BPM จังหวะ 1 ที่ ${offsetSec.toFixed(2)} วิ เป็นค่ากลางของทุกคนไหม? คนที่ตั้ง BPM เองยังใช้ค่าของตัวเอง ค่าเดิมเก็บในประวัติของ admin`)}</p>
                <button type="button" disabled={originalStep === "saving"} onClick={() => {
                  setOriginalStep("saving");
                  void saveOriginalMetronome(videoId, bpm, offsetSec, videoTitle).then((ok) => {
                    if (!ok) { setOriginalStep("error"); return; }
                    clearPersonalTempo(videoId);
                    personalTempo.current = null;
                    settingsChanged.current = false;
                    setOriginalStep("saved");
                  });
                }}>{tr("Set as Original", "ตั้งเป็นค่ากลาง")}</button>
                <button type="button" autoFocus onClick={() => setOriginalStep("idle")}>{tr("Cancel", "ยกเลิก")}</button>
              </div>;
              return <>
                {originalStep === "error" && <small className="yp-metronome__original-msg is-error" role="alert">{tr("Could not save. Try again.", "บันทึกไม่สำเร็จ ลองอีกครั้ง")}</small>}
                <button type="button" className="yp-metronome__original" onClick={() => setOriginalStep("confirm")}>
                  {tr("Set as Original BPM (admin)", "ตั้งเป็น BPM กลาง (admin)")}</button>
              </>;
            })()}
            <label className="yp-metronome__volume">
              <span>{tr("Click vol", "เสียงคลิก")} {volume}%</span>
              <input
                type="range"
                min={0}
                max={MAX_CLICK_VOLUME}
                aria-valuetext={`${volume}%`}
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
