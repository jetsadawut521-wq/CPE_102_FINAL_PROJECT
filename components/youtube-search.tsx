"use client";
// components/youtube-search.tsx
// ช่องค้นหา + ตัวกรองประเภท (ทั้งหมด / เต้นตาม / สอนเต้น) + รายการผลลัพธ์

import { useCallback, useEffect, useId, useRef, useState, type Ref } from "react";
import { createPortal } from "react-dom";
import HeartButton from "@/components/heart-button";
import { formatTime, type SearchMode, type VideoItem } from "@/lib/youtube";
import { practiceSong } from "@/lib/practice-recommendations";
import { practiceVideoType } from "@/lib/search/search-category";

interface Props {
  language?: string;
  inputRef?: Ref<HTMLInputElement>;
  inline?: boolean;
  inlineActive?: boolean;
  inlineResultsOnPage?: boolean;
  browseVideos?: VideoItem[];
  onOpenInlinePage?: (query: string) => void;
  onInlineQueryChange?: (query: string | null) => void;
  activeId?: string;
  onSelect: (video: VideoItem, results: VideoItem[]) => void;
  /** กดปุ่ม “+ playlist” ที่ผลลัพธ์ */
  onAdd?: (video: VideoItem) => void;
  /** id คลิปที่กดหัวใจไว้แล้ว */
  likedIds?: Set<string>;
  /** กดหัวใจที่ผลลัพธ์ (เข้า/ออกจาก playlist “ถูกใจ”) */
  onToggleLike?: (video: VideoItem) => void;
}

const MODES: { value: SearchMode; label: string }[] = [
  { value: "all", label: "All" },
  { value: "follow", label: "Dance Performance" },
  { value: "practice", label: "Practice" },
];

const PRACTICE_MODES = [
  { value: "all", en: "All videos", th: "วิดีโอทั้งหมด" },
  { value: "performance", en: "Performance Stage", th: "การแสดงบนเวที" },
  { value: "practice", en: "Dance Practice", th: "ซ้อมเต้น" },
] as const;

const CLIP_LABELS = {
  practice: ["Dance Practice", "ซ้อมเต้น"],
  performance: ["Performance Stage", "การแสดงบนเวที"],
  music: ["Music Video", "มิวสิกวิดีโอ"],
} as const;

const videoType = (video: VideoItem) => video.practiceType ?? practiceVideoType(video.title, video.id);

