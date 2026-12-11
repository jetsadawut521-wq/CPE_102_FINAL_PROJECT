"use client";

import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { loadYouTubeApi, youtubePlaybackStart, YT_STATE, type YTEvent, type YTPlayer } from "@/lib/youtube";

export interface FormationPlayback {
  playable: boolean;
  time: number;
  duration: number;
  playing: boolean;
}

export interface FormationPreviewControls {
  play(time: number): void;
  pause(): void;
}

interface Props {
  ref: Ref<FormationPreviewControls>;
  videoId: string;
  initialTime: number;
  initialVolume: number;
  seekRequest: { time: number } | null;
  language: string;
  onPlayback: (playback: FormationPlayback) => void;
}

export default function FormationVideoPreview({ ref, videoId, initialTime, initialVolume, seekRequest, language, onPlayback }: Props) {
  const tr = (en: string, th: string) => language === "ไทย" ? th : en;
  const hostRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<YTPlayer | null>(null);
  const playRef = useRef<((time: number) => void) | null>(null);
  const seekRef = useRef<((time: number) => void) | null>(null);
  const startRef = useRef(initialTime);
  const volumeRef = useRef(initialVolume);
  const readVolumeAfter = useRef(0);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [volume, setVolume] = useState(initialVolume);

  const applyVolume = useCallback((value: number) => {
    const player = playerRef.current;
    if (!player) return;
    volumeRef.current = value;
    setVolume(value);
    readVolumeAfter.current = performance.now() + 300;
    player.setVolume(value);
    if (value === 0) player.mute();
    else player.unMute();
  }, []);

  useImperativeHandle(ref, () => ({
    play: (time) => playRef.current?.(time),
    pause: () => playerRef.current?.pauseVideo?.(),
  }), []);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let cancelled = false;
    let ready = false;
    let playable = false;
    let playing = false;
    let hasStarted = false;
    let ended = false;
    let queuedTime = startRef.current;
    let pendingSeek: { time: number; until: number } | null = null;
    let last: FormationPlayback | undefined;

    function hideCaptions() {
      if (cancelled) return;
      try {
        playerRef.current?.unloadModule?.("captions");
        playerRef.current?.unloadModule?.("cc");
      } catch {
        // The caption module can be unavailable while YouTube changes playback state.
      }
    }

    function report() {
      const player = playerRef.current;
      if (!ready || !player || cancelled) return;
      if (playable && performance.now() >= readVolumeAfter.current) {
        const actualVolume = player.isMuted() ? 0 : player.getVolume();
        if (Number.isFinite(actualVolume) && actualVolume !== volumeRef.current) {
          volumeRef.current = actualVolume;
          setVolume(actualVolume);
        }
      }
      const actual = hasStarted ? player.getCurrentTime() : queuedTime;
      if (pendingSeek && (Math.abs(actual - pendingSeek.time) < .4 || performance.now() >= pendingSeek.until)) pendingSeek = null;
      const next = {
        playable,
        time: pendingSeek?.time ?? actual,
        duration: player.getDuration() || 0,
        playing,
      };
      if (!Number.isFinite(next.time)) return;
      if (last?.time === next.time && last.duration === next.duration && last.playing === next.playing && last.playable === next.playable) return;
      last = next;
      onPlayback(next);
    }

    seekRef.current = (time) => {
      const player = playerRef.current;
      if (!playable || !player || cancelled) return;
      if (hasStarted && !ended) {
        pendingSeek = { time, until: performance.now() + 1500 };
        player.seekTo(time, true);
      } else {
        hasStarted = false;
        ended = false;
        queuedTime = time;
        pendingSeek = null;
        player.cueVideoById({ videoId, startSeconds: time });
      }
      report();
    };

    playRef.current = (time) => {
      const player = playerRef.current;
      if (!playable || !player || cancelled) return;
      const restart = ended || (hasStarted && player.getPlayerState() === YT_STATE.ENDED);
      const start = restart ? 0 : youtubePlaybackStart(time, player.getDuration());
      if (!hasStarted) {
        queuedTime = start;
        player.loadVideoById({ videoId, startSeconds: start });
      } else {
        const actual = player.getCurrentTime();
        if (restart || !Number.isFinite(actual) || Math.abs(actual - start) > .15) {
          pendingSeek = { time: start, until: performance.now() + 1500 };
          player.seekTo(start, true);
        }
        player.playVideo();
      }
      report();
    };

    loadYouTubeApi().then(() => {
      if (cancelled || !window.YT) return;
      const mount = document.createElement("div");
      host.appendChild(mount);
      playerRef.current = new window.YT.Player(mount, {
        width: "100%",
        height: "100%",
        videoId,
        playerVars: {
          autoplay: 0,
          controls: 0,
          fs: 0,
          iv_load_policy: 3,
          rel: 0,
          playsinline: 1,
          start: Math.floor(startRef.current),
          origin: window.location.origin,
        },
        events: {
          onReady: () => {
            if (cancelled) return;
            ready = true;
            playable = true;
            applyVolume(volumeRef.current);
            hideCaptions();
            setReady(true);
            report();
          },
          onStateChange: ({ data }: YTEvent) => {
            if (cancelled) return;
            if (data === YT_STATE.ENDED) {
              ended = true;
              pendingSeek = null;
            }
            if (data === YT_STATE.PLAYING) {
              if (!hasStarted) applyVolume(volumeRef.current);
              playing = true;
              hasStarted = true;
              ended = false;
            } else if (data !== YT_STATE.BUFFERING) {
              playing = false;
            }
            if (data === YT_STATE.PLAYING || data === YT_STATE.PAUSED) hideCaptions();
            report();
          },
          onError: () => {
            if (cancelled) return;
            playable = false;
            playing = false;
            report();
            setFailed(true);
          },
        },
      });
    }).catch(() => { if (!cancelled) setFailed(true); });

    const timer = window.setInterval(report, 120);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      playerRef.current?.destroy();
      playerRef.current = null;
      playRef.current = null;
      seekRef.current = null;
      host.replaceChildren();
    };
  }, [videoId, onPlayback, applyVolume]);

  useEffect(() => {
    if (ready && seekRequest) seekRef.current?.(seekRequest.time);
  }, [ready, seekRequest]);

  return (
    <div className="formation-studio__video">
      <div className="formation-studio__video-frame" ref={hostRef} />
      <label className="formation-studio__video-volume">
        <span>{tr("Clip volume", "เสียงคลิป")}</span>
        <input type="range" min={0} max={100} step={1} value={volume} disabled={!ready || failed}
          aria-valuetext={`${volume}%`} onChange={(event) => applyVolume(event.target.valueAsNumber)} />
        <output aria-hidden="true">{volume}%</output>
      </label>
      {failed && <p className="formation-studio__error" role="status">{tr("This clip could not play in the preview.", "เล่นคลิปนี้ในหน้าทดสอบไม่ได้")}</p>}
    </div>
  );
}
