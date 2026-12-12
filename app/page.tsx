"use client";
// Muverse home: discovery, playback, saved collections, and practice tools.

import Link from "next/link";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import HeartButton from "@/components/heart-button";
import PlaylistPanel from "@/components/playlist-panel";
import PracticeRecommendations from "@/components/practice-recommendations";
import OpeningVideo from "@/components/opening-video";
import HomeFeatureCarousel from "@/components/home-feature-carousel";
import recommendedSeed from "@/data/recommended-playlists.json";
import YouTubePlayer from "@/components/youtube-player";
import FormationStudio from "@/components/formation-studio";
import FormationProjects, { deleteProject, randomDanceProject, readProjects, setRandomDanceProject, storeProject, syncProjects, useProjectsRevision, type FormationProject } from "@/components/formation-projects";
import { seedFormationPlan, type FormationSection } from "@/lib/formation-plan";
import VideoInfo from "@/components/video-info";
import YouTubeSearch from "@/components/youtube-search";
import { useWatchHistory } from "@/lib/use-watch-history";
import { useAutoHighlights } from "@/lib/auto-highlights";
import { classifyVideo } from "@/lib/search-category";
import { isSynced, markLegacyHighlightsMigrated, readAnalysisPlan, readLegacyPersonalHighlights, readSavedFormations, readSavedHighlights, setAnalysisUser, syncAnalysis, syncAnalysisWithin } from "@/lib/analysis-storage";
import { DEFAULT_LIKED_COLOR, DEFAULT_PLAYLIST_COLOR, DEFAULT_PLAYLIST_ICON, isLikedId, usePlaylists, type PlayMode, type Playlist } from "@/lib/playlist";
import { goToLogin, useAccount, watchAuthChange } from "@/lib/use-account";
import ProfileRow from "@/components/profile-row";
import type { VideoItem } from "@/lib/youtube";
import ReportButton from "@/components/report-button";
import ProposeOriginalDialog from "@/components/propose-original";
import { MyUpdatesDialog, summarizeUnseen, useMyUpdates } from "@/components/my-updates";
import AdminPanel from "@/components/admin-panel";

const MODE_KEY = "muverse:playmode";
const SIS_MIRROR_PRACTICE_ID = "n-g2ERvuWUM";
const PLAYLIST_COLORS = ["#ff7738", "#c9f45b", "#b894ff", "#45d5ee", "#ff5a9d", "#4d8dff", "#ffd84d", "#63dba0"];
const BUILT_IN_RECOMMENDED = recommendedSeed.playlists as Playlist[];
const PRACTICE_DISCOVERY = BUILT_IN_RECOMMENDED.flatMap((playlist) => playlist.items);
const FEATURE_PRACTICE_VIDEO: VideoItem = {
  id: "-q_S27LbNKU",
  title: "ATEEZ(에이티즈) - 'BAD' Official MV",
  channel: "KQ ENTERTAINMENT",
  thumbnail: "https://img.youtube.com/vi/-q_S27LbNKU/maxresdefault.jpg",
  durationSec: 225,
  category: "other",
};
const FEATURE_HIGHLIGHT_VIDEO = PRACTICE_DISCOVERY.find((video) => video.id === "knZeVApy9eg");
const PRACTICE_STAGES = [
  { id: "dxyw18NOLlY", title: "BLACKPINK - 'PLAYING WITH FIRE' | Inkigayo", channel: "SBSKPOP X INKIGAYO", durationSec: 197 },
  { id: "qaO0Wq3Acfs", title: "NewJeans - 'Ditto' | Inkigayo", channel: "SBSKPOP X INKIGAYO", durationSec: 214 },
  { id: "O69XRGnuUEM", title: "ILLIT - 'Magnetic' | M Countdown", channel: "Mnet K-POP", durationSec: 222 },
].map((video) => ({
  ...video,
  thumbnail: `https://i.ytimg.com/vi/${video.id}/mqdefault.jpg`,
  practiceType: "performance" as const,
}));
const PRACTICE_CATALOG = [...new Map(
  [FEATURE_PRACTICE_VIDEO, ...PRACTICE_DISCOVERY, ...PRACTICE_STAGES].map((video) => [video.id, video]),
).values()];

type NavIconName = "home" | "random" | "practice" | "formation-studio" | "playlists";

function NavIcon({ name }: { name: NavIconName }) {
  const common = { className: "nav-icon", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, focusable: false as const };
  switch (name) {
    case "home": return <svg {...common}><path d="M3.5 10.5 12 3.8l8.5 6.7v9.2h-6v-6h-5v6h-6z" /></svg>;
    case "random": return <svg {...common}><path d="M3 7h2.5c1.2 0 2.2.5 3 1.4l7 8.2c.8.9 1.8 1.4 3 1.4H21" /><path d="m17 14 4 4-4 4" /><path d="M3 17h2.5c1.2 0 2.2-.5 3-1.4l7-8.2c.8-.9 1.8-1.4 3-1.4H21" /><path d="m17 2 4 4-4 4" /></svg>;
    case "practice": return <svg {...common}><path d="M3 4.5h18v15H3z" /><path d="m10 8 6 4-6 4z" /></svg>;
    case "formation-studio": return <svg {...common} fill="currentColor" stroke="none"><circle cx="12" cy="4.5" r="2" /><circle cx="6" cy="11.5" r="2" /><circle cx="18" cy="11.5" r="2" /><circle cx="3.5" cy="19" r="2" /><circle cx="12" cy="16" r="2" /><circle cx="20.5" cy="19" r="2" /></svg>;
    case "playlists": return <svg {...common}><path d="M3 5h12M3 11h12M3 17h8" /><path d="m15 15 6 3.5-6 3.5z" /></svg>;
  }
}

// สถานะการสุ่มของ playlist ที่กำลังเล่น (เก็บใน ref เพราะไม่ต้องให้หน้า re-render)
interface ShuffleSession {
  sourceId: string | null;
  history: string[]; // ลำดับเพลงที่เล่นไปแล้ว ใช้กด “ก่อนหน้า” ย้อนกลับได้ตรงกับที่เล่นจริง
  cursor: number; // ตำแหน่งปัจจุบันใน history
  round: Set<string>; // เพลงที่เล่นไปแล้วในรอบนี้ จะไม่ถูกสุ่มซ้ำจนกว่าจะครบทุกเพลง
}

// ข้อความบอกผู้ใช้ว่าทำไมคลิปนี้ไม่มีท่อนฮุคให้ (เพื่อให้รู้ว่าระบบทำงานแล้ว ไม่ใช่พัง)
const NO_HIGHLIGHT_REASON: Record<string, [string, string]> = {
  tutorial: ["No hook shown: this is a tutorial clip (this feature is for dance-along clips).", "ไม่แสดงท่อนฮุค: เป็นคลิปสอนเต้น (ฟีเจอร์นี้ใช้กับคลิปเต้นตาม)"],
  aerobic: ["No hook shown: this is an aerobics / workout clip.", "ไม่แสดงท่อนฮุค: เป็นคลิปแอโรบิก/ออกกำลังกาย"],
  "not-dance-along": ["No hook shown: this does not look like a dance-along clip.", "ไม่แสดงท่อนฮุค: ระบบไม่เห็นว่าเป็นคลิปเต้นตาม"],
  duration: ["No hook shown: the clip length is unknown (it may be a live stream).", "ไม่แสดงท่อนฮุค: ยังไม่ทราบความยาวคลิป (อาจเป็นไลฟ์)"],
  "not-found": ["No hook shown: YouTube returned no data for this clip.", "ไม่แสดงท่อนฮุค: ไม่พบข้อมูลคลิปจาก YouTube"],
  "no-lyrics": ["No data was found to detect this clip's hook automatically yet.", "ยังไม่พบข้อมูลที่ใช้ตรวจจับท่อนฮุคอัตโนมัติของคลิปนี้"],
  "untimed-lyrics": ["Lyrics were found but without line timings, so the hook cannot be placed automatically yet.", "พบเนื้อเพลงแล้ว แต่ไม่มีเวลาประกอบแต่ละบรรทัด จึงยังระบุช่วงฮุคอัตโนมัติไม่ได้"],
  "alignment-required": ["No hook shown yet: the song's position in this clip could not be confirmed.", "ยังไม่แสดงท่อนฮุค: ระบบยืนยันตำแหน่งเพลงในคลิปนี้ไม่ได้"],
  "duration-mismatch": ["No hook shown: the song length does not match the clip (it may have an intro or edits), so no position is guessed.", "ไม่แสดงท่อนฮุค: เพลงที่พบมีความยาวไม่ตรงกับคลิป (คลิปอาจมีอินโทรหรือตัดต่อ) จึงไม่เดาตำแหน่ง"],
  "fast-no-repeat": ["Fast mode found no repeated section with enough evidence, so no hook is suggested yet.", "โหมดเร็วไม่พบช่วงเสียงซ้ำที่มีหลักฐานเพียงพอ จึงยังไม่เสนอท่อนฮุค"],
  "no-chorus": ["No hook shown: no repeated lyric section was found.", "ไม่แสดงท่อนฮุค: ไม่พบท่อนที่เนื้อเพลงวนซ้ำ"],
  default: ["No automatic hook was found for this clip yet.", "ยังไม่พบท่อนฮุคอัตโนมัติของคลิปนี้"],
};

const AUDIO_FAILURE_REASON: Record<string, [string, string]> = {
  "worker-unreachable": ["Could not reach the audio analysis service. Check that the analyzer in Ubuntu is still running.", "ติดต่อบริการวิเคราะห์เสียงไม่ได้ กรุณาตรวจว่าตัววิเคราะห์ใน Ubuntu ยังเปิดอยู่"],
  "worker-configuration": ["The audio analysis service is not configured correctly.", "การตั้งค่าบริการวิเคราะห์เสียงไม่ถูกต้อง"],
  "worker-auth": ["The audio analysis service refused the connection. Check the settings.", "บริการวิเคราะห์เสียงปฏิเสธการเชื่อมต่อ กรุณาตรวจการตั้งค่า"],
  "download-timeout": ["Getting the audio from YouTube timed out. Try this clip again.", "ดึงเสียงจาก YouTube ไม่ทันเวลา กรุณาลองคลิปนี้อีกครั้ง"],
  "download-failed": ["YouTube could not provide this clip's audio to the analyzer.", "YouTube ไม่สามารถส่งไฟล์เสียงของคลิปนี้ให้ตัววิเคราะห์ได้"],
  "download-rejected": ["This clip's audio does not meet the download conditions.", "ไฟล์เสียงของคลิปนี้ไม่ผ่านเงื่อนไขการดาวน์โหลด"],
  "decode-failed": ["Could not read this clip's audio format.", "อ่านรูปแบบไฟล์เสียงของคลิปนี้ไม่สำเร็จ"],
  "decode-timeout": ["Reading the audio file took too long.", "การอ่านไฟล์เสียงใช้เวลานานเกินไป"],
  "dependency-missing": ["The analyzer is missing a required package. See the messages in Ubuntu.", "ตัววิเคราะห์ขาดแพ็กเกจที่จำเป็น กรุณาดูข้อความใน Ubuntu"],
  "tool-missing": ["The analyzer could not find its audio tool. See the messages in Ubuntu.", "ตัววิเคราะห์หาเครื่องมืออ่านเสียงไม่พบ กรุณาดูข้อความใน Ubuntu"],
  "analysis-failed": ["The analyzer failed after receiving the audio. Please share the error from Ubuntu.", "ตัววิเคราะห์เกิดข้อผิดพลาดหลังรับเสียง กรุณาส่งข้อความผิดพลาดจาก Ubuntu"],
};