export default function YouTubeSearch({ language = "English", inputRef, inline = false, inlineActive = true, inlineResultsOnPage = false, browseVideos = [], onOpenInlinePage, onInlineQueryChange, activeId, onSelect, onAdd, likedIds, onToggleLike }: Props) {
  const th = language === "ไทย";
  const filterName = useId();
  const [query, setQuery] = useState("");
  const [submittedQuery, setSubmittedQuery] = useState("");
  const [mode, setMode] = useState<SearchMode>("all");
  const [results, setResults] = useState<VideoItem[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resultsOpen, setResultsOpen] = useState(false);
  const [inlineResultsTarget, setInlineResultsTarget] = useState<HTMLElement | null>(null);
  const [shuffledBrowse, setShuffledBrowse] = useState<VideoItem[] | null>(null);
  const showSearch = resultsOpen && (!inline || inlineActive);
  const showBrowse = inlineResultsOnPage && !showSearch;
  const visibleResults = showBrowse ? (shuffledBrowse ?? browseVideos).filter((video) => mode === "all" || videoType(video) === mode) : results;
  const openResult = (video: VideoItem) => { onSelect(video, visibleResults ?? [video]); if (!inlineResultsOnPage) setResultsOpen(false); };

  useEffect(() => {
    if (!inlineResultsOnPage) return;
    const shuffled = [...browseVideos];
    for (let index = shuffled.length - 1; index > 0; index--) {
      const swap = Math.floor(Math.random() * (index + 1));
      [shuffled[index], shuffled[swap]] = [shuffled[swap], shuffled[index]];
    }
    setShuffledBrowse(shuffled);
  }, [inlineResultsOnPage, browseVideos]);

  const rootRef = useRef<HTMLElement>(null);
  const inlineResultsTargetRef = useRef<HTMLElement | null>(null);
  const inlineResultsOnPageRef = useRef(inlineResultsOnPage);
  inlineResultsOnPageRef.current = inlineResultsOnPage;
  const request = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const lastSearch = useRef<string | null>(null);
  useEffect(() => {
    if (!inline) return;
    const target = document.getElementById("practice-search-results-host");
    inlineResultsTargetRef.current = target;
    setInlineResultsTarget(target);
  }, [inline, inlineActive, inlineResultsOnPage]);
  const closeResults = useCallback(() => {
    setResultsOpen(false);
    onInlineQueryChange?.(null);
    if (inline && window.history.state?.mv) {
      window.history.replaceState({
        ...window.history.state,
        mv: { ...window.history.state.mv, practiceSearchQuery: null },
      }, "");
    }
  }, [inline, onInlineQueryChange]);
  useEffect(() => () => controller.current?.abort(), []);

  useEffect(() => {
    if (!resultsOpen || (inline && !inlineActive)) return;
    const onPointerDown = (event: PointerEvent) => {
      // Results rendered as part of the practice page stay visible when the
      // user clicks elsewhere on that page; only the close button/Escape hides them.
      if (inline && inlineResultsOnPageRef.current) return;
      if (event.target instanceof Node && !rootRef.current?.contains(event.target) && !inlineResultsTargetRef.current?.contains(event.target)) {
        closeResults();
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeResults();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [resultsOpen, inline, inlineActive, closeResults]);

  const fetchSearchResults = useCallback(async (q: string, nextMode: SearchMode) => {
    lastSearch.current = q;
    setSubmittedQuery(q);
    setMode(nextMode);
    setResultsOpen(true);
    const requestId = ++request.current;
    controller.current?.abort();
    const ac = new AbortController();
    controller.current = ac;
    setResults(null);
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/youtube/search?q=${encodeURIComponent(q)}&mode=${nextMode}`, { signal: ac.signal });
      const json = await res.json();
      if (!res.ok) throw new Error(th ? json.error ?? "ค้นหาไม่สำเร็จ"
        : String(json.error ?? "").includes("YOUTUBE_API_KEY") ? "YOUTUBE_API_KEY is not set in .env.local." : "Search failed. Try again.");
      if (requestId === request.current) setResults(json.items);
    } catch (err) {
      if (requestId !== request.current || ac.signal.aborted) return;
      setError(err instanceof Error ? err.message : th ? "ค้นหาไม่สำเร็จ" : "Search failed. Try again.");
      setResults(null);
    } finally {
      if (requestId === request.current) setLoading(false);
    }
  }, [th]);

  useEffect(() => {
    if (!inline) return;
    const restoreSearch = () => {
      const viewState = window.history.state?.mv;
      const activeQuery = viewState?.practiceSearchQuery;
      setResultsOpen(Boolean(activeQuery));
      if (activeQuery) {
        setQuery(activeQuery);
        if (activeQuery !== lastSearch.current) void fetchSearchResults(activeQuery, "all");
      } else if (viewState?.view === "home") {
        setQuery("");
      }
    };
    restoreSearch();
    window.addEventListener("popstate", restoreSearch);
    return () => window.removeEventListener("popstate", restoreSearch);
  }, [inline, fetchSearchResults]);

  function search(nextMode: SearchMode = onOpenInlinePage ? "all" : mode, q = query.trim()) {
    if (!q) return;
    if (onOpenInlinePage) {
      onOpenInlinePage(q);
    } else if (inline) {
      onInlineQueryChange?.(q);
      if (window.history.state?.mv) {
        const nextState = { ...window.history.state, mv: { ...window.history.state.mv, practiceSearchQuery: q } };
        if (window.history.state.mv.practiceSearchQuery) window.history.replaceState(nextState, "");
        else window.history.pushState(nextState, "");
      }
    }
    void fetchSearchResults(q, nextMode);
  }

  const resultsPanel = showSearch || showBrowse ? <div className={inline ? (inlineResultsOnPage ? "practice-page-results" : "header-search-results practice-search-results") : "header-search-results"}>
    {inline && showSearch && <div className="practice-results-heading"><p>{th ? `ผลลัพธ์สำหรับ “${submittedQuery}”` : `Results for “${submittedQuery}”`}</p></div>}
    <div className={inline ? "practice-results-filters" : "header-search-results__top"}>
      <fieldset aria-label={th ? "ประเภทวิดีโอ" : "Video type"}>
        {(inline ? PRACTICE_MODES.map((m) => ({ value: m.value, label: th ? m.th : m.en })) : MODES).map((m) => (
          <label key={m.value}>
            <input
              type="radio"
              name={filterName}
              checked={mode === m.value}
              onChange={() => {
                setMode(m.value);
                if (showSearch) void search(m.value, submittedQuery);
              }}
            />{" "}{!inline && th ? ({ all: "ทั้งหมด", follow: "เต้นตาม", practice: "ฝึกเต้น", tutorial: "สอนเต้น", performance: "การแสดงบนเวที", music: "มิวสิกวิดีโอ" }[m.value]) : m.label}
          </label>
        ))}
      </fieldset>
      {showSearch && <button className="header-search-results__close" type="button" onClick={closeResults} aria-label={th ? "ปิดผลการค้นหา" : "Close search results"} title={th ? "ปิดผลการค้นหา" : "Close search results"}>×</button>}
    </div>

    {showSearch && loading && <p role="status">{th ? "กำลังค้นหา…" : "Searching…"}</p>}
    {showSearch && error && <p role="alert">{error}</p>}
    {(showBrowse || !loading) && visibleResults?.length === 0 && <p>{showBrowse
      ? (th ? "ค้นหาจากช่องด้านบนเพื่อดูคลิปประเภทนี้" : "Search above to find videos in this category.")
      : (th ? "ไม่พบคลิปที่ตรงกับตัวกรองนี้ ลองเลือกประเภทอื่นหรือเปลี่ยนคำค้นหา" : "No videos match this filter. Try another category or search term.")}</p>}

    {onAdd && results && results.length > 0 && !inline && <p><small>{th ? "กด “+ playlist” แล้วเลือกเพลย์ลิสต์ที่จะเพิ่มคลิป" : 'Click “+ playlist” and choose where to add the clip.'}</small></p>}

    {inline && visibleResults && visibleResults.length > 0 && <ul className="practice-result-grid" style={{ listStyle: "none", padding: 0 }}>
      {visibleResults.map((v) => {
        const type = videoType(v);
        const song = showBrowse ? practiceSong(v) : null;
        const title = song?.hasQuotedSong && song.artist && song.primary ? song.primary : v.title;
        const typeLabel = type ? CLIP_LABELS[type][th ? 1 : 0] : null;
        return <li className="practice-result-card" key={v.id}>
        <div className="practice-result-thumb">
          <button className="practice-result-play" type="button" onClick={() => openResult(v)} aria-label={`${th ? "เล่น" : "Play"} ${v.title}`}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={v.thumbnail} alt="" loading="lazy" />
            <i aria-hidden="true">▶</i>
          </button>
          {onToggleLike && <span className="practice-result-heart"><HeartButton liked={likedIds?.has(v.id) ?? false} onClick={() => onToggleLike(v)} language={language} /></span>}
        </div>
        <div className="practice-result-info"><button type="button" className="practice-result-title" tabIndex={-1} onClick={() => openResult(v)}><strong className="youtube-origin" title={v.title}>{title}</strong></button><small className="youtube-origin">{title !== v.title && song ? song.artist : v.channel}{v.durationSec > 0 ? ` · ${formatTime(v.durationSec)}` : ""}</small>
          {showBrowse && typeLabel && <span className="practice-result-type">{typeLabel}</span>}
          {onAdd && <button type="button" onClick={() => onAdd(v)}>{th ? "+ เพลย์ลิสต์" : "+ playlist"}</button>}
        </div>
      </li>;
      })}
    </ul>}

    {!inline && results && results.length > 0 && <ul style={{ listStyle: "none", padding: 0, display: "grid", gap: "0.5rem" }}>
      {results.map((v) => (
        <li key={v.id} style={{ display: "flex", gap: "0.5rem", alignItems: "flex-start" }}>
          <button type="button" onClick={() => { onSelect(v, visibleResults ?? [v]); setResultsOpen(false); }} style={{ display: "flex", gap: "0.75rem", alignItems: "flex-start", textAlign: "left", flex: 1, fontWeight: v.id === activeId ? 700 : 400 }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={v.thumbnail} alt="" width={120} height={68} loading="lazy" />
            <span className="youtube-origin">{v.title}<br /><small>{v.channel}{v.durationSec > 0 ? ` · ${formatTime(v.durationSec)}` : ""}</small></span>
          </button>
          {onToggleLike && <HeartButton liked={likedIds?.has(v.id) ?? false} onClick={() => onToggleLike(v)} language={language} />}
          {onAdd && <button type="button" onClick={() => onAdd(v)} style={{ whiteSpace: "nowrap" }}>+ playlist</button>}
        </li>
      ))}
    </ul>}
  </div> : null;

  return (
    <section ref={rootRef} className={inline ? "practice-search-widget" : undefined}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          search();
        }}
      >
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            if (!loading) void search();
          }}
          placeholder={th ? "ค้นหาเพลง ศิลปิน หรือวิดีโอเต้น" : "Search songs, artists, or dance videos"}
          aria-label={th ? "ค้นหาเพลง ศิลปิน หรือวิดีโอเต้น" : "Search songs, artists, or dance videos"}
          style={{ width: "min(420px, 70%)" }}
        />{" "}
        <button type="submit" disabled={loading || !query.trim()}>
          {th ? "ค้นหา" : "Search"}
        </button>
      </form>

      {(!inline || !inlineResultsOnPage) && resultsPanel}
      {inline && inlineResultsOnPage && inlineResultsTarget && resultsPanel && createPortal(resultsPanel, inlineResultsTarget)}
    </section>
  );
}
