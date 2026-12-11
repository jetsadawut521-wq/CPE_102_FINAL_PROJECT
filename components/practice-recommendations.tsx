"use client";

import { useEffect, useRef, useState } from "react";
import HeartButton from "@/components/heart-button";
import { groupPracticeRecommendations, pickOtherTrackClips, pickSameSongClips, practiceSong } from "@/lib/practice-recommendations";
import type { VideoItem } from "@/lib/youtube";

const resultsBySong = new Map<string, VideoItem[]>();

interface Props {
  current: VideoItem;
  candidates: VideoItem[];
  language: string;
  likedIds: Set<string>;
  onPlay: (video: VideoItem, candidates: VideoItem[]) => void;
  onToggleLike?: (video: VideoItem) => void;
}

export default function PracticeRecommendations({ current, candidates, language, likedIds, onPlay, onToggleLike }: Props) {
  const tr = (en: string, th: string) => language === "ไทย" ? th : en;
  const rootRef = useRef<HTMLDivElement>(null);
  const [nearViewport, setNearViewport] = useState(false);
  const [remote, setRemote] = useState<VideoItem[]>([]);
  const [loading, setLoading] = useState(false);
  const song = practiceSong(current);
  const query = song.artist && song.primary ? `${song.artist} ${song.primary}`.slice(0, 120) : "";
  const local = groupPracticeRecommendations(current, candidates);
  const shouldSearch = pickSameSongClips(current, local.sameSong).length < 2;
  const combined = groupPracticeRecommendations(current, [...candidates, ...remote]);
  const same = pickSameSongClips(current, combined.sameSong);
  const another = pickOtherTrackClips(local.otherTracks);

  useEffect(() => {
    const root = rootRef.current;
    if (!root || nearViewport) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) setNearViewport(true);
    }, { rootMargin: "320px 0px" });
    observer.observe(root);
    return () => observer.disconnect();
  }, [nearViewport]);

  useEffect(() => {
    if (!nearViewport || !shouldSearch || !query) return;
    const key = query.toLowerCase();
    const cached = resultsBySong.get(key);
    if (cached) {
      setRemote(cached);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    fetch(`/api/youtube/search?q=${encodeURIComponent(query)}&mode=follow`, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return;
        const data = await response.json() as { items?: VideoItem[] };
        if (controller.signal.aborted || !Array.isArray(data.items)) return;
        resultsBySong.set(key, data.items);
        setRemote(data.items);
      })
      .catch(() => { /* The results already available on this page can still be used. */ })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [nearViewport, query, shouldSearch]);

  function cards(videos: VideoItem[]) {
    return <div className="home-cards">
      {videos.map((video) => <article className="repeat-card" key={video.id}>
        <button className="repeat-card-play" type="button" aria-label={tr(`Play ${video.title}`, `เล่น ${video.title}`)}
          onClick={() => onPlay(video, [...combined.sameSong, ...local.otherTracks, current])}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={video.thumbnail || `https://i.ytimg.com/vi/${video.id}/mqdefault.jpg`} alt="" loading="lazy" />
          <i aria-hidden="true">▶</i>
        </button>
        <div className="repeat-card-meta">
          <strong className="youtube-origin" title={video.title}>{video.title}</strong>
          <small className="youtube-origin">{video.channel}</small>
        </div>
        {onToggleLike && <HeartButton liked={likedIds.has(video.id)} onClick={() => onToggleLike(video)} size={23} language={language} />}
      </article>)}
    </div>;
  }

  return <div className="practice-recommendations" ref={rootRef}>
    {(same.length > 0 || loading) && <section className="home-collections discover-more" aria-labelledby="practice-same-song">
      <div className="section-heading"><h2 id="practice-same-song">{tr("Same song, different clip", "เพลงเดิม คลิปอื่น")}</h2></div>
      {same.length > 0 ? cards(same) : <p role="status">{tr("Finding other clips…", "กำลังหาคลิปเพลงเดียวกัน…")}</p>}
    </section>}
    {another.length > 0 && <section className="home-collections discover-more" aria-labelledby="practice-other-tracks">
      <div className="section-heading"><h2 id="practice-other-tracks">{tr("Try another track", "ลองเพลงอื่น")}</h2></div>
      {cards(another)}
    </section>}
  </div>;
}