// admin = หน้า Original และรายงานปัญหา (เปิดจากเมนูโปรไฟล์ ไม่มีปุ่มในเมนูล่าง)
type AppView = NavIconName | "admin";
type StudioEntry = FormationProject & {
  origin?: "clip" | "projects";
  projectId?: string;
  newProjectId?: string;
  startFromClipPlan?: boolean;
  startFromOriginal?: boolean;
  copyFromProjectId?: string;
};

type RandomDanceSource = "original" | "projects";
const randomSourceKey = (owner: number | null) => `muverse:random-dance-source:${owner ?? "guest"}`;

// Store enough app state in each browser history entry to restore the actual prior screen.
interface NavEntry {
  mv: { video: VideoItem | null; sourceId: string | null; view?: AppView; selectedId?: string | null; practiceSearchMode?: boolean; practiceSearchQuery?: string | null; randomPickerMode?: boolean; project?: StudioEntry };
  playlistDetailOpen?: boolean;
}

// Next.js keeps its own keys in history.state and can rewrite the current entry with only those keys
// (seen on a slow first load), which dropped the app's screen and sent Back to Home. Each entry's screen is
// also remembered by the browser's entry key (Navigation API) and merged back when that happens.
const NAV_MEMORY_PREFIX = "muverse:nav:";
function historyEntryKey() {
  return (window as unknown as { navigation?: { currentEntry?: { key?: string } | null } }).navigation?.currentEntry?.key;
}
function rememberNav(state: unknown) {
  const entry = state as Partial<NavEntry> | null;
  const key = historyEntryKey();
  if (!key || !entry?.mv) return;
  try {
    window.sessionStorage.setItem(NAV_MEMORY_PREFIX + key, JSON.stringify({ mv: entry.mv, playlistDetailOpen: entry.playlistDetailOpen === true }));
  } catch { /* storage unavailable */ }
}
function recallNav(): Partial<NavEntry> | null {
  const key = historyEntryKey();
  if (!key) return null;
  try {
    const saved = window.sessionStorage.getItem(NAV_MEMORY_PREFIX + key);
    return saved ? JSON.parse(saved) as Partial<NavEntry> : null;
  } catch {
    return null;
  }
}
function installHistoryGuard() {
  const w = window as unknown as { __muverseHistoryGuard?: boolean };
  if (w.__muverseHistoryGuard) return;
  w.__muverseHistoryGuard = true;
  const push = window.history.pushState;
  const replace = window.history.replaceState;
  window.history.pushState = function (data: unknown, unused: string, url?: string | URL | null) {
    const result = push.call(this, data, unused, url);
    rememberNav(data);
    return result;
  };
  window.history.replaceState = function (data: unknown, unused: string, url?: string | URL | null) {
    const missing = data !== null && typeof data === "object" && !("mv" in (data as object));
    const remembered = missing ? recallNav() : null;
    const next = remembered ? { ...(data as object), ...remembered } : data;
    const result = replace.call(this, next, unused, url);
    rememberNav(next);
    return result;
  };
  rememberNav(window.history.state);
}

function navigationState() {
  const state = { ...window.history.state };
  delete state.muverseFormationReturn;
  delete state.muverseFormationStudio;
  return state;
}

export default function Page() {
  const pl = usePlaylists();
  const account = useAccount();
  const hasAccount = account.user !== null;
  const playRequest = useRef(0);
  const [studioProject, setStudioProject] = useState<StudioEntry>();
  const studioDrafts = useRef(new Map<string, FormationSection[]>());
  const studioDraftNames = useRef(new Map<string, string>());
  const [current, setCurrent] = useState<VideoItem | null>(null);
  const practiceSearchClips = useRef(new Map<string, VideoItem[]>());
  const [activeView, setActiveView] = useState<AppView>("home");
  const practiceSearchInput = useRef<HTMLInputElement>(null);
  const focusPracticeSearch = useRef(false);
  useEffect(() => {
    if (activeView === "practice" && focusPracticeSearch.current) {
      focusPracticeSearch.current = false;
      practiceSearchInput.current?.focus({ preventScroll: true });
    }
  }, [activeView]);
  const [practiceSearchMode, setPracticeSearchMode] = useState(false);
  const [randomPickerMode, setRandomPickerMode] = useState(false);
  const [practiceSearchQuery, setPracticeSearchQuery] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [languageOpen, setLanguageOpen] = useState(false);
  const [appDark, setAppDark] = useState(false);
  const [displayLanguage, setDisplayLanguage] = useState("English");
  const th = displayLanguage === "ไทย";
  const tr = (english: string, thai: string) => th ? thai : english;
  const visits = useWatchHistory();
  useEffect(() => {
    const savedTheme = window.localStorage.getItem("muverse:theme");
    const savedLanguage = window.localStorage.getItem("muverse:language");
    if (savedTheme === "dark") setAppDark(true);
    if (savedLanguage) setDisplayLanguage(savedLanguage);
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = appDark ? "dark" : "light";
    window.localStorage.setItem("muverse:theme", appDark ? "dark" : "light");
  }, [appDark]);
  useEffect(() => { document.documentElement.lang = th ? "th" : "en"; }, [th]);
  function selectLanguage(language: "English" | "ไทย") {
    window.localStorage.setItem("muverse:language", language);
    setDisplayLanguage(language);
    setLanguageOpen(false);
  }
  useEffect(() => {
    if (!settingsOpen) return;
    const close = () => { setSettingsOpen(false); setLanguageOpen(false); };
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [settingsOpen]);
  const recordVisit = visits.record;
  const [repeatEntries, setRepeatEntries] = useState(visits.entries);
  useEffect(() => {
    // Shuffle ties (including an all-once history), then rank frequent clips.
    // Running this after mount avoids random ordering differences during hydration.
    const shuffled = [...visits.entries];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    setRepeatEntries(shuffled.sort((a, b) => b.playCount - a.playCount));
  }, [visits.entries]);
  const [selectedId, setSelectedId] = useState<string | null>(null); // playlist ที่เปิดดู
  const [playlistDetailOpen, setPlaylistDetailOpen] = useState(false);
  const [sourceId, setSourceId] = useState<string | null>(null); // playlist ที่กำลังเล่นต่อเนื่องอยู่ (null = เล่นคลิปเดี่ยวจากการค้นหา)
  const [pendingAddVideo, setPendingAddVideo] = useState<VideoItem | null>(null);
  const [addDestinationId, setAddDestinationId] = useState("");
  const [newPlaylistName, setNewPlaylistName] = useState("");
  const [createPlaylistOpen, setCreatePlaylistOpen] = useState(false);
  const [createPlaylistName, setCreatePlaylistName] = useState("");
  const [newPlaylistIcon, setNewPlaylistIcon] = useState(DEFAULT_PLAYLIST_ICON);
  const [newPlaylistColor, setNewPlaylistColor] = useState(DEFAULT_PLAYLIST_COLOR);
  const [iconPickerOpen, setIconPickerOpen] = useState(false);
  const [newPlaylistVisibility, setNewPlaylistVisibility] = useState<"private" | "public">("private");
  const [mode, setMode] = useState<PlayMode>("sequential");
  const [analysisRevision, setAnalysisRevision] = useState(0);
  const [, refreshProjects] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [proposingProject, setProposingProject] = useState<ReturnType<typeof readProjects>[number] | null>(null);
  useProjectsRevision();
  const [focusSerial, setFocusSerial] = useState(0);
  const isTutorial = !!current && (current.category === "tutorial" || classifyVideo(current.title) === "tutorial");
  const isClipView = (activeView === "practice" && !practiceSearchMode) ||
    (activeView === "random" && !randomPickerMode);
  const auto = useAutoHighlights(isClipView && !isTutorial ? current?.id : undefined);
  const [homeKey, setHomeKey] = useState(0); // เปลี่ยนค่านี้เพื่อรีเซ็ตหน้าค้นหา/หน้า playlist กลับสู่สภาพเริ่มต้น
  const session = useRef<ShuffleSession>({ sourceId: null, history: [], cursor: -1, round: new Set() });
  const randomSkipGuard = useRef<string | null>(null);
  const repeatTrackRef = useRef<HTMLDivElement | null>(null);
  const repeatDragRef = useRef<{ startX: number; startScrollLeft: number; moved: boolean } | null>(null);
  const suppressRepeatClick = useRef(false);

  useEffect(() => {
    const track = repeatTrackRef.current;
    if (!track || activeView !== "home" || !visits.loaded) return;
    const onWheel = (event: WheelEvent) => {
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (delta) {
        event.preventDefault();
        track.scrollLeft += delta;
      }
    };
    track.addEventListener("wheel", onWheel, { passive: false });
    return () => track.removeEventListener("wheel", onWheel);
  }, [activeView, visits.loaded, repeatEntries.length]);

  useEffect(() => {
    const refresh = () => setAnalysisRevision((value) => value + 1);
    window.addEventListener("muverse:analysis-updated", refresh);
    return () => window.removeEventListener("muverse:analysis-updated", refresh);
  }, []);

  // ผลวิเคราะห์ส่วนกลาง: ผูกกับบัญชีที่ล็อกอิน แล้วดึงผลของคลิปในเพลย์ลิสต์ทั้งหมดมาไว้ก่อน (Random Dance ต้องรู้ว่าคลิปไหนพร้อม)
  const accountId = account.user?.id ?? null;
  const currentId = current?.id;

  // ข้อเสนอ Original / รายงานปัญหาของผู้ใช้: แจ้งเมื่อ admin ตอบแล้ว (ครั้งเดียวต่อชุดผลใหม่ จนกว่าจะเปิดดู)
  const myUpdates = useMyUpdates(account.loaded ? accountId : null);
  const [updatesOpen, setUpdatesOpen] = useState(false);
  const [updatesNoticeHidden, setUpdatesNoticeHidden] = useState("");
  const [updatesUnseenAtOpen, setUpdatesUnseenAtOpen] = useState<Set<string>>(new Set());
  const unseenSignature = myUpdates.unseen.map((update) => update.key).join(",");
  const showUpdatesNotice = unseenSignature !== "" && updatesNoticeHidden !== unseenSignature && !updatesOpen;
  function openUpdates() {
    setSettingsOpen(false);
    setUpdatesUnseenAtOpen(new Set(myUpdates.unseen.map((update) => update.key)));
    myUpdates.refresh();
    setUpdatesOpen(true);
  }
  function closeUpdates() {
    setUpdatesOpen(false);
    myUpdates.markSeen();
  }
  useEffect(() => {
    if (account.loaded) setAnalysisUser(accountId);
  }, [account.loaded, accountId]);

  // Random Dance: ใช้ไฮไลต์และฟอร์เมชัน Original เสมอ เว้นแต่ผู้ใช้ตั้งค่าให้ใช้ My Projects
  // โหมด My Projects ใช้โปรเจกต์ที่ผู้ใช้เลือกไว้ให้คลิปนั้น ไม่มีโปรเจกต์ที่เลือก (หรือโปรเจกต์ไม่มีส่วนนั้น) ใช้ Original
  const [randomSource, setRandomSource] = useState<RandomDanceSource>("original");
  useEffect(() => {
    if (!account.loaded) return;
    try {
      setRandomSource(window.localStorage.getItem(randomSourceKey(accountId)) === "projects" ? "projects" : "original");
    } catch { setRandomSource("original"); }
  }, [account.loaded, accountId]);
  function changeRandomSource(next: RandomDanceSource) {
    setRandomSource(next);
    try { window.localStorage.setItem(randomSourceKey(accountId), next); } catch { /* storage unavailable */ }
  }
  // Guests have no projects, so Random Dance always uses the Original for them.
  const randomDanceProjectFor = (videoId: string) => randomSource === "projects" && account.user ? randomDanceProject(accountId, videoId) : undefined;
  function randomDanceHighlights(videoId: string) {
    const project = randomDanceProjectFor(videoId);
    return project?.highlights?.length ? project.highlights : readSavedHighlights(videoId);
  }
  function randomDanceHasFormation(videoId: string) {
    return Boolean(randomDanceProjectFor(videoId)?.plan.length) || Boolean(readSavedFormations(videoId)?.length);
  }
  const isRandomDanceReady = (videoId: string) => Boolean(randomDanceHighlights(videoId)?.length) && randomDanceHasFormation(videoId);
  useEffect(() => watchAuthChange(), []);
  // My Projects: รวมสำเนาในเบราว์เซอร์กับบัญชี (ครั้งแรกจะย้ายโปรเจกต์เก่าขึ้นบัญชี) และดึงใหม่เมื่อกลับมาที่แท็บ
  useEffect(() => {
    if (!account.loaded || accountId === null) return;
    void syncProjects(accountId);
    const onVisible = () => { if (document.visibilityState === "visible") void syncProjects(accountId); };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [account.loaded, accountId]);

  // ไฮไลต์ส่วนตัวแบบเก่า (ก่อนที่ไฮไลต์จะอยู่ในโปรเจกต์) → ใส่ให้โปรเจกต์ของคลิปนั้นที่ยังไม่มีไฮไลต์
  // ถ้าไม่มีโปรเจกต์ให้ใส่ สร้างโปรเจกต์ใหม่จาก Original ข้อมูลเดิมในบัญชีไม่ถูกลบ
  const knownVideos = useRef<VideoItem[]>([]);
  knownVideos.current = [...BUILT_IN_RECOMMENDED.flatMap((playlist) => playlist.items), ...pl.playlists.flatMap((playlist) => playlist.items),
    ...visits.entries.map((entry) => entry.video), ...(current ? [current] : [])];
  useEffect(() => {
    if (!account.loaded || !account.user) return; // guests have no projects
    let cancelled = false;
    const migrate = (inSync: boolean) => {
      if (cancelled || !inSync) return; // ต้องเห็นโปรเจกต์ล่าสุดจากบัญชีก่อน ไม่งั้นอาจสร้างโปรเจกต์ซ้ำ
      const legacy = readLegacyPersonalHighlights();
      let changed = false;
      for (const [videoId, highlights] of Object.entries(legacy)) {
        const clipProjects = readProjects(accountId).filter((project) => project.video.id === videoId);
        const lacking = clipProjects.filter((project) => !project.highlights?.length);
        if (lacking.length) {
          for (const project of lacking) storeProject({ ...project, highlights, updated: Date.now() });
        } else {
          const video = clipProjects[0]?.video ?? knownVideos.current.find((item) => item.id === videoId);
          if (!video) continue; // ยังไม่รู้ชื่อคลิป รอจนเปิดคลิปหรือเจอในเพลย์ลิสต์/ประวัติ
          storeProject({
            id: crypto.randomUUID(), name: `${video.title} (${tr("my highlights", "ไฮไลต์ของฉัน")})`, video, owner: accountId,
            time: 0, volume: 80, updated: Date.now(), highlights,
            plan: seedFormationPlan(readSavedFormations(videoId) ?? [], video.durationSec, tr("Formation", "ฟอร์เมชัน")),
          });
        }
        markLegacyHighlightsMigrated(videoId);
        changed = true;
      }
      if (changed) refreshProjects((revision) => revision + 1);
    };
    const run = () => {
      if (Object.keys(readLegacyPersonalHighlights()).length) void syncProjects(accountId).then(migrate);
    };
    run();
    window.addEventListener("muverse:analysis-synced", run);
    return () => {
      cancelled = true;
      window.removeEventListener("muverse:analysis-synced", run);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account.loaded, accountId]);
  useEffect(() => {
    if (!account.loaded || (activeView !== "random" && activeView !== "playlists")) return;
    const ids = [...pl.playlists, ...BUILT_IN_RECOMMENDED].flatMap((playlist) => playlist.items.map((video) => video.id));
    void syncAnalysis(ids);
  }, [account.loaded, accountId, activeView, pl.playlists]);

  useEffect(() => {
    if (account.loaded && currentId && !isSynced(currentId)) void syncAnalysis([currentId]);
  }, [account.loaded, accountId, currentId]);

  // จำวิธีเล่นที่เลือกไว้ (อ่านหลัง mount เพื่อกัน hydration ไม่ตรงกับฝั่งเซิร์ฟเวอร์)
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(MODE_KEY);
      if (saved === "sequential" || saved === "shuffle" || saved === "single" || saved === "random-dance") setMode(saved);
    } catch {
      /* ใช้ค่าเริ่มต้น */
    }
  }, []);

  // Restore the view and its selected clip/playlist when browser Back/Forward is used.
  useEffect(() => {
    installHistoryGuard();
    const onPop = (e: PopStateEvent) => {
      ++playRequest.current;
      const recalled = (e.state as Partial<NavEntry> | null)?.mv ? null : recallNav();
      if (recalled?.mv) window.history.replaceState({ ...(e.state ?? {}), ...recalled }, "");
      const mv = (e.state as Partial<NavEntry> | null)?.mv ?? recalled?.mv;
      const video = mv?.video ?? null;
      setStudioProject(mv?.project);
      setCurrent(video);
      setSourceId(video ? mv?.sourceId ?? null : null);
      setActiveView(mv?.view ?? (video ? "practice" : "home"));
      setSelectedId(mv?.selectedId ?? null);
      setPlaylistDetailOpen(((e.state as NavEntry | null)?.playlistDetailOpen ?? recalled?.playlistDetailOpen) === true);
      setPracticeSearchMode(mv?.practiceSearchMode ?? false);
      setPracticeSearchQuery(mv?.practiceSearchQuery ?? null);
      setRandomPickerMode(mv?.randomPickerMode ?? false);
    };
    const historyState = window.history.state as (Record<string, unknown> & Partial<NavEntry>) | null;
    const initial = historyState?.mv ?? recallNav()?.mv;
    if (initial && !historyState?.mv) window.history.replaceState({ ...historyState }, ""); // guard merges the remembered screen back
    setStudioProject(initial?.project);
    if (!initial) {
      window.history.replaceState({ ...historyState, playlistDetailOpen: false, mv: { video: null, sourceId: null, view: "home", selectedId: null, practiceSearchMode: false, practiceSearchQuery: null, randomPickerMode: false } } satisfies NavEntry, "");
    }
    if (initial?.video) {
      setCurrent(initial.video);
      setSourceId(initial.sourceId ?? null);
      setActiveView(initial.view ?? "practice");
      setSelectedId(initial.selectedId ?? null);
      setPlaylistDetailOpen(historyState?.playlistDetailOpen === true);
      setPracticeSearchMode(initial.practiceSearchMode ?? false);
      setPracticeSearchQuery(initial.practiceSearchQuery ?? null);
      setRandomPickerMode(initial.randomPickerMode ?? false);
    } else if (initial?.view) {
      setActiveView(initial.view);
      setSelectedId(initial.selectedId ?? null);
      setPlaylistDetailOpen(historyState?.playlistDetailOpen === true);
      setPracticeSearchMode(initial.practiceSearchMode ?? false);
      setPracticeSearchQuery(initial.practiceSearchQuery ?? null);
      setRandomPickerMode(initial.randomPickerMode ?? false);
    }
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [recordVisit]);

  const selected = pl.playlists.find((p) => p.id === selectedId) ?? BUILT_IN_RECOMMENDED.find((p) => p.id === selectedId) ?? null;
  const source = pl.playlists.find((p) => p.id === sourceId) ?? BUILT_IN_RECOMMENDED.find((p) => p.id === sourceId) ?? null;

  // กดชื่อเว็บ: กลับหน้าหลัก หยุดเล่น ล้างผลค้นหา และกลับไปหน้ารายการ playlist (playlist และโหมดที่เลือกไว้ยังอยู่)
  function goHome(e: React.MouseEvent) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; // เปิดแท็บใหม่ตามปกติ
    e.preventDefault();
    ++playRequest.current;
    setStudioProject(undefined);
    window.history.pushState({ ...navigationState(), playlistDetailOpen: false, mv: { video: null, sourceId: null, view: "home", selectedId, practiceSearchMode: false, practiceSearchQuery: null, randomPickerMode: false } } satisfies NavEntry, "");
    setCurrent(null);
    setSourceId(null);
    if (mode === "random-dance") changeMode("sequential");
    setActiveView("home");
    setPracticeSearchMode(false);
    setRandomPickerMode(false);
    setHomeKey((k) => k + 1);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function play(video: VideoItem, fromPlaylistId: string | null, scroll = true, nav: "push" | "replace" = "push") {
    // ดึงผลวิเคราะห์ส่วนกลางของคลิปนี้ก่อน (รอไม่เกิน 1.5 วินาที) เครื่องมือฟอร์เมชัน/ไฮไลต์จะได้เริ่มจากผลหลัก
    const request = ++playRequest.current;
    if (account.loaded && !isSynced(video.id)) {
      void syncAnalysisWithin(video.id).then(() => {
        if (request === playRequest.current) playNow(video, fromPlaylistId, scroll, nav);
      });
      return;
    }
    playNow(video, fromPlaylistId, scroll, nav);
  }

  function playNow(video: VideoItem, fromPlaylistId: string | null, scroll: boolean, nav: "push" | "replace") {
    setStudioProject(undefined);
    recordVisit(video);
    const nextView: AppView = mode === "random-dance" && fromPlaylistId ? "random" : "practice";
    const nextSearchQuery = fromPlaylistId || practiceSearchMode ? null : practiceSearchQuery;
    const entry: NavEntry = { mv: { video, sourceId: fromPlaylistId, view: nextView, selectedId, practiceSearchMode: false, practiceSearchQuery: nextSearchQuery, randomPickerMode: false } };
    const state = { ...navigationState(), playlistDetailOpen: false, ...entry };
    if (nav === "push") window.history.pushState(state, "");
    else window.history.replaceState(state, "");
    setCurrent(video);
    setSourceId(fromPlaylistId);
    setActiveView(nextView);
    setPlaylistDetailOpen(false);
    setPracticeSearchMode(false);
    setPracticeSearchQuery(nextSearchQuery);
    setRandomPickerMode(false);
    setFocusSerial((value) => value + 1);
    // เครื่องเล่นอยู่ด้านบน เลื่อนขึ้นไปให้เห็นทันทีหลังเลือกคลิป (ตอนเล่นเพลงถัดไปอัตโนมัติไม่เลื่อน)
    if (scroll) window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function playDiscoveredClip(video: VideoItem, candidates: VideoItem[]) {
    practiceSearchClips.current.set(video.id, candidates);
    play(video, null);
  }

  // ให้ผู้ใช้เลือกปลายทางทุกครั้ง แทนที่จะเดา playlist ปัจจุบันหรือ playlist แรก
  const deepLinkHandled = useRef(false);
  useEffect(() => {
    if (deepLinkHandled.current) return;
    deepLinkHandled.current = true;
    const id = new URLSearchParams(window.location.search).get("v");
    if (!id || !/^[A-Za-z0-9_-]{11}$/.test(id)) return;
    window.history.replaceState(window.history.state, "", window.location.pathname);
    openClipById(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** เปิดคลิปจาก id อย่างเดียว (ลิงก์ ?v= หรือจากรายการข้อเสนอ/รายงาน) ดึงชื่อคลิปก่อนถ้าทำได้ */
  function openClipById(id: string, fallbackTitle = id) {
    const request = ++playRequest.current;
    fetch(`/api/youtube/metadata?id=${encodeURIComponent(id)}`)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)
      .then((info: { title?: string; channel?: string } | null) => {
        if (request !== playRequest.current) return;
        play({ id, title: info?.title || fallbackTitle, channel: info?.channel ?? "", thumbnail: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`, durationSec: 0 }, null);
      });
  }

  function addToPlaylist(video: VideoItem) {
    setPendingAddVideo(video);
    setAddDestinationId("");
    setNewPlaylistName("");
  }

  function confirmAddToPlaylist() {
    if (!pendingAddVideo) return;
    const name = newPlaylistName.trim();
    if (name) {
      const id = pl.createPlaylist(name);
      pl.addTrack(id, pendingAddVideo);
    } else {
      const destination = pl.playlists.find((playlist) => playlist.id === addDestinationId && !isLikedId(playlist.id));
      if (!destination || destination.items.some((video) => video.id === pendingAddVideo.id)) return;
      pl.addTrack(destination.id, pendingAddVideo);
    }
    setPendingAddVideo(null);
  }

  const selectedAddDestination = pl.playlists.find((playlist) => playlist.id === addDestinationId);
  const addDestinationHasVideo = !!pendingAddVideo && !!selectedAddDestination?.items.some((video) => video.id === pendingAddVideo.id);
  const userPlaylists = pl.playlists.filter((playlist) => !isLikedId(playlist.id));
  const addablePlaylists = pendingAddVideo
    ? userPlaylists.filter((playlist) => !playlist.items.some((video) => video.id === pendingAddVideo.id))
    : userPlaylists;
  const playlistsAlreadyContainingVideo = pendingAddVideo
    ? userPlaylists.filter((playlist) => playlist.items.some((video) => video.id === pendingAddVideo.id))
    : [];

  // ---------- วิธีเล่นต่อเนื่อง ----------
  function startSession(sourceId: string, videoId: string) {
    session.current = { sourceId, history: [videoId], cursor: 0, round: new Set([videoId]) };
  }

  // ผู้ใช้เลือกเพลงเองจาก playlist: ต่อท้ายประวัติ (ตัดส่วนที่ย้อนกลับมาแล้วทิ้ง) และนับว่าเล่นแล้วในรอบนี้
  function recordManual(sourceId: string, videoId: string) {
    const s = session.current;
    if (s.sourceId !== sourceId) return startSession(sourceId, videoId);
    s.history = [...s.history.slice(0, s.cursor + 1), videoId];
    s.cursor = s.history.length - 1;
    s.round.add(videoId);
  }

  function changeMode(next: PlayMode, autoStartRandom = true) {
    setMode(next);
    try {
      window.localStorage.setItem(MODE_KEY, next);
    } catch {
      /* ignore */
    }
    // เปลี่ยนมาโหมดสุ่มระหว่างเล่น: เริ่มรอบใหม่โดยนับเพลงที่กำลังเล่นว่าเล่นแล้ว
    if (next === "shuffle" && source && current) startSession(source.id, current.id);
    if (next === "random-dance" && autoStartRandom) {
      setFocusSerial((value) => value + 1);
      const playlist = selected ?? source;
      const eligible = playlist?.items.filter((video) =>
        isRandomDanceReady(video.id)) ?? [];
      if (playlist && eligible.length) {
        const start = current && eligible.some((video) => video.id === current.id)
          ? current : eligible[Math.floor(Math.random() * eligible.length)];
        startSession(playlist.id, start.id);
        if (start.id !== current?.id || source?.id !== playlist.id) play(start, playlist.id, false, "replace");
      }
    }
  }

  // สุ่มเพลงถัดไปจากเพลงที่ยังไม่ได้เล่นในรอบนี้ ถ้าครบทุกเพลงแล้วเริ่มรอบใหม่ (เพลงที่เพิ่งจบจะไม่มาซ้ำทันที)
  function pickShuffleNext(items: VideoItem[], currentId: string): VideoItem | null {
    if (items.length < 2) return items[0] ?? null;
    const s = session.current;
    let pool = items.filter((v) => !s.round.has(v.id));
    if (pool.length === 0) {
      s.round = new Set();
      pool = items.filter((v) => v.id !== currentId);
    }
    return pool[Math.floor(Math.random() * pool.length)] ?? null;
  }

  function stepShuffle(src: Playlist, cur: VideoItem, delta: 1 | -1, scroll: boolean) {
    const s0 = session.current;
    if (s0.sourceId !== src.id || s0.history[s0.cursor] !== cur.id) startSession(src.id, cur.id);
    const s = session.current;
    const find = (id: string) => src.items.find((v) => v.id === id);

    if (delta < 0) {
      // ก่อนหน้า = ย้อนไปเพลงที่เพิ่งเล่นจริง (ข้ามเพลงที่ถูกลบออกจาก playlist ไปแล้ว)
      let c = s.cursor - 1;
      while (c >= 0 && !find(s.history[c])) c--;
      const prev = c >= 0 ? find(s.history[c]) : undefined;
      if (!prev) return;
      s.cursor = c;
      play(prev, src.id, scroll, "replace");
      return;
    }

    // ถัดไป: ถ้าเคยย้อนกลับมา เล่นตามประวัติเดิมก่อน หมดแล้วค่อยสุ่มเพลงใหม่
    let c = s.cursor + 1;
    while (c < s.history.length && !find(s.history[c])) c++;
    const forward = c < s.history.length ? find(s.history[c]) : undefined;
    if (forward) {
      s.cursor = c;
      play(forward, src.id, scroll, "replace");
      return;
    }
    const next = pickShuffleNext(src.items, cur.id);
    if (!next) return; // มีเพลงเดียว ไม่มีอะไรให้สุ่ม
    s.history.push(next.id);
    s.cursor = s.history.length - 1;
    s.round.add(next.id);
    play(next, src.id, scroll, "replace");
  }

  // ไปคลิปถัดไป (+1) / ก่อนหน้า (-1) ใน playlist ที่กำลังเล่น (ทั้งสองแบบวนซ้ำไม่จบ)
  function step(delta: 1 | -1, scroll: boolean) {
    if (!source || !current) return;
    const idx = source.items.findIndex((v) => v.id === current.id);
    if (idx < 0) return; // คลิปปัจจุบันถูกลบออกจาก playlist ไปแล้ว

    if (mode === "random-dance") {
      const eligible = source.items.filter((video) => isRandomDanceReady(video.id));
      if (!eligible.length) return;
      return stepShuffle({ ...source, items: eligible }, current, delta, scroll);
    }
    if (mode === "shuffle") return stepShuffle(source, current, delta, scroll);

    // วนซ้ำแบบเรียง: ตามลำดับที่นำเข้า จบเพลงสุดท้ายกลับไปเพลงแรก
    const n = source.items.length;
    const nextVideo = source.items[(idx + delta + n) % n];
    if (!nextVideo || nextVideo.id === current.id) return; // มีเพลงเดียว
    play(nextVideo, source.id, scroll, "replace");
  }

  function playAll(items: VideoItem[]) {
    if (mode === "random-dance") {
      const eligible = items.filter((video) => isRandomDanceReady(video.id));
      if (!eligible.length) {
        setNotice(tr("No clips have both highlights and a formation yet.", "ยังไม่มีคลิปที่บันทึกผลไฮไลท์และฟอร์เมชันครบทั้งสองอย่าง"));
        return;
      }
      const first = eligible[Math.floor(Math.random() * eligible.length)];
      startSession(selected?.id ?? "", first.id);
      play(first, selected?.id ?? null);
      return;
    }
    const first = items[0];
    if (first) play(first, selected?.id ?? null);
  }

  function startRandomPlaylist(playlist: Playlist) {
    const eligible = playlist.items.filter((video) =>
      isRandomDanceReady(video.id));
    if (!eligible.length) {
      setNotice(tr("This playlist has no clips with both highlights and a formation yet.", "เพลย์ลิสต์นี้ยังไม่มีคลิปที่บันทึกผลไฮไลท์และฟอร์เมชันครบ"));
      return;
    }
    const first = eligible[Math.floor(Math.random() * eligible.length)];
    setSelectedId(playlist.id);
    setPlaylistDetailOpen(false);
    startSession(playlist.id, first.id);
    play(first, playlist.id);
  }

  const randomDanceEligibleCount = (selected?.items ?? []).filter((video) =>
    isRandomDanceReady(video.id)).length;
  void analysisRevision;
  const currentHasSavedFormation = current ? randomDanceHasFormation(current.id) : false;
  const randomDanceSessionActive = activeView === "random" && mode === "random-dance" && sourceId !== null;
  const currentRandomProject = randomDanceSessionActive && current ? randomDanceProjectFor(current.id) : undefined;
  const randomHighlights = currentRandomProject?.highlights?.length ? currentRandomProject.highlights : auto.segments;
  const firstHighlight = randomDanceSessionActive && currentHasSavedFormation
    ? [...randomHighlights].sort((a, b) => a.start - b.start)[0] : undefined;
  const focusRange = current && firstHighlight ? {
    start: Math.max(0, firstHighlight.start - 4),
    end: firstHighlight.end + 4,
    key: `${current.id}:${focusSerial}`,
  } : undefined;
  const recentVideoIds = new Set(visits.entries.slice(0, 8).map((entry) => entry.video.id));
  const moreVideos = [...pl.playlists.flatMap((playlist) => playlist.items), ...visits.entries.slice(8).map((entry) => entry.video)]
    .filter((video, index, all) => !recentVideoIds.has(video.id) && all.findIndex((item) => item.id === video.id) === index);
  const discoverVideos = (hasAccount ? moreVideos : BUILT_IN_RECOMMENDED.flatMap((playlist) => playlist.items)).slice(0, 4);

  function navigate(view: AppView, nextSelectedId = selectedId, searchQuery: string | null = null) {
    ++playRequest.current;
    setStudioProject(undefined);
    if (view === "random" && mode !== "random-dance") changeMode("random-dance", false);
    if (view !== "random" && view !== "formation-studio" && mode === "random-dance") changeMode("sequential");
    const nextSearchMode = view === "practice";
    const nextRandomPickerMode = view === "random";
    const nextSearchQuery = view === "practice" ? searchQuery : null;
    const shouldPush = view !== activeView || Boolean(studioProject) || (view === "practice" && !practiceSearchMode) || nextSelectedId !== selectedId;
    if (shouldPush) {
      window.history.pushState({ ...navigationState(), playlistDetailOpen: false, mv: { video: current, sourceId, view, selectedId: nextSelectedId, practiceSearchMode: nextSearchMode, practiceSearchQuery: nextSearchQuery, randomPickerMode: nextRandomPickerMode } } satisfies NavEntry, "");
    }
    setActiveView(view);
    setSelectedId(nextSelectedId);
    setPlaylistDetailOpen(false);
    setPracticeSearchMode(nextSearchMode);
    setRandomPickerMode(nextRandomPickerMode);
    setPracticeSearchQuery(nextSearchQuery);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function openFormationStudio(video: VideoItem, time = 0, volume = 80, origin: StudioEntry["origin"] = "projects", projectId?: string | null, copyFromCurrent = false) {
    if (!account.loaded) return;
    if (!account.user) { goToLogin(); return; }
    const project: StudioEntry = { video, time, volume, origin, projectId: copyFromCurrent ? undefined : projectId ?? undefined,
      newProjectId: origin === "clip" && (copyFromCurrent || projectId == null) ? crypto.randomUUID() : undefined,
      startFromOriginal: copyFromCurrent && projectId === undefined,
      copyFromProjectId: copyFromCurrent ? projectId ?? undefined : undefined,
      startFromClipPlan: projectId === null, owner: accountId, updated: Date.now() };
    ++playRequest.current;
    const entry: NavEntry = {
      mv: { video: current, sourceId, view: "formation-studio", selectedId, project },
      playlistDetailOpen: false,
    };
    window.history.pushState({ ...navigationState(), ...entry }, "");
    setStudioProject(project);
    setActiveView("formation-studio");
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  function openRandomPlaylist(playlist: Playlist) {
    ++playRequest.current;
    if (mode !== "random-dance") changeMode("random-dance", false);
    window.history.pushState({ ...navigationState(), playlistDetailOpen: true, mv: {
      video: current, sourceId, view: "random", selectedId: playlist.id,
      practiceSearchMode: false, practiceSearchQuery, randomPickerMode: true,
    } } satisfies NavEntry, "");
    setSelectedId(playlist.id);
    setActiveView("random");
    setRandomPickerMode(true);
    setPlaylistDetailOpen(true);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  useEffect(() => {
    if (!isClipView || mode !== "random-dance" || !source || !current) return;
    const eligible = source.items.filter((video) =>
      isRandomDanceReady(video.id));
    if (eligible.some((video) => video.id === current.id)) {
      randomSkipGuard.current = null;
      return;
    }
    const guardKey = `${source.id}:${current.id}:${analysisRevision}`;
    if (randomSkipGuard.current === guardKey) return;
    randomSkipGuard.current = guardKey;
    if (!eligible.length) {
      setCurrent(null);
      setSourceId(null);
      return;
    }
    const next = eligible[Math.floor(Math.random() * eligible.length)];
    startSession(source.id, next.id);
    play(next, source.id, false, "replace");
  }, [isClipView, mode, source?.id, current?.id, analysisRevision]);

  const isPracticeCatalog = activeView === "practice" && (practiceSearchMode || !current);
  const clipProjects = current && isClipView && account.user
    ? readProjects(accountId).filter((project) => project.video.id === current.id).sort((a, b) => b.updated - a.updated)
    : [];

  function defaultProjectName(video: VideoItem, projects: ReturnType<typeof readProjects>) {
    const names = new Set(projects.filter((project) => project.video.id === video.id).map((project) => project.name));
    let name = video.title;
    for (let suffix = 2; names.has(name); suffix++) name = `${video.title} (${suffix})`;
    return name;
  }

  const activeProject = account.loaded && activeView === "formation-studio" && studioProject?.owner === accountId ? studioProject : undefined;
  const savedProject = activeProject?.projectId ? readProjects(accountId).find((item) => item.id === activeProject.projectId) : undefined;
  const editingProject = activeProject?.projectId && !savedProject ? undefined : activeProject;

  if (editingProject) {
    const { video, time, volume, origin, projectId, newProjectId } = editingProject;
    const draftKey = `${editingProject.owner ?? "guest"}:${projectId || newProjectId ? "project" : origin ?? "projects"}:${projectId ?? newProjectId ?? video.id}`;
    const existingProject = newProjectId ? undefined : savedProject ?? readProjects(accountId).find((item) => item.id === video.id);
    const projectToLoad = savedProject ?? (origin === "clip" ? undefined : existingProject);
    let initialPlan = projectToLoad?.plan ?? null;
    if (!projectToLoad && !projectId) {
      if (editingProject.copyFromProjectId) {
        initialPlan = readProjects(accountId)
          .find((item) => item.id === editingProject.copyFromProjectId && item.video.id === video.id)?.plan ?? [];
      } else if (editingProject.startFromClipPlan || !newProjectId) {
        initialPlan = readAnalysisPlan(video.id);
      } else if (!editingProject.startFromOriginal) {
        initialPlan = [];
      }
    }
    return <main>
      <FormationStudio key={draftKey} videoId={video.id} videoTitle={video.title} projectName={existingProject?.name}
        hasSavedProject={Boolean(existingProject)}
        enteredFromClip={origin === "clip"}
        language={displayLanguage} duration={video.durationSec} currentTime={time} volume={volume}
        analysis={readSavedFormations(video.id) ?? []} highlights={readSavedHighlights(video.id) ?? []}
        saved={initialPlan}
        pendingDraft={studioDrafts.current.get(draftKey)}
        pendingProjectName={studioDraftNames.current.get(draftKey)}
        onDraftChange={(draft) => studioDrafts.current.set(draftKey, draft)}
        onProjectNameChange={(name) => {
          if (name === undefined) studioDraftNames.current.delete(draftKey);
          else studioDraftNames.current.set(draftKey, name);
        }}
        isAdmin={account.user?.isAdmin === true}
        onProposeOriginal={existingProject ? () => setProposingProject(existingProject) : undefined}
        randomDance={Boolean(existingProject?.randomDance)}
        onToggleRandomDance={existingProject ? () => {
          setRandomDanceProject(accountId, video.id, existingProject.randomDance ? null : existingProject.id);
          refreshProjects((revision) => revision + 1);
        } : undefined}
        onDeleteProject={existingProject ? () => {
          deleteProject(accountId, existingProject.id);
          studioDrafts.current.delete(`${accountId ?? "guest"}:project:${existingProject.id}`);
          studioDraftNames.current.delete(`${accountId ?? "guest"}:project:${existingProject.id}`);
        } : undefined}
        onClose={(destination) => {
          studioDrafts.current.delete(draftKey);
          studioDraftNames.current.delete(draftKey);
          if (origin !== "clip" && destination === "practice") {
            play(video, null);
          } else {
            window.history.back();
          }
        }}
        onSave={(plan, projectName) => {
          const id = projectId ?? newProjectId ?? video.id;
          const projects = readProjects(accountId);
          const latest = projects.find((item) => item.id === id);
          if (projectId && !latest) throw new Error("Project was deleted");
          const name = projectName ?? latest?.name ?? (newProjectId ? defaultProjectName(video, projects) : video.title);
          // keep the project's own highlights and Random Dance choice; a copy of a project also copies its highlights
          const copiedHighlights = latest ? undefined : projects.find((item) => item.id === editingProject.copyFromProjectId)?.highlights;
          storeProject({ ...latest, ...(copiedHighlights ? { highlights: copiedHighlights } : {}), id, name, video, time, volume, owner: accountId, updated: Date.now(), plan });
          if (newProjectId && window.history.state?.mv?.project?.newProjectId === newProjectId) {
            const state = window.history.state;
            window.history.replaceState({ ...state, mv: { ...state.mv, project: { ...editingProject, projectId: id, newProjectId: undefined } } }, "");
          }
        }}
      />
      <ProposeOriginalDialog project={proposingProject} language={displayLanguage} isAdmin={account.user?.isAdmin === true}
        onClose={() => setProposingProject(null)} />
    </main>;
  }

  const accountMenu = (
    <div className="settings-wrap" onClick={(event) => event.stopPropagation()}>
      <button className="settings-trigger" type="button" aria-label={tr("Settings", "การตั้งค่า")} aria-expanded={settingsOpen} onClick={() => setSettingsOpen((open) => !open)}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="3.5"/><path d="M5 20v-2a7 7 0 0 1 14 0v2"/></svg>
      </button>
      {settingsOpen && <section className="settings-popover" aria-label={tr("Account and display settings", "การตั้งค่าบัญชีและการแสดงผล")} onClick={(event) => event.stopPropagation()}>
        <h2>{tr("Account", "บัญชี")}</h2>
        <div className="settings-row"><span className="settings-label"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.5 15.1A8.6 8.6 0 0 1 8.9 3.5 8.7 8.7 0 1 0 20.5 15Z"/></svg>{tr("App theme", "ธีมแอป")}</span><button className={"settings-switch " + (appDark ? "is-on" : "")} type="button" role="switch" aria-checked={appDark} aria-label={tr("Toggle app theme", "สลับธีมแอป")} onClick={() => setAppDark((dark) => !dark)}><span>{appDark ? "☾" : "☀"}</span></button></div>
        <div className="settings-language">
          <button className="settings-row settings-language-trigger" type="button" aria-expanded={languageOpen} onClick={() => setLanguageOpen((open) => !open)}><span className="settings-label"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h11M9.5 3v2m2 0c-.7 4-3.5 7-7 8m1-5c1.2 2.5 3.5 4.5 6.5 5.5M14 19l4-10 4 10m-6.5-3h5"/></svg>{tr("Display language", "ภาษาที่แสดง")}</span><span className="settings-current">{displayLanguage}<b aria-hidden="true">›</b></span></button>
          {languageOpen && <div className="settings-language-options"><button type="button" lang="en" onClick={() => selectLanguage("English")}>English {displayLanguage === "English" && <span>✓</span>}</button><button type="button" lang="th" onClick={() => selectLanguage("ไทย")}>ไทย {displayLanguage === "ไทย" && <span>✓</span>}</button></div>}
        </div>
        {account.user && <ProfileRow user={account.user} tr={tr} onSaved={account.updateProfile} />}
        {account.user && <button className="settings-row" type="button" onClick={openUpdates}><span className="settings-label"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11H8l-4 4V5Z"/></svg>{tr("My proposals & reports", "ข้อเสนอและรายงานของฉัน")}</span><span className="settings-current">{myUpdates.unseen.length > 0 && <em className="settings-badge" aria-label={tr(`${myUpdates.unseen.length} new`, `ใหม่ ${myUpdates.unseen.length} รายการ`)}>{myUpdates.unseen.length}</em>}<b aria-hidden="true">›</b></span></button>}
        {account.user?.isAdmin && <button className="settings-row" type="button" onClick={() => { setSettingsOpen(false); navigate("admin"); }}><span className="settings-label"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 21V4m0 0h11l-2 4 2 4H5"/></svg>{tr("Originals & reports (admin)", "Original และรายงานปัญหา (admin)")}</span><span className="settings-current"><b aria-hidden="true">›</b></span></button>}
        <button className="settings-login" type="button" onClick={() => { setSettingsOpen(false); setLanguageOpen(false); if (account.user) account.logout(); else goToLogin(); }}>{account.user ? tr("Log out", "ออกจากระบบ") : tr("Log in", "เข้าสู่ระบบ")}</button>
      </section>}
    </div>
  );

  return (
    <main className={`muverse-app${appDark ? " theme-dark" : ""}${activeView === "practice" ? " practice-view" : ""}${activeView === "formation-studio" ? " formation-projects-view" : ""}`}>
      <OpeningVideo thai={th} />
      {activeView !== "formation-studio" && <header className={isPracticeCatalog ? "site-header practice-catalog-header" : "site-header"}>
        <Link href="/" className="brand" onClick={goHome} aria-label="Muverse home">
          <span>MUVERSE</span><span className="brand-spark" aria-hidden="true">✦</span>
        </Link>
        <div className="header-actions">
          {activeView !== "practice" && activeView !== "home" && <div className="header-search">
            <YouTubeSearch language={displayLanguage} key={"search-" + homeKey} activeId={current?.id} onSelect={playDiscoveredClip} onAdd={hasAccount ? addToPlaylist : undefined} likedIds={pl.likedIds} onToggleLike={hasAccount ? pl.toggleLike : undefined} />
          </div>}
          <div className={`practice-search practice-search--header${activeView === "practice" || activeView === "home" ? "" : " is-hidden"}`}>
            <YouTubeSearch language={displayLanguage} key={"practice-search-" + homeKey} inline inputRef={practiceSearchInput}
              inlineActive={activeView === "practice" && practiceSearchQuery !== null}
              inlineResultsOnPage={isPracticeCatalog} browseVideos={PRACTICE_CATALOG}
              onOpenInlinePage={activeView === "home" ? (query) => navigate("practice", selectedId, query) : undefined}
              onInlineQueryChange={setPracticeSearchQuery} activeId={current?.id} onSelect={playDiscoveredClip}
              onAdd={hasAccount ? addToPlaylist : undefined} likedIds={pl.likedIds}
              onToggleLike={hasAccount ? pl.toggleLike : undefined} />
          </div>
          {accountMenu}
        </div>
      </header>}

      {activeView === "formation-studio" && account.loaded && <FormationProjects
        accountMenu={accountMenu}
        language={displayLanguage}
        owner={accountId}
        onLogin={goToLogin}
        isAdmin={account.user?.isAdmin === true}
        onNewProject={() => {
          focusPracticeSearch.current = true;
          navigate("practice");
        }}
        onOpen={(video, time, volume, projectId) => openFormationStudio(video, time, volume, "projects", projectId)}
      />}

      {activeView === "admin" && <AdminPanel th={th} onOpenClip={(id, title) => openClipById(id, title)} />}
      {activeView === "home" && <>
      <HomeFeatureCarousel thai={th} onOpen={(feature) => {
        if (feature === "formation") navigate("formation-studio");
        else if (feature === "random") navigate("random");
        else if (feature === "practice") play(FEATURE_PRACTICE_VIDEO, null);
        else if (FEATURE_HIGHLIGHT_VIDEO) play(FEATURE_HIGHLIGHT_VIDEO, null);
        else navigate("practice");
      }} />
      <div className="ticker" aria-label="Muverse motto"><span>LESS SCROLLING. MORE DANCING.　 ✦　 REWIND. REPEAT. RELEASE.　 ✦　 FIND YOUR FREQUENCY.</span></div>
      {hasAccount && visits.loaded && visits.entries.length > 0 && <>
        <section className="home-collections jump-back-in" aria-labelledby="jump-back-in-title">
          <div className="section-heading"><div><h2 id="jump-back-in-title">{tr("JUMP BACK IN", "เล่นต่อ")}</h2></div></div>
          <div className="jump-cards">
            {visits.entries.slice(0, 6).map(({ video, playCount }) => <article className="jump-card" key={video.id}>
              <button className="jump-card-main" type="button" onClick={() => play(video, null)} aria-label={`Play ${video.title}`}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={video.thumbnail} alt="" />
                <span><strong className="youtube-origin">{video.title}</strong><small className="youtube-origin">{video.channel || "Dance video"}</small></span>
              </button>
              <span className="jump-count" title={`Opened ${playCount} times`}>▶ {playCount}</span>
            </article>)}
          </div>
        </section>
        <section className="home-collections on-repeat" aria-labelledby="on-repeat-title">
          <div className="section-heading"><div><h2 id="on-repeat-title">{tr("ON REPEAT", "เล่นซ้ำ")}</h2></div></div>
          <div className="home-cards" ref={repeatTrackRef}
          onMouseDown={(event) => {
            if (event.button !== 0) return;
            repeatDragRef.current = { startX:event.clientX, startScrollLeft:event.currentTarget.scrollLeft, moved:false };
          }}
          onMouseMove={(event) => {
            const drag = repeatDragRef.current;
            if (!drag) return;
            if (event.buttons !== 1) { repeatDragRef.current = null; return; }
            const distance = event.clientX - drag.startX;
            if (Math.abs(distance) > 4) drag.moved = true;
            if (drag.moved) event.currentTarget.scrollLeft = drag.startScrollLeft - distance;
          }}
          onMouseUp={() => {
            if (repeatDragRef.current?.moved) {
              suppressRepeatClick.current = true;
              window.setTimeout(() => { suppressRepeatClick.current = false; }, 0);
            }
            repeatDragRef.current = null;
          }}
          onMouseLeave={() => {
            if (repeatDragRef.current?.moved) {
              suppressRepeatClick.current = true;
              window.setTimeout(() => { suppressRepeatClick.current = false; }, 0);
            }
            repeatDragRef.current = null;
          }}
          onClickCapture={(event) => {
            if (!suppressRepeatClick.current) return;
            event.preventDefault();
            event.stopPropagation();
            suppressRepeatClick.current = false;
          }}
          onDragStart={(event) => event.preventDefault()}>
            {repeatEntries.slice(0, 8).map(({ video, playCount }) => <article className="repeat-card" key={video.id}>
              <button className="repeat-card-play" type="button" onClick={() => play(video, null)} aria-label={`Play ${video.title}`}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={video.thumbnail} alt="" />
                <i aria-hidden="true">▶</i>
              </button>
              <div className="repeat-card-meta"><strong className="youtube-origin" title={video.title}>{video.title}</strong><small><span className="youtube-origin">{video.channel || "Dance video"}</span> · {playCount} {playCount === 1 ? tr("play", "ครั้ง") : tr("plays", "ครั้ง")}</small></div>
              <HeartButton liked={pl.likedIds.has(video.id)} onClick={() => pl.toggleLike(video)} size={23} language={displayLanguage} />
            </article>)}
          </div>
        </section>
      </>}
      <section className="home-collections break-it-down" aria-labelledby="break-it-down-title">
        <div className="section-heading"><h2 id="break-it-down-title">{tr("BREAK IT DOWN.", "แยกท่าเต้น")}</h2></div>
        <div className="breakdown-options">
          <button className="breakdown-option groove" type="button" onClick={() => navigate("practice")}>{tr("Find your groove", "หาจังหวะของคุณ")}</button>
          <button className="breakdown-option chorus" type="button" onClick={() => navigate("practice")}>{tr("Learn the chorus", "ฝึกท่อนฮุก")}</button>
          <button className="breakdown-option challenge" type="button" onClick={() => navigate("random")}>{tr("Challenge yourself", "ท้าทายตัวเอง")}</button>
        </div>
      </section>
      {hasAccount && <section className="home-collections next-mixtape" aria-labelledby="next-mixtape-title">
        <div className="section-heading"><h2 id="next-mixtape-title">{tr("YOUR NEXT MIXTAPE.", "มิกซ์เทปของคุณ")}</h2><button className="view-playlists" type="button" onClick={() => navigate("playlists")}>{tr("View playlists", "ดูเพลย์ลิสต์")} <span aria-hidden="true">→</span></button></div>
        <div className="next-mixtape-cards">
          {pl.playlists.filter((playlist) => playlist.items.length > 0).slice(0, 3).map((playlist) => {
            const cover = playlist.cover ?? playlist.items[0]?.thumbnail;
            return <button key={playlist.id} className="home-playlist-card" type="button" onClick={() => { setSelectedId(playlist.id); navigate("playlists"); }}>
              <span className="playlist-card-art" aria-hidden="true">
                {cover && <img src={cover} alt="" loading="lazy" />}
              </span>
              {playlist.id === "liked" && <span className="playlist-favorite-pin">📌 {tr("Pinned favorite", "รายการโปรด")}</span>}
              <span className="playlist-card-caption" style={{ backgroundColor: playlist.color ?? (playlist.id === "liked" ? DEFAULT_LIKED_COLOR : DEFAULT_PLAYLIST_COLOR) }}><strong>{playlist.id === "liked" ? "Liked clips" : playlist.name}</strong><small>{playlist.id === "liked" ? tr("Your saved favorites", "คลิปโปรดที่บันทึกไว้") : `${playlist.items.length} ${tr("clips · Private", "คลิป · ส่วนตัว")}`}</small></span>
              <i aria-hidden="true">{playlist.id === "liked" ? "♥" : playlist.icon ?? DEFAULT_PLAYLIST_ICON}</i>
            </button>;
          })}
          {!pl.playlists.some((playlist) => playlist.items.length > 0) && <button className="create-mixtape" type="button" onClick={() => navigate("playlists")}>{tr("Create your first playlist", "สร้างเพลย์ลิสต์แรกของคุณ")} <span aria-hidden="true">→</span></button>}
        </div>
      </section>}
      <section className="home-collections discover-more" aria-labelledby="discover-more-title">
        <div className="section-heading"><h2 id="discover-more-title">{tr("DISCOVER MORE", "ค้นพบเพิ่มเติม")}</h2></div>
        {discoverVideos.length > 0 ? <div className="home-cards">
          {discoverVideos.map((video) => <article className="repeat-card" key={video.id}>
            <button className="repeat-card-play" type="button" onClick={() => play(video, null)} aria-label={`Play ${video.title}`}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={video.thumbnail} alt="" loading="lazy" />
              <i aria-hidden="true">▶</i>
            </button>
            <div className="repeat-card-meta"><strong className="youtube-origin" title={video.title}>{video.title}</strong><small className="youtube-origin">{video.channel || "Dance video"}</small></div>
            {hasAccount && <HeartButton liked={pl.likedIds.has(video.id)} onClick={() => pl.toggleLike(video)} size={23} language={displayLanguage} />}
          </article>)}
        </div> : <p className="discover-empty">{tr("Search for a dance clip above and it will be ready to play here.", "ค้นหาคลิปเต้นด้านบน แล้วคลิปจะแสดงที่นี่")}</p>}
      </section>
      </>}

      {current && isClipView && (
        <section id="practice" className={`current-video ${activeView === "random" ? "random-player" : ""}`}>
          <div className="practice-layout">
          <div className="player-column"><YouTubePlayer
            language={displayLanguage}
            preferredProjectId={randomDanceSessionActive ? currentRandomProject?.id ?? "" : undefined}
            onChooseRandomDanceProject={account.user ? (projectId) => {
              setRandomDanceProject(accountId, current.id, projectId);
              refreshProjects((revision) => revision + 1);
            } : undefined}
            videoId={current.id}
            videoTitle={current.title}
            onOpenFormationStudio={(time, volume, duration, projectId, copyFromCurrent) => openFormationStudio({
              ...current, durationSec: duration || current.durationSec,
            }, time, volume, "clip", projectId, copyFromCurrent)}
            showAnalysisTools={!isTutorial || current.id === SIS_MIRROR_PRACTICE_ID || clipProjects.length > 0}
            formationProjects={clipProjects}
            onRequireLogin={goToLogin}
            onSaveFormationProject={account.user ? ({ plan, time, volume, duration, projectId, name, highlights, stageCorners }) => {
              const projects = readProjects(accountId);
              const existing = projects.find((project) => project.id === projectId && project.video.id === current.id);
              if (projectId && !existing) throw new Error("Project was deleted");
              const project = existing ?? {
                id: crypto.randomUUID(), name: name?.trim() || defaultProjectName(current, projects),
                video: { ...current, durationSec: duration || current.durationSec },
                owner: accountId, time, volume,
              };
              storeProject({ ...project, plan, ...(highlights ? { highlights } : {}), ...(stageCorners ? { stageCorners } : {}), updated: Date.now() });
              refreshProjects((revision) => revision + 1);
              return project.id;
            } : undefined}
            onEnded={() => step(1, false)}
            onPrevious={() => step(-1, false)}
            onNext={() => step(1, false)}
            enableFocusRange={randomDanceSessionActive}
            focusRange={focusRange}
            onFocusRangeEnd={() => step(1, false)}
            loopOne={!!source && mode === "single"}
            highlights={auto.segments}
            onHighlightsChange={account.user?.isAdmin ? auto.saveEdits : undefined}
            videoFooter={source ? (
              <div className="video-footer-actions">
                  <button type="button" onClick={() => step(-1, false)}>⏮ {tr("Previous", "ก่อนหน้า")}</button>
                  <button type="button" onClick={() => step(1, false)}>{tr("Next", "ถัดไป")} ⏭</button>
                  <small className="video-source-note">{tr(`Playing from “${source.name}”`, `กำลังเล่นจาก “${source.name}”`)}</small>
                  <span className={"play-mode-pill " + (mode === "random-dance" ? "is-random" : "")}>{mode === "random-dance" ? tr("RANDOM DANCE", "สุ่มเต้น") : th ? ({ sequential: "วนซ้ำแบบเรียง", shuffle: "วนซ้ำแบบสุ่ม", single: "วนซ้ำคลิปเดียว" } as const)[mode] : ({ sequential: "Repeat in order", shuffle: "Shuffle repeat", single: "Repeat one" } as const)[mode]}</span>
              </div>
            ) : undefined}
            videoInfo={<VideoInfo videoId={current.id} fallbackTitle={current.title} fallbackChannel={current.channel} language={displayLanguage}
              actions={<div className="video-info-feedback-actions">
                {hasAccount && <>
                  <HeartButton liked={pl.likedIds.has(current.id)} onClick={() => pl.toggleLike(current)} language={displayLanguage} />
                  <button type="button" className="video-info-action-button" onClick={() => addToPlaylist(current)} aria-label={tr("Add to playlist", "เพิ่มเข้าเพลย์ลิสต์")} title={tr("Add to playlist", "เพิ่มเข้าเพลย์ลิสต์")}>
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h13M4 10h13M4 15h8M19 14v7m-3.5-3.5h7" /></svg>
                  </button>
                </>}
                <ReportButton videoId={current.id} videoTitle={current.title} language={displayLanguage} compact />
              </div>}
            />}
          /></div>
          </div>
          {!isTutorial && <>
          {auto.status === "loading" && <p className="highlight-processing" role="status"><span className="status-pulse" /> {tr("Finding automatic highlights…", "กำลังประมวลผลเพื่อแสดงไฮไลท์อัตโนมัติ…")}</p>}
          {["queued", "busy"].includes(auto.audioStatus ?? "") && <p><small>{tr("Waiting in the audio analysis queue. You can keep playing…", "กำลังรอคิววิเคราะห์เสียง สามารถเล่นคลิปต่อได้…")}</small></p>}
          {auto.audioStatus === "downloading" && <p><small>{tr("Preparing this clip's audio…", "กำลังเตรียมเสียงของคลิปนี้…")}</small></p>}
          {auto.audioStatus === "decoding" && <p><small>{tr("Reading this clip's audio…", "กำลังอ่านไฟล์เสียงของคลิปนี้…")}</small></p>}
          {auto.audioStatus === "separating" && <p><small>{tr("Separating vocals and instruments. This step uses a lot of CPU…", "กำลังแยกเสียงร้องและเครื่องดนตรี ขั้นตอนนี้ใช้ CPU มาก…")}</small></p>}
          {auto.audioStatus === "features" && <p><small>{tr("Preparing audio features for analysis…", "กำลังเตรียมข้อมูลเสียงสำหรับวิเคราะห์…")}</small></p>}
          {auto.audioStatus === "loading-model" && <p><small>{tr("Loading the audio analysis model…", "กำลังโหลดโมเดลวิเคราะห์เสียง…")}</small></p>}
          {auto.audioStatus === "analyzing" && <p><small>{tr("Analyzing this clip's audio. You can keep playing…", "กำลังวิเคราะห์เสียงของคลิปนี้ สามารถเล่นคลิปต่อได้…")}</small></p>}
          {auto.audioStatus === "timeout" && <p><small>{auto.audioStage === "separating" ? tr("Audio analysis took too long while separating vocals. Stopped waiting and used the earlier highlight data.", "วิเคราะห์เสียงใช้เวลานานเกินไปในขั้นแยกเสียง หยุดรอแล้วและใช้ข้อมูลไฮไลท์จากระบบเดิม") : tr("Audio analysis took too long. Stopped waiting and used the earlier highlight data.", "วิเคราะห์เสียงใช้เวลานานเกินไป หยุดรอแล้วและใช้ข้อมูลไฮไลท์จากระบบเดิม")}</small></p>}
          {auto.audioStatus === "failed" && <p><small>{(([en, thai]) => tr(en, thai))(AUDIO_FAILURE_REASON[auto.audioFailure ?? ""] ?? ["Could not analyze this clip's audio.", "วิเคราะห์เสียงของคลิปนี้ไม่ได้"])} · {tr("Using the earlier highlight data.", "ใช้ข้อมูลไฮไลท์จากระบบเดิม")}</small></p>}
          {auto.status === "none" && !["failed", "timeout"].includes(auto.audioStatus ?? "") && <small>{(([en, thai]) => tr(en, thai))(NO_HIGHLIGHT_REASON[auto.reason ?? ""] ?? NO_HIGHLIGHT_REASON.default)}</small>}
          {auto.status === "error" && <small>{tr("Could not analyze the hook.", "วิเคราะห์ท่อนฮุคไม่สำเร็จ")}{th && auto.reason ? `: ${auto.reason}` : ""}</small>}
          </>}
        </section>
      )}

      {activeView === "practice" && current && !practiceSearchMode && sourceId === null && (
        <PracticeRecommendations key={current.id} current={current} language={displayLanguage} likedIds={pl.likedIds}
          candidates={[...(practiceSearchClips.current.get(current.id) ?? []), ...PRACTICE_DISCOVERY]}
          onPlay={playDiscoveredClip} onToggleLike={hasAccount ? pl.toggleLike : undefined} />
      )}

      {activeView === "random" && randomPickerMode && !playlistDetailOpen && <section className="random-landing content-section">
        <div className="random-landing-heading">
          <span className="eyebrow">{tr("THE NONSTOP DANCE FLOOR", "แดนซ์ฟลอร์เต้นไม่หยุด")}</span>
          <h1>{tr("RANDOM DANCE.", "เต้นแบบสุ่ม")}</h1>
          <p>{tr("Choose a playlist to start your random dance session.", "เลือกเพลย์ลิสต์เพื่อเริ่มเซสชันเต้นแบบสุ่ม")}</p>
          {hasAccount && <div className="random-source" role="group" aria-labelledby="random-source-label">
            <span id="random-source-label">{tr("Highlights & formations", "ไฮไลต์และฟอร์เมชัน")}</span>
            <div className="random-source__switch">
              <button type="button" aria-pressed={randomSource === "original"} onClick={() => changeRandomSource("original")}>Original</button>
              <button type="button" aria-pressed={randomSource === "projects"} onClick={() => changeRandomSource("projects")}>My Projects</button>
            </div>
            <small>{randomSource === "original"
              ? tr("Uses each clip's Original highlights and formation.", "ใช้ไฮไลต์และฟอร์เมชัน Original ของแต่ละคลิป")
              : tr("Uses the project you picked for each clip (set it in Practice › My Projects or in Studio). Clips without one use Original.",
                "ใช้โปรเจกต์ที่คุณเลือกไว้ให้แต่ละคลิป (ตั้งได้ที่ Practice › My Projects หรือใน Studio) คลิปที่ไม่ได้เลือกจะใช้ Original")}</small>
          </div>}
        </div>
        {hasAccount && <>
        <div className="random-section-heading">
          <h2>{tr("My Playlists", "เพลย์ลิสต์ของฉัน")}</h2>
          <button type="button" className="random-view-all" onClick={() => navigate("playlists")}>{tr("View all", "ดูทั้งหมด")} <span aria-hidden="true">→</span></button>
        </div>
        <div className="random-playlist-grid">
          {pl.playlists.filter((playlist) => playlist.items.length > 0).slice(0, 3).map((playlist, index) => {
            const cover = playlist.cover ?? playlist.items[0]?.thumbnail;
            const accent = playlist.color ?? ["#b99aff", "#c9ff25", "#ff7738"][index % 3];
            return <article className="random-playlist-card" key={playlist.id} style={{ "--random-card-accent": accent } as CSSProperties}>
              <div className="random-playlist-copy">
                <h3>{playlist.name}</h3>
                <p>{tr("Playlist · Highlights", "เพลย์ลิสต์ · ไฮไลท์")}</p>
                <div className="random-playlist-actions">
                  <button type="button" className="random-start-button" onClick={() => startRandomPlaylist(playlist)}><span aria-hidden="true">▶</span> {tr("Start", "เริ่ม")}</button>
                  <button type="button" className="random-list-button" onClick={() => openRandomPlaylist(playlist)} aria-label={`${tr("Open", "เปิด")} ${playlist.name}`} title={tr("Open playlist", "เปิดเพลย์ลิสต์")}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h10"/><circle cx="18" cy="18" r="3"/><path d="M18 16.5v3M16.5 18h3"/></svg></button>
                </div>
              </div>
              {cover && <button type="button" className="random-playlist-cover" onClick={() => startRandomPlaylist(playlist)} aria-label={`${tr("Start", "เริ่ม")} ${playlist.name}`}><img src={cover} alt="" /></button>}
            </article>;
          })}
          {!pl.playlists.some((playlist) => playlist.items.length > 0) && <p className="random-empty">{tr("Add clips to a playlist to start a Random Dance session.", "เพิ่มคลิปลงเพลย์ลิสต์เพื่อเริ่มเซสชันเต้นแบบสุ่ม")}</p>}
        </div>
        </>}
        <div className="random-section-heading random-recommended-heading"><h2>{tr("Recommended", "แนะนำ")}</h2></div>
        <div className="random-playlist-grid random-recommended-grid">
          {[
            { id: "recommended:trending", name: tr("Trending", "กำลังมาแรง"), subtitle: tr("Trending dance clips", "คลิปเต้นที่กำลังมาแรง") },
            { id: "recommended:tpop", name: "T-pop", subtitle: tr("T-pop dance clips", "คลิปเต้นเพลง T-pop") },
            { id: "recommended:kpop-mix", name: "K-pop Mix", subtitle: tr("K-pop dance clips", "คลิปเต้น K-pop") },
          ].map((recommendation) => {
            const playlist = BUILT_IN_RECOMMENDED.find((item) => item.id === recommendation.id)!;
            const cover = playlist.items[0]?.thumbnail;
            return <article className="random-playlist-card" key={recommendation.id} style={{ "--random-card-accent": playlist.color } as CSSProperties}>
              <div className="random-playlist-copy"><h3>{recommendation.name}</h3><p>{recommendation.subtitle}</p><div className="random-playlist-actions">
                <button type="button" className="random-start-button" onClick={() => startRandomPlaylist(playlist)}><span aria-hidden="true">▶</span> {tr("Start", "เริ่ม")}</button>
                <button type="button" className="random-list-button" onClick={() => openRandomPlaylist(playlist)} aria-label={`${tr("Open", "เปิด")} ${recommendation.name}`} title={tr("Open playlist", "เปิดเพลย์ลิสต์")}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h10"/><circle cx="18" cy="18" r="3"/><path d="M18 16.5v3M16.5 18h3"/></svg></button>
              </div></div>{cover && <button type="button" className="random-playlist-cover" onClick={() => startRandomPlaylist(playlist)} aria-label={`${tr("Start", "เริ่ม")} ${recommendation.name}`}><img src={cover} alt="" /></button>}
            </article>;
          })}
        </div>
      </section>}

      {(activeView === "playlists" || (activeView === "random" && playlistDetailOpen)) && <section id="playlists" className="content-section playlist-section">
      <div className="section-heading">
        <div>
          {activeView === "random" && <span className="eyebrow">{tr("RANDOM DANCE", "สุ่มเต้น")}</span>}
          {activeView === "playlists" && hasAccount && <span className="eyebrow">{tr("YOUR COLLECTION", "คอลเลกชันของคุณ")}</span>}
          <h2>{activeView === "random" ? tr("Choose a Playlist", "เลือกเพลย์ลิสต์") : hasAccount ? tr("My Playlists", "เพลย์ลิสต์ของฉัน") : tr("Recommended Playlists", "เพลย์ลิสต์แนะนำ")}</h2>
        </div>
        {activeView === "random" && <span className="section-side-note">{tr("Choose a playlist to start a Random Dance session.", "เลือกเพลย์ลิสต์เพื่อเริ่มเซสชันเต้นแบบสุ่ม")}</span>}
        {activeView === "playlists" && hasAccount && <button className="playlist-create-trigger" type="button" onClick={() => setCreatePlaylistOpen(true)}>{tr("Create playlist", "สร้างเพลย์ลิสต์")}</button>}
      </div>
      <PlaylistPanel
        language={displayLanguage}
        key={`pl-${homeKey}-${activeView}`}
        playlists={hasAccount ? pl.playlists : BUILT_IN_RECOMMENDED}
        selected={selected}
        readOnly={!hasAccount || !!selected?.id.startsWith("recommended:")}
        playingId={activeView === "random" ? undefined : current?.id}
        playingFromSelected={false}
        likedIds={pl.likedIds}
        onToggleLike={hasAccount ? pl.toggleLike : undefined}
        mode={mode}
        onModeChange={(nextMode) => changeMode(nextMode, false)}
        onExitPlaylist={() => { if (activeView !== "random" && mode === "random-dance") changeMode("sequential"); }}
        onDetailOpenChange={setPlaylistDetailOpen}
        onPlayAll={playAll}
        onSelect={(id) => navigate(activeView === "random" ? "random" : "playlists", id)}
        onRename={pl.renamePlaylist}
        onSetAppearance={pl.setAppearance}
        onSetCover={pl.setCover}
        onDelete={pl.deletePlaylist}
        onPlay={(video) => {
          if (!selected) return;
          if (mode === "random-dance" &&
            !isRandomDanceReady(video.id)) {
            setNotice(tr("This clip does not have both highlights and a formation yet, so Random Dance skips it.", "คลิปนี้ยังไม่มีผลไฮไลท์และฟอร์เมชันที่บันทึกครบ จึงข้ามในโหมด Random Dance"));
            return;
          }
          if (mode === "random-dance") startSession(selected.id, video.id);
          else recordManual(selected.id, video.id);
          play(video, selected.id);
        }}
        onRemove={(videoId) => selected && pl.removeTrack(selected.id, videoId)}
        onMove={(index, dir) => selected && pl.moveTrack(selected.id, index, dir)}
      />
      {mode === "random-dance" && activeView === "random" && playlistDetailOpen && selected && <p className="random-status"><span className="status-pulse" /> {th ? `โหมดสุ่มเต้น: พร้อมเล่น ${randomDanceEligibleCount}/${selected.items.length} คลิปที่บันทึกไฮไลท์และฟอร์เมชันแล้ว · จะสุ่มให้ครบก่อนเริ่มวนรอบใหม่` : `Random Dance: ${randomDanceEligibleCount}/${selected.items.length} eligible clips · shuffled before repeating`}</p>}
      </section>}

      {isPracticeCatalog && <section id="discover" className="practice-catalog" aria-labelledby="practice-catalog-title">
        <h1 id="practice-catalog-title">{tr("Dance Practice", "ฝึกเต้น")}</h1>
        <p className="practice-catalog-intro">{tr("Find your next move. Choose a clip to start practicing.", "เลือกคลิปแล้วเริ่มฝึกเต้นได้เลย")}</p>
        <div id="practice-search-results-host" />
      </section>}

      {createPlaylistOpen && (
        <div className="playlist-create-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setCreatePlaylistOpen(false); }}>
          <form className="playlist-create-modal" role="dialog" aria-modal="true" aria-labelledby="create-playlist-title" onSubmit={(event) => {
            event.preventDefault();
            if (!createPlaylistName.trim()) return;
            pl.createPlaylist(createPlaylistName, { icon: newPlaylistIcon, color: newPlaylistColor, visibility: newPlaylistVisibility });
            setCreatePlaylistName("");
            setNewPlaylistIcon(DEFAULT_PLAYLIST_ICON);
            setNewPlaylistColor(DEFAULT_PLAYLIST_COLOR);
            setNewPlaylistVisibility("private");
            setIconPickerOpen(false);
            setCreatePlaylistOpen(false);
          }}>
            <button className="playlist-create-back" type="button" onClick={() => setCreatePlaylistOpen(false)} aria-label="Back">←</button>
            <h2 id="create-playlist-title">{tr("Make it yours.", "สร้างเพลย์ลิสต์ในแบบคุณ")}</h2>
            <p>{tr("Give your playlist an icon and a name.", "เลือกไอคอนและตั้งชื่อเพลย์ลิสต์")}</p>
            <div className="playlist-create-name">
              <button className="playlist-icon-current" type="button" aria-label={tr("Choose playlist icon", "เลือกไอคอนเพลย์ลิสต์")} aria-expanded={iconPickerOpen} onClick={() => setIconPickerOpen((open) => !open)}>{newPlaylistIcon}</button>
              <input autoFocus value={createPlaylistName} onChange={(event) => setCreatePlaylistName(event.target.value)} placeholder={tr("My next obsession", "เพลย์ลิสต์โปรดของฉัน")} aria-label={tr("Playlist name", "ชื่อเพลย์ลิสต์")} maxLength={60} />
            </div>
            {iconPickerOpen && <div className="playlist-icon-options" aria-label="Playlist icon options">{["✦", "♥", "ϟ", "♫", "★", "✿"].map((icon) => <button key={icon} type="button" className={icon === newPlaylistIcon ? "selected" : ""} aria-pressed={icon === newPlaylistIcon} onClick={() => { setNewPlaylistIcon(icon); setIconPickerOpen(false); }}>{icon}</button>)}</div>}
            <div className="playlist-create-colors" role="group" aria-label={tr("Playlist color", "สีเพลย์ลิสต์")}>
              <span>{tr("COLOR", "สี")}</span>
              {PLAYLIST_COLORS.map((color) => <button key={color} type="button" style={{ "--playlist-swatch": color } as CSSProperties} aria-label={color} aria-pressed={newPlaylistColor === color} onClick={() => setNewPlaylistColor(color)} />)}
            </div>
            <fieldset className="playlist-visibility"><legend>{tr("VISIBILITY", "การมองเห็น")}</legend><div>
              <button type="button" className={newPlaylistVisibility === "private" ? "selected" : ""} aria-pressed={newPlaylistVisibility === "private"} onClick={() => setNewPlaylistVisibility("private")}>{tr("Private", "ส่วนตัว")} {newPlaylistVisibility === "private" ? "✓" : ""}</button>
              <button type="button" className={newPlaylistVisibility === "public" ? "selected" : ""} aria-pressed={newPlaylistVisibility === "public"} onClick={() => setNewPlaylistVisibility("public")}>{tr("Public", "สาธารณะ")} {newPlaylistVisibility === "public" ? "✓" : ""}</button>
            </div></fieldset>
            <button className="playlist-create-submit" type="submit" disabled={!createPlaylistName.trim()}>{tr("Create playlist", "สร้างเพลย์ลิสต์")} →</button>
          </form>
        </div>
      )}

      {pendingAddVideo && (
        <div
          className="add-playlist-backdrop"
          role="presentation"
          onMouseDown={(event) => { if (event.target === event.currentTarget) setPendingAddVideo(null); }}
        >
          <section className="add-playlist-dialog" role="dialog" aria-modal="true" aria-labelledby="add-playlist-title">
            <h2 id="add-playlist-title">{tr("Add to a playlist", "เลือก playlist ปลายทาง")}</h2>
            <p>{pendingAddVideo.title}</p>
            <label>
              {tr("Choose an existing playlist", "เลือก playlist ที่มีอยู่")}
              <select value={addDestinationId} onChange={(event) => { setAddDestinationId(event.target.value); setNewPlaylistName(""); }}>
                <option value="">{tr("Choose a playlist", "เลือก playlist")}</option>
                {addablePlaylists.map((playlist) => (
                  <option key={playlist.id} value={playlist.id}>{playlist.name}</option>
                ))}
                {playlistsAlreadyContainingVideo.map((playlist) => (
                  <option key={playlist.id} value={playlist.id} disabled style={{ color: "#999" }}>
                    {playlist.name} — {tr("already in this playlist", "อยู่ในเพลย์ลิสต์แล้ว")}
                  </option>
                ))}
              </select>
            </label>
            {addDestinationHasVideo && <small role="status">{tr("This clip is already in that playlist.", "คลิปนี้อยู่ใน playlist นี้แล้ว")}</small>}
            <label>
              {tr("Or create a new playlist", "หรือสร้าง playlist ใหม่")}
              <input value={newPlaylistName} onChange={(event) => { setNewPlaylistName(event.target.value); if (event.target.value) setAddDestinationId(""); }} placeholder={tr("New playlist name", "ชื่อ playlist ใหม่")} />
            </label>
            <div>
              <button type="button" onClick={() => setPendingAddVideo(null)}>{tr("Cancel", "ยกเลิก")}</button>
              <button type="button" onClick={confirmAddToPlaylist} disabled={!newPlaylistName.trim() && (!addDestinationId || addDestinationHasVideo)}>{tr("Add clip", "เพิ่มคลิป")}</button>
            </div>
          </section>
        </div>
      )}
      {notice && <div className="app-notice" role="alert">
        <span>{notice}</span>
        <button type="button" onClick={() => setNotice(null)} aria-label={tr("Close", "ปิด")}>×</button>
      </div>}
      {!notice && showUpdatesNotice && <div className="app-notice app-notice--updates" role="status">
        <span>{summarizeUnseen(myUpdates.unseen, tr, th)}</span>
        <button type="button" className="app-notice__action" onClick={openUpdates}>{tr("View", "ดู")}</button>
        <button type="button" onClick={() => setUpdatesNoticeHidden(unseenSignature)} aria-label={tr("Close", "ปิด")}>×</button>
      </div>}
      <MyUpdatesDialog open={updatesOpen} updates={myUpdates.updates} unseenKeys={updatesUnseenAtOpen} tr={tr} th={th}
        onClose={closeUpdates} onOpenClip={(id, title) => { closeUpdates(); openClipById(id, title); }} />
      <nav className="bottom-nav" aria-label={tr("Main navigation", "เมนูหลัก")}>
        {([["home", tr("Home", "หน้าหลัก")], ["random", tr("Random Dance", "สุ่มเต้น")], ["practice", tr("Practice", "ฝึกเต้น")], ["formation-studio", tr("My Projects", "โปรเจกต์ของฉัน")], ["playlists", tr("Playlists", "เพลย์ลิสต์")]] as const).map(([view, label]) => <button type="button" key={view} className={activeView === view ? "active" : ""} onClick={() => navigate(view)} aria-current={activeView === view ? "page" : undefined}><span aria-hidden="true"><NavIcon name={view} /></span><small>{label}</small></button>)}
      </nav>
    </main>
  );
}
