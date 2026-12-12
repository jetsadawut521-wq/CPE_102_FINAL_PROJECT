"use client";
// components/youtube-player.tsx
// เครื่องเล่น YouTube IFrame API พร้อมฟีเจอร์:
// เล่น/หยุด, Seekbar, แตะสองครั้งข้าม/ย้อน 10 วิ, ปรับเสียง (จำค่าไว้), กลับด้านซ้าย-ขวา,
// คีย์ลัด (Space / ← → / ↑ ↓), เต็มจอ

import { useCallback, useEffect, useId, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { YT_STATE, formatTime, loadYouTubeApi, youtubePlaybackStart, type YTEvent, type YTPlayer } from "@/lib/youtube";
import type { AutoSegment } from "@/lib/highlight-analysis";
import { cacheOriginalFormations, readAnalysisPlan, readSavedFormations, readStageCalibration, saveStageCalibration,
  type FormationSnapshot as SavedFormationSnapshot, type StageCorner as SavedStageCorner } from "@/lib/analysis-storage";
import { dotColor, fitFormationPlanToVideo, sectionAt, seedFormationPlan, type FormationSection } from "@/lib/formation-plan";
import MetronomePanel from "@/components/metronome-panel";
import "./youtube-player.css";

export interface ProjectChange {
  plan: FormationSection[];
  projectId?: string;
  name?: string;
  highlights?: AutoSegment[];
  stageCorners?: StageCorner[];
  time: number;
  volume: number;
  duration: number;
}

interface Props {
  language?: string;
  videoId: string;
  videoTitle?: string;
  showAnalysisTools?: boolean;
  formationProjects?: { id: string; name: string; plan: FormationSection[]; highlights?: AutoSegment[]; randomDance?: boolean }[];
  /** เลือกโปรเจกต์ที่ Random Dance ใช้กับคลิปนี้ (null = ไม่เลือก ใช้ Original) */
  onChooseRandomDanceProject?: (projectId: string | null) => void;
  /** Random Dance: project whose formation/highlights to show ("" = Original). Undefined = the user picks. */
  preferredProjectId?: string;
  /** Save into a project (new when projectId is undefined). Returns the project id. */
  onSaveFormationProject?: (change: ProjectChange) => string;
  /** Guests: called instead of editing/saving, to ask them to log in. */
  onRequireLogin?: () => void;
  onOpenFormationStudio?: (time: number, volume: number, duration: number, projectId?: string | null, copyFromCurrent?: boolean) => void;
  autoPlay?: boolean;
  onEnded?: () => void;
  onPrevious?: () => void;
  onNext?: () => void;
  onError?: (code: number) => void; // รหัส error จาก YouTube (เช่น 101/150 = ฝังไม่ได้)
  loopOne?: boolean; // เล่นคลิปนี้ซ้ำไปเรื่อย ๆ: จบแล้วเริ่มใหม่เองและไม่เรียก onEnded
  highlights?: AutoSegment[]; // ไฮไลต์ Original ของคลิป แสดงบนแถบกรอ (ว่าง = ไม่แสดง)
  /** admin เท่านั้น: บันทึกไฮไลต์ Original ผู้ใช้ทั่วไปแก้ไฮไลต์ในโปรเจกต์ */
  onHighlightsChange?: (segments: AutoSegment[]) => void;
  enableFocusRange?: boolean; // อนุญาตให้โหมด Random Dance ข้าม/หยุดตามช่วงที่กำหนด
  focusRange?: { start: number; end: number; key: string };
  onFocusRangeEnd?: () => void;
  videoInfo?: ReactNode;
  videoFooter?: ReactNode;
}

const NO_HIGHLIGHTS: AutoSegment[] = [];
const NEW_PROJECT = "__new-project__";
const FORMATION_UNDO_LIMIT = 80;
type FormationEdit = {
  sections: FormationSection[];
  /** Project being edited. Undefined = a new project copied from a read-only source (Original never changes). */
  projectId?: string;
  newName: string;
  copySections: FormationSection[] | null;
  copySource: "original" | "clip";
  sectionId: string;
  pointIndex: number | null;
  past: FormationSection[][];
  group?: number;
};

function recordFormationEdit(edit: FormationEdit, sections: FormationSection[], group?: number): FormationEdit {
  return {
    ...edit,
    sections,
    group,
    past: group !== undefined && edit.group === group
      ? edit.past : [...edit.past, edit.sections].slice(-FORMATION_UNDO_LIMIT),
  };
}

const WAVEFORM_BARS = Array.from({ length: 64 }, (_, index) =>
  Math.round(20 + Math.abs(Math.sin(index * 1.37) * Math.sin(index * 0.21 + 1)) * 76),
);

const SKIP_SECONDS = 10; // แตะสองครั้งบนจอ
const KEY_SKIP_SECONDS = 5; // ปุ่มลูกศรซ้าย/ขวา
const VOLUME_STEP = 5; // ปุ่มลูกศรขึ้น/ลง ต่อครั้ง (ปรับเลขนี้ได้)
const DEFAULT_VOLUME = 80;
const DOUBLE_TAP_MS = 280;
const IDLE_MS = 3000; // ไม่ขยับเมาส์นานเท่านี้ตอนเต็มจอ → ซ่อนทุกอย่างบนจอ
const VOLUME_KEY = "muverse:volume";
const RATE_KEY = "muverse:rate";
const RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

// YouTube อาจคืนค่า undefined/NaN ก่อนวิดีโอโหลดเสร็จ จึงแปลงเป็น 0 เสมอ
const safe = (n: unknown): number => (typeof n === "number" && Number.isFinite(n) ? n : 0);
const clampVolume = (v: number) => Math.min(100, Math.max(0, Math.round(v)));

// ช่องกรอกข้อความ: ห้ามดักคีย์ลัด ไม่งั้นพิมพ์ค้นหาไม่ได้ (เว้นวรรค/ลูกศรต้องใช้งานปกติ)
function isTextEntry(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  if (el instanceof HTMLInputElement) {
    return !["range", "checkbox", "radio", "button", "submit", "reset"].includes(el.type);
  }
  return false;
}

type FlashState = { text: string; pos: "left" | "right" | "center" };
type HighlightDrag = { index: number; pointerId: number; edge: "start" | "end" | "move"; originX: number; start: number; end: number };
type HighlightRange = { index: number; start: number; end: number };
type FormationSnapshot = SavedFormationSnapshot;
type StageCorner = SavedStageCorner;
const DEFAULT_CALIBRATION: StageCorner[] = [
  { x: 0.18, y: 0.34 }, { x: 0.82, y: 0.34 },
  { x: 0.82, y: 0.82 }, { x: 0.18, y: 0.82 },
];

export default function YouTubePlayer({ language = "English", videoId, videoTitle, showAnalysisTools = true, formationProjects = [], onSaveFormationProject, onOpenFormationStudio, autoPlay = true, onEnded, onPrevious, onNext, onError, loopOne = false, highlights: originalHighlights = NO_HIGHLIGHTS,
  onHighlightsChange, preferredProjectId, onChooseRandomDanceProject, onRequireLogin, enableFocusRange = false, focusRange, onFocusRangeEnd, videoInfo, videoFooter }: Props) {
  const th = language === "ไทย";
  const tr = (english: string, thai: string) => th ? thai : english;
  // แผน/ไฮไลต์ที่แสดง: Original เป็นค่าเริ่มต้น หรือโปรเจกต์ที่ผู้ใช้เลือก (โปรเจกต์ที่ไม่มีไฮไลต์ของตัวเองใช้ของ Original)
  const [formationProjectId, setFormationProjectId] = useState(preferredProjectId ?? "");
  // Guests can view and play; editing, saving and analysis ask them to log in.
  const loginRequired = !onSaveFormationProject && Boolean(onRequireLogin);
  // Re-analysis when the clip already has an Original goes into a project the user picks (never the Original).
  const [analysisTarget, setAnalysisTarget] = useState<string>(NEW_PROJECT);
  const [analysisName, setAnalysisName] = useState("");
  const [analysisInto, setAnalysisInto] = useState<string | null>(null);
  const projectHighlights = formationProjects.find((project) => project.id === formationProjectId)?.highlights;
  const projectHighlightsKey = JSON.stringify(projectHighlights ?? null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const highlights = useMemo(() => projectHighlights ?? originalHighlights, [projectHighlightsKey, originalHighlights]);
  // บอกให้ชัดว่าไฮไลต์ที่เห็นมาจากไหน: โปรเจกต์ที่ไม่มีไฮไลต์ของตัวเองจะใช้ของ Original
  const highlightProjectName = formationProjects.find((project) => project.id === formationProjectId)?.name;
  const highlightCount = highlights.length
    ? tr(`${highlights.length} highlight${highlights.length === 1 ? "" : "s"}`, `${highlights.length} ไฮไลท์`)
    : tr("No highlights yet", "ยังไม่มีไฮไลท์");
  const highlightSummary = projectHighlights
    ? `${highlightCount} · ${tr(`from project “${highlightProjectName}”`, `จากโปรเจกต์ “${highlightProjectName}”`)}`
    : highlightProjectName
      ? `${highlightCount} · ${tr("from the Original (this project has none of its own)", "จาก Original (โปรเจกต์นี้ยังไม่มีไฮไลท์ของตัวเอง)")}`
      : `${highlightCount} · ${tr("Original", "Original")}`;
  const languageRef = useRef(language);
  useEffect(() => { languageRef.current = language; }, [language]);
  const rootRef = useRef<HTMLDivElement>(null);
  const waveformTrackRef = useRef<HTMLDivElement>(null);
  const highlightDragRef = useRef<HighlightDrag | null>(null);
  const highlightRangeRef = useRef<HighlightRange | null>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<YTPlayer | null>(null);
  const videoIdRef = useRef(videoId);
  const loadedIdRef = useRef<string | null>(null);
  const onEndedRef = useRef(onEnded);
  const loopOneRef = useRef(loopOne);
  const hlRef = useRef(highlights);
  const activeHlRef = useRef<number | null>(null);
  const loopHlRef = useRef(false);
  const [activeHl, setActiveHl] = useState<number | null>(null); // ท่อนที่ผู้ใช้เลือกอยู่
  const [loopHl, setLoopHl] = useState(false); // วนซ้ำเฉพาะท่อนที่เลือก
  const [highlightRangePreview, setHighlightRangePreview] = useState<HighlightRange | null>(null);
  const [highlightDraft, setHighlightDraft] = useState<HighlightDraft[] | null>(null);
  const waveformHighlights = highlightDraft?.map(toHighlightSegment) ?? highlights;
  const [showPracticePanel, setShowPracticePanel] = useState(true);

  const onErrorRef = useRef(onError);
  const playingRef = useRef(false);
  const focusEndRef = useRef(onFocusRangeEnd);
  const focusRangeRef = useRef(focusRange);
  // Keep the active range in sync during render so a stale Random Dance range
  // cannot pause a clip after the parent has left that mode.
  focusRangeRef.current = enableFocusRange ? focusRange : undefined;
  const focusEndHandledRef = useRef(false);
  const loadedFocusKeyRef = useRef("");
  const countdownAudioRef = useRef<AudioContext | null>(null);
  const rateRef = useRef(1);
  const volumeRef = useRef(DEFAULT_VOLUME); // ค่าเสียงล่าสุด ใช้ได้ใน callback ของ YouTube โดยไม่ติดค่าเก่า
  const previousVolumeRef = useRef(DEFAULT_VOLUME);
  const lastTap = useRef<{ side: "left" | "right"; at: number; timer?: number } | null>(null);
  const flashTimer = useRef<number | undefined>(undefined);

  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [focusCountdown, setFocusCountdown] = useState<number | null>(null);
  const seekDragging = useRef(false);
  const pendingVideoSeek = useRef<{ time: number; until: number } | null>(null);
  const [seekVersion, setSeekVersion] = useState(0);

  // Beep once whenever the visible Random Dance countdown changes (3, 2, 1).
  useEffect(() => {
    if (focusCountdown === null) return;
    let cancelled = false;

    const playCountdownBeep = async () => {
      try {
        const context = countdownAudioRef.current ?? new AudioContext();
        countdownAudioRef.current = context;
        if (context.state === "suspended") await context.resume();
        if (cancelled) return;

        const oscillator = context.createOscillator();
        const gain = context.createGain();
        const now = context.currentTime;
        const pitch = focusCountdown === 1 ? 1046 : focusCountdown === 2 ? 880 : 740;
        oscillator.type = "sine";
        oscillator.frequency.setValueAtTime(pitch, now);
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.exponentialRampToValueAtTime(0.18, now + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.2);
        oscillator.connect(gain);
        gain.connect(context.destination);
        oscillator.start(now);
        oscillator.stop(now + 0.21);
      } catch {
        // Browser audio policy may block the synthesized beep; playback continues normally.
      }
    };

    void playCountdownBeep();
    return () => { cancelled = true; };
  }, [focusCountdown]);
  const [volume, setVolume] = useState(DEFAULT_VOLUME);
  const [mirrored, setMirrored] = useState(false);
  const [flash, setFlash] = useState<FlashState | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [rate, setRate] = useState(1);
  const [menuOpen, setMenuOpen] = useState(false);
  const [idle, setIdle] = useState(false);
  const idleTimer = useRef<number | undefined>(undefined);
  const formationAbortRef = useRef<AbortController | null>(null);
  const [formationStatus, setFormationStatus] = useState<"off" | "loading" | "running" | "ready" | "error">("off");
  const [formationError, setFormationError] = useState<string | null>(null);
  const [formationTimeline, setFormationTimeline] = useState<FormationSnapshot[]>([]);
  const [formationStage, setFormationStage] = useState<string | null>(null);
  const [calibrationArmed, setCalibrationArmed] = useState(false);
  const [calibrationDraft, setCalibrationDraft] = useState<StageCorner[]>([]);
  const [stageCorners, setStageCorners] = useState<StageCorner[]>([]);
  const [formationPlan, setFormationPlan] = useState<FormationSection[] | null>(null);
  // แผนที่เคยบันทึกกับคลิป (ข้อมูลเก่า) ไม่แสดงเป็นค่าเริ่มต้น เริ่มที่ Original เสมอ
  const [showFormationPlan, setShowFormationPlan] = useState(false);
  const studioPickerRef = useRef<HTMLDialogElement>(null);
  const [choosingProjectStart, setChoosingProjectStart] = useState(false);
  const projectChoicesId = useId();
  const projectChoicesRef = useRef<HTMLDivElement>(null);
  const projectChoicesTrigger = useRef<HTMLButtonElement>(null);
  const [formationEdit, setFormationEdit] = useState<FormationEdit | null>(null);
  const formationUndoGroup = useRef(0);
  const [formationSaveError, setFormationSaveError] = useState(false);
  const draggingCornerRef = useRef<number | null>(null);


  useEffect(() => {
    onEndedRef.current = onEnded;
    onErrorRef.current = onError;
    loopOneRef.current = loopOne;
    focusEndRef.current = onFocusRangeEnd;
    hlRef.current = highlights;
    activeHlRef.current = activeHl;
    loopHlRef.current = loopHl;
  }, [onEnded, onError, loopOne, highlights, activeHl, loopHl, focusRange, onFocusRangeEnd]);

  // เปลี่ยนคลิป: ล้างท่อนที่เลือกไว้
  useEffect(() => {
    setActiveHl(null);
    setHighlightDraft(null);
    activeHlRef.current = null;
    loopHlRef.current = false;
    setLoopHl(false);
    highlightDragRef.current = null;
    highlightRangeRef.current = null;
    setHighlightRangePreview(null);
  }, [videoId]);

  useEffect(() => {
    if (activeHl === null && highlights.length > 0) setActiveHl(0);
    else if (activeHl !== null && activeHl >= highlights.length) setActiveHl(highlights.length ? highlights.length - 1 : null);
  }, [activeHl, highlights]);

  useEffect(() => {
    seekDragging.current = false;
    pendingVideoSeek.current = null;
    const saved = readSavedFormations(videoId);
    const corners = readStageCalibration(videoId);
    setFormationTimeline(saved ?? []);
    setFormationStatus(saved?.length ? "ready" : "off");
    setFormationStage(null);
    setFormationError(null);
    setCalibrationArmed(false);
    setCalibrationDraft([]);
    setStageCorners(corners ?? []);
    setFormationPlan(readAnalysisPlan(videoId));
    setShowFormationPlan(false);
    setFormationProjectId("");
    studioPickerRef.current?.close();
    projectChoicesRef.current?.hidePopover();
    setFormationEdit(null);
    setFormationSaveError(false);
    formationAbortRef.current?.abort();
    formationAbortRef.current = null;
  }, [videoId]);

  useEffect(() => {
    function onAnalysisSynced(event: Event) {
      const ids = (event as CustomEvent<string[]>).detail;
      if (!ids.includes(videoId) || formationAbortRef.current) return;
      const saved = readSavedFormations(videoId);
      setFormationTimeline(saved ?? []);
      setFormationStatus(saved?.length ? "ready" : "off");
      setFormationPlan(readAnalysisPlan(videoId));
      if (!calibrationArmed) setStageCorners(readStageCalibration(videoId) ?? []);
    }
    window.addEventListener("muverse:analysis-synced", onAnalysisSynced);
    return () => window.removeEventListener("muverse:analysis-synced", onAnalysisSynced);
  }, [videoId, calibrationArmed]);

  useEffect(() => {
    if (preferredProjectId !== undefined) setFormationProjectId(preferredProjectId);
  }, [videoId, preferredProjectId]);

  const selectedFormationProject = formationProjects.find((project) => project.id === formationProjectId);
  const savedFormationPlan = selectedFormationProject?.plan ?? (showFormationPlan ? formationPlan : null);
  const hasFormation = Boolean(formationTimeline.length || savedFormationPlan?.length);
  const analyzingFormation = formationStatus === "loading" || formationStatus === "running";
  const formationProgressStep = formationStage === "downloading" ? tr("Preparing the video…", "กำลังเตรียมวิดีโอ…")
    : formationStage === "extracting-frames" ? tr("Selecting sample frames…", "กำลังเลือกเฟรมตัวอย่าง…")
    : formationStage === "projecting-floor" ? tr("Mapping dancer positions…", "กำลังแปลงตำแหน่งนักเต้นลงบนแผนผัง…")
    : formationStage === "preparing-model" ? tr("Preparing the analyzer (first time only)…", "กำลังเตรียมตัววิเคราะห์ (ครั้งแรกเท่านั้น)…")
    : formationStage === "building-formations" ? tr("Following each dancer and finding formations…", "กำลังติดตามนักเต้นแต่ละคนและหาฟอร์เมชัน…")
    : tr("Detecting dancer positions…", "กำลังตรวจจับตำแหน่งนักเต้น…");
  const formationProgress = analysisInto
    ? `${tr(`Analyzing into “${analysisInto}”`, `กำลังวิเคราะห์ลงโปรเจกต์ “${analysisInto}”`)} · ${formationProgressStep}`
    : formationProgressStep;
  const visiblePlan = formationEdit?.sections ?? savedFormationPlan;
  const plannedSection = formationEdit
    ? formationEdit.sections.find((section) => section.id === formationEdit.sectionId)
    : visiblePlan ? sectionAt(visiblePlan, time) : undefined;
  const analysisIndex = formationTimeline.findLastIndex((item) => item.time <= time);
  const previewPoints = visiblePlan ? plannedSection?.points : formationTimeline[analysisIndex]?.points;
  const formationPoints = previewPoints ?? [];
  const selectedDancer = formationEdit?.pointIndex != null ? formationPoints[formationEdit.pointIndex] : undefined;

  function nextProjectName() {
    const base = videoTitle?.trim() || tr("Untitled project", "โปรเจกต์ไม่มีชื่อ");
    const names = new Set(formationProjects.map((project) => project.name));
    let name = base;
    for (let suffix = 2; names.has(name); suffix++) name = `${base} (${suffix})`;
    return name;
  }

  function editSectionAt(sections: FormationSection[]) {
    return sectionAt(sections, time) ?? sections.find((item) => item.start >= time) ?? sections.at(-1);
  }

  // Original (and an older plan saved with the clip) is read-only: editing it starts a new project copy.
  function beginFormationEdit() {
    const clipPlan = !selectedFormationProject && savedFormationPlan ? fitFormationPlanToVideo(savedFormationPlan, duration) : null;
    const copySections = clipPlan ?? (formationTimeline.length ? seedFormationPlan(formationTimeline, duration, tr("Formation", "ฟอร์เมชัน")) : null);
    const sections = selectedFormationProject?.plan ?? copySections;
    const section = sections && editSectionAt(sections);
    if (!sections || !section) return;
    playerRef.current?.pauseVideo();
    if (sectionAt(sections, time)?.id !== section.id) seekFormation(section.start);
    projectChoicesRef.current?.hidePopover();
    setFormationSaveError(false);
    setFormationEdit({
      sections, sectionId: section.id, pointIndex: null, past: [],
      projectId: selectedFormationProject?.id,
      newName: nextProjectName(),
      copySections,
      copySource: clipPlan ? "clip" : "original",
    });
  }

  /** Choose which project to edit. Locked once there are unsaved changes, so edits never move between projects. */
  function switchFormationEditTarget(value: string) {
    setFormationEdit((edit) => {
      if (!edit || edit.past.length) return edit;
      const project = formationProjects.find((item) => item.id === value);
      const sections = project ? project.plan : edit.copySections;
      const section = sections && editSectionAt(sections);
      if (!sections || !section) return edit;
      return { ...edit, sections, sectionId: section.id, pointIndex: null, projectId: project?.id };
    });
  }

  function choosePracticeFormation(projectId: string) {
    setFormationProjectId(projectId);
    setShowFormationPlan(true);
    projectChoicesRef.current?.hidePopover();
    projectChoicesTrigger.current?.focus();
  }

  function seekFormation(target: number) {
    playerRef.current?.pauseVideo();
    commitSeek(target);
  }

  function moveFormationPoint(index: number, x: number, y: number, group?: number) {
    setFormationEdit((edit) => {
      if (!edit) return edit;
      const activePoint = edit.sections.find((section) => section.id === edit.sectionId)?.points[index];
      const nextX = Math.max(0, Math.min(1, x));
      const nextY = Math.max(0, Math.min(1, y));
      if (!activePoint || (activePoint.x === nextX && activePoint.y === nextY)) return edit;
      const sections = edit.sections.map((section) => section.id === edit.sectionId ? {
        ...section, points: section.points.map((point, i) => i === index
          ? { ...point, x: nextX, y: nextY } : point),
      } : section);
      return recordFormationEdit({ ...edit, pointIndex: index }, sections, group);
    });
  }

  function nameFormationDancer(name: string) {
    const group = formationUndoGroup.current;
    setFormationEdit((edit) => {
      if (!edit || edit.pointIndex === null) return edit;
      const section = edit.sections.find((item) => item.id === edit.sectionId);
      const dancer = section?.points[edit.pointIndex];
      if (!section || !dancer || (dancer.name ?? "") === name) return edit;
      const trackId = dancer.track_id;
      const tracked = typeof trackId === "number" && Number.isInteger(trackId) && trackId >= 0;
      const colorMatches = (point: typeof dancer) => point.track_id == null && point.color === dancer.color;
      const useColor = trackId == null && section.points.filter(colorMatches).length === 1;
      const sections = edit.sections.map((item) => {
        const sameColor = useColor && item.points.filter(colorMatches).length === 1;
        return { ...item, points: item.points.map((point, index) => (
          (item.id === edit.sectionId && index === edit.pointIndex) ||
          (tracked && point.track_id === trackId) || (sameColor && colorMatches(point))
        ) ? { ...point, name } : point) };
      });
      return recordFormationEdit(edit, sections, group);
    });
  }

  const undoFormationEdit = useCallback(() => {
    setFormationEdit((edit) => {
      const previous = edit?.past.at(-1);
      if (!edit || !previous) return edit;
      return { ...edit, sections: previous, past: edit.past.slice(0, -1), group: undefined };
    });
  }, []);

  const editingFormation = formationEdit !== null;
  useEffect(() => {
    if (!editingFormation) return;
    function onUndo(event: KeyboardEvent) {
      const undoKey = event.code === "KeyZ" || ["z", "ผ"].includes(event.key.toLowerCase());
      if (event.defaultPrevented || event.isComposing || !(event.ctrlKey || event.metaKey) ||
          event.altKey || event.shiftKey || !undoKey) return;
      if (isTextEntry(event.target) && !(event.target instanceof HTMLElement &&
          event.target.hasAttribute("data-formation-dancer-name"))) return;
      event.preventDefault();
      undoFormationEdit();
    }
    window.addEventListener("keydown", onUndo);
    return () => window.removeEventListener("keydown", onUndo);
  }, [editingFormation, undoFormationEdit]);

  function saveFormationEdit() {
    if (!formationEdit) return;
    const plan = formationEdit.sections.map((section) => ({
      ...section, points: section.points.map((point) => ({ ...point, name: point.name?.trim() || undefined })),
    }));
    try {
      if (!onSaveFormationProject) throw new Error("Project storage unavailable");
      const name = formationEdit.projectId ? undefined : formationEdit.newName.trim() || nextProjectName();
      const id = onSaveFormationProject({ plan, time, volume, duration, projectId: formationEdit.projectId, name });
      setFormationProjectId(id);
      setShowFormationPlan(true);
      setFormationEdit(null);
      setFormationSaveError(false);
    } catch {
      setFormationSaveError(true);
    }
  }

  /** บันทึกไฮไลต์ลงที่ที่ผู้ใช้เลือก: โปรเจกต์ที่มีอยู่, สำเนาใหม่จาก Original หรือ Original (admin) */
  function saveHighlightTarget(segments: AutoSegment[], target: HighlightTarget) {
    if (target.kind === "original") {
      if (!onHighlightsChange) throw new Error("Only admins can edit the Original highlights");
      onHighlightsChange(segments);
      return;
    }
    if (!onSaveFormationProject) throw new Error("Project storage unavailable");
    const project = target.kind === "project" ? formationProjects.find((item) => item.id === target.id) : undefined;
    if (target.kind === "project" && !project) throw new Error("Project was deleted");
    // สำเนาใหม่ = Original ทั้งฟอร์เมชันและไฮไลต์ แล้วใส่ไฮไลต์ที่แก้
    const plan = project?.plan ?? (formationTimeline.length ? seedFormationPlan(formationTimeline, duration, tr("Formation", "ฟอร์เมชัน")) : []);
    const id = onSaveFormationProject({ plan, time, volume, duration, projectId: project?.id,
      name: target.kind === "new" ? target.name.trim() || nextProjectName() : undefined, highlights: segments });
    setFormationProjectId(id);
  }

  const showFlash = useCallback((text: string, pos: FlashState["pos"]) => {
    setFlash({ text, pos });
    window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setFlash(null), 600);
  }, []);

  // ใส่ค่าเสียงปัจจุบันให้ตัวเล่น (เรียกซ้ำได้ ไม่มีผลเสีย)
  const applyVolume = useCallback(() => {
    const p = playerRef.current;
    if (!p) return;
    const v = volumeRef.current;
    p.setVolume(v);
    if (v === 0) p.mute();
    else p.unMute();
  }, []);

  // ปิดซับไตเติลของ YouTube (ซับอัตโนมัติ/ซับตามการตั้งค่าบัญชี) ซึ่ง cc_load_policy อย่างเดียวกันไม่ได้เสมอไป
  const hideCaptions = useCallback(() => {
    const p = playerRef.current;
    if (!p) return;
    try {
      p.unloadModule("captions");
      p.unloadModule("cc");
    } catch {
      /* บางสถานะของตัวเล่นยังไม่รองรับ ลองใหม่ตอนเริ่มเล่น */
    }
  }, []);

  const applyRate = useCallback(() => {
    playerRef.current?.setPlaybackRate(rateRef.current);
  }, []);

  // อ่านค่าเสียงที่เคยตั้งไว้ (จำข้ามคลิปและข้ามการรีเฟรชหน้า)
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(VOLUME_KEY);
      if (saved !== null && Number.isFinite(Number(saved))) {
        const v = clampVolume(Number(saved));
        volumeRef.current = v;
        setVolume(v);
        applyVolume();
      }
      const savedRate = Number(window.localStorage.getItem(RATE_KEY));
      if (RATES.includes(savedRate)) {
        rateRef.current = savedRate;
        setRate(savedRate);
      }
    } catch {
      /* localStorage ใช้ไม่ได้ (เช่น โหมดส่วนตัว) ก็ใช้ค่าในหน่วยความจำต่อไป */
    }
  }, [applyVolume]);

  const changeVolume = useCallback(
    (next: number) => {
      const v = clampVolume(next);
      volumeRef.current = v;
      if (v > 0) previousVolumeRef.current = v;
      setVolume(v);
      try {
        window.localStorage.setItem(VOLUME_KEY, String(v));
      } catch {
        /* ignore */
      }
      applyVolume();
    },
    [applyVolume],
  );

  const changeRate = useCallback(
    (next: number) => {
      rateRef.current = next;
      setRate(next);
      try {
        window.localStorage.setItem(RATE_KEY, String(next));
      } catch {
        /* ignore */
      }
      applyRate();
    },
    [applyRate],
  );

  // สร้างเครื่องเล่นครั้งเดียว
  useEffect(() => {
    let cancelled = false;
    loadYouTubeApi()
      .then(() => {
        if (cancelled || !hostRef.current || !window.YT) return;
        loadedIdRef.current = videoIdRef.current;
        const mount = document.createElement("div");
        hostRef.current.appendChild(mount);
        playerRef.current = new window.YT.Player(mount, {
          width: "100%",
          height: "100%",
          videoId: videoIdRef.current,
          playerVars: {
            autoplay: 0,
            controls: 0, // ซ่อนตัวควบคุมของ YouTube ใช้ของเราแทน
            disablekb: 1,
            fs: 0,
            rel: 0,
            playsinline: 1,
            modestbranding: 1,
            iv_load_policy: 3,
            cc_load_policy: 0, // ไม่เปิดซับไตเติลของ YouTube
            start: Math.floor(focusRangeRef.current?.start ?? 0),
            origin: window.location.origin,
          },
          events: {
            onReady: () => {
              if (cancelled) return;
              setReady(true);
              applyVolume();
              applyRate();
              hideCaptions();
              setDuration(safe(playerRef.current?.getDuration()));
              if (autoPlay && loadedIdRef.current === videoIdRef.current && !focusRangeRef.current) {
                playerRef.current?.loadVideoById({ videoId: videoIdRef.current, startSeconds: 0 });
              }
            },
            onStateChange: (e: YTEvent) => {
              if (cancelled) return;
              playingRef.current = e.data === YT_STATE.PLAYING;
              setPlaying(e.data === YT_STATE.PLAYING);
              if (e.data !== YT_STATE.PLAYING) setFocusCountdown(null);
              if (e.data === YT_STATE.PLAYING) {
                setDuration(safe(playerRef.current?.getDuration()));
                // YouTube บางครั้งรีเซ็ตเสียงตอนเริ่มคลิปใหม่ จึงใส่ค่าที่ผู้ใช้ตั้งไว้ซ้ำทุกครั้งที่เริ่มเล่น
                applyVolume();
                applyRate();
                hideCaptions();
              }
              if (e.data === YT_STATE.ENDED) {
                if (loopOneRef.current) {
                  // วนซ้ำคลิปเดียว: กลับไปต้นคลิปแล้วเล่นต่อ
                  playerRef.current?.seekTo(0, true);
                  playerRef.current?.playVideo();
                } else {
                  onEndedRef.current?.();
                }
              }
            },
            onError: (e: YTEvent) => {
              onErrorRef.current?.(e.data);
              if (e.data === 101 || e.data === 150) {
                setError(languageRef.current === "ไทย" ? "เจ้าของคลิปไม่อนุญาตให้เล่นนอก YouTube ลองเลือกคลิปอื่น" : "The video owner does not allow playback outside YouTube. Try another video.");
              } else if (e.data === 153) {
                setError(languageRef.current === "ไทย" ? "เบราว์เซอร์นี้ไม่ส่งข้อมูลต้นทางให้ YouTube ลองเปิดหน้านี้ใน Chrome หรือ Edge โดยตรง" : "This browser did not provide origin information to YouTube. Try opening this page directly in Chrome or Edge.");
              } else {
                setError(languageRef.current === "ไทย" ? `เล่นคลิปนี้ไม่ได้ (รหัส ${e.data}) ลองเลือกคลิปอื่น` : `This video cannot be played (error ${e.data}). Try another video.`);
              }
            },
          },
        });
      })
      .catch((err: Error) => setError(err.message));

    return () => {
      cancelled = true;
      playerRef.current?.destroy();
      playerRef.current = null;
      setReady(false);
      if (hostRef.current) hostRef.current.innerHTML = "";
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // เปลี่ยนคลิปเมื่อ videoId เปลี่ยน
  useEffect(() => {
    videoIdRef.current = videoId;
    if (!ready || !playerRef.current || loadedIdRef.current === videoId) return;
    loadedIdRef.current = videoId;
    setError(null);
    const startSeconds = focusRangeRef.current?.start ?? 0;
    focusEndHandledRef.current = false;
    setTime(startSeconds);
    setDuration(0);
    playerRef.current.loadVideoById({
      videoId,
      startSeconds,
    });
    applyVolume();
    applyRate();
    hideCaptions();
  }, [videoId, ready, applyVolume, applyRate, hideCaptions]);

  const focusRangeKey = enableFocusRange && focusRange ? `${focusRange.key}:${focusRange.start}:${focusRange.end}` : "";
  useEffect(() => {
    if (focusRangeKey) return;
    focusEndHandledRef.current = false;
    setFocusCountdown(null);
  }, [focusRangeKey]);

  useEffect(() => {
    const range = focusRangeRef.current;
    if (!ready || !enableFocusRange || !range || loadedFocusKeyRef.current === focusRangeKey) return;
    loadedFocusKeyRef.current = focusRangeKey;
    focusEndHandledRef.current = false;
    setTime(range.start);
    const player = playerRef.current;
    const currentTime = safe(player?.getCurrentTime());
    if (Math.abs(currentTime - range.start) > 1.5) {
      player?.loadVideoById({
        videoId: videoIdRef.current,
        startSeconds: range.start,
        });
    } else {
      player?.seekTo(range.start, true);
    }
    player?.playVideo();
  }, [focusRangeKey, ready, enableFocusRange]);

  // อัปเดตเวลาของ Seekbar ทุก 250ms
  useEffect(() => {
    if (!ready) return;
    const id = window.setInterval(() => {
      const p = playerRef.current;
      if (!p || seekDragging.current) return;
      const t = safe(p.getCurrentTime());
      setDuration(safe(p.getDuration()));
      const pending = pendingVideoSeek.current;
      if (pending && Math.abs(t - pending.time) > .35 && performance.now() < pending.until) return;
      pendingVideoSeek.current = null;
      setTime(t);

      const range = focusRangeRef.current;
      if (range && playingRef.current && !focusEndHandledRef.current && t >= range.end) {
        focusEndHandledRef.current = true;
        setFocusCountdown(null);
        p.pauseVideo();
        focusEndRef.current?.();
        return;
      }

      // แสดง 3–2–1 ในช่วงท้าย 3 วินาทีก่อนจบช่วง Random Dance
      const nextCountdown = range && playingRef.current && !focusEndHandledRef.current
        ? Math.ceil(range.end - t)
        : null;
      const visibleCountdown = nextCountdown !== null && nextCountdown >= 1 && nextCountdown <= 3
        ? nextCountdown
        : null;
      setFocusCountdown((current) => current === visibleCountdown ? current : visibleCountdown);

      // วนซ้ำเฉพาะท่อนที่เลือก: เล่นถึงท้ายท่อนแล้วกลับไปต้นท่อน (ถ้าผู้ใช้กรอข้ามไปไกลกว่านั้นเองจะไม่ดึงกลับ)
      const seg = activeHlRef.current !== null ? hlRef.current[activeHlRef.current] : undefined;
      if (loopHlRef.current && seg && playingRef.current && t >= seg.end - 0.1 && t < seg.end + 3) {
        p.seekTo(seg.start, true);
      }
    }, 250);
    return () => window.clearInterval(id);
  }, [ready]);

  // เลือกท่อน: กระโดดไปต้นท่อนแล้วเล่นเลย (กดซ้ำ = เริ่มท่อนใหม่ตั้งแต่ต้น)
  const selectHighlight = (i: number) => {
    const seg = highlights[i];
    const p = playerRef.current;
    if (!seg || !ready || typeof p?.seekTo !== "function" || typeof p.playVideo !== "function") return;
    setActiveHl(i);
    p.seekTo(seg.start, true);
    setTime(seg.start);
    p.playVideo();
  };

  const beginHighlightDrag = (event: ReactPointerEvent<HTMLElement>, index: number, edge: HighlightDrag["edge"]) => {
    if (event.button !== 0 || !duration || !highlightDraft) return;
    const segment = waveformHighlights[index];
    if (!segment) return;
    event.preventDefault();
    event.stopPropagation();
    setActiveHl(index);
    const range = highlightRangePreview?.index === index ? highlightRangePreview : { index, start: segment.start, end: segment.end };
    highlightDragRef.current = { index, pointerId: event.pointerId, edge, originX: event.clientX, start: range.start, end: range.end };
    highlightRangeRef.current = range;
    setHighlightRangePreview(range);
    try { waveformTrackRef.current?.setPointerCapture(event.pointerId); } catch { /* pointer capture may be unavailable in embedded browsers */ }
  };

  const moveHighlightDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = highlightDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId || !duration) return;
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    const innerWidth = Math.max(1, rect.width - 28);
    const delta = ((event.clientX - drag.originX) / innerWidth) * duration;
    const minGap = Math.min(0.5, duration);
    let start = drag.start;
    let end = drag.end;
    if (drag.edge === "move") {
      const length = end - start;
      start = Math.min(Math.max(0, drag.start + delta), Math.max(0, duration - length));
      end = start + length;
    } else if (drag.edge === "start") {
      start = Math.min(Math.max(0, drag.start + delta), Math.max(0, drag.end - minGap));
    } else {
      end = Math.max(Math.min(duration, drag.end + delta), Math.min(duration, drag.start + minGap));
    }
    const range = { index: drag.index, start, end };
    highlightRangeRef.current = range;
    setHighlightRangePreview(range);
  };

  const finishHighlightDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = highlightDragRef.current;
    const range = highlightRangeRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    highlightDragRef.current = null;
    highlightRangeRef.current = null;
    setHighlightRangePreview(null);
    if (!range || (Math.abs(range.start - drag.start) < 0.05 && Math.abs(range.end - drag.end) < 0.05)) return;
    setHighlightDraft((draft) => draft?.map((segment, index) => index === drag.index
      ? { ...segment, start: highlightSeconds(range.start), end: highlightSeconds(range.end) } : segment) ?? null);
    setActiveHl(drag.index);
  };

  const cancelHighlightDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (highlightDragRef.current?.pointerId !== event.pointerId) return;
    highlightDragRef.current = null;
    highlightRangeRef.current = null;
    setHighlightRangePreview(null);
  };

  const togglePlay = useCallback((showFeedback = true) => {
    const p = playerRef.current;
    if (!ready || !p) return;
    const state = p.getPlayerState();
    const isPlaying = state === YT_STATE.PLAYING;
    if (isPlaying) {
      p.pauseVideo();
    } else {
      const rangeStart = focusRangeRef.current?.start ?? 0;
      const currentTime = safe(p.getCurrentTime());
      const start = state === YT_STATE.ENDED ? rangeStart : youtubePlaybackStart(currentTime, p.getDuration(), rangeStart);
      if (state === YT_STATE.ENDED || state === YT_STATE.UNSTARTED || state === YT_STATE.CUED || currentTime <= .05 || start !== currentTime) {
        p.seekTo(Math.max(start, rangeStart), true);
      }
      p.playVideo();
    }
    if (showFeedback) showFlash(isPlaying ? tr("⏸ Pause", "⏸ หยุด") : tr("▶ Play", "▶ เล่น"), "center");
  }, [ready, showFlash, language]);

  const skip = useCallback(
    (delta: number) => {
      const p = playerRef.current;
      if (!p) return;
      const max = safe(p.getDuration()) || Infinity;
      const next = Math.min(Math.max(safe(p.getCurrentTime()) + delta, 0), max);
      p.seekTo(next, true);
      setTime(next);
      showFlash(`${delta < 0 ? "−" : "+"}${Math.abs(delta)} ${tr("sec", "วิ")}`, delta < 0 ? "left" : "right");
    },
    [showFlash, language],
  );

  // ---- เต็มจอ ----
  const toggleFullscreen = useCallback(() => {
    const el = rootRef.current as
      | (HTMLDivElement & { webkitRequestFullscreen?: () => void })
      | null;
    const doc = document as Document & {
      webkitFullscreenElement?: Element | null;
      webkitExitFullscreen?: () => void;
    };
    if (!el) return;
    const active = document.fullscreenElement ?? doc.webkitFullscreenElement;
    if (active) {
      (document.exitFullscreen ?? doc.webkitExitFullscreen)?.call(document);
    } else {
      (el.requestFullscreen ?? el.webkitRequestFullscreen)?.call(el);
    }
  }, []);

  useEffect(() => {
    const sync = () => {
      const doc = document as Document & { webkitFullscreenElement?: Element | null };
      setIsFullscreen((document.fullscreenElement ?? doc.webkitFullscreenElement) === rootRef.current);
    };
    document.addEventListener("fullscreenchange", sync);
    document.addEventListener("webkitfullscreenchange", sync);
    return () => {
      document.removeEventListener("fullscreenchange", sync);
      document.removeEventListener("webkitfullscreenchange", sync);
    };
  }, []);

  // ---- เต็มจอ: ไม่ขยับเมาส์สักพัก → ซ่อนปุ่ม/แถบควบคุมทั้งหมด ขยับแล้วกลับมา ----
  useEffect(() => {
    if (!isFullscreen) {
      setIdle(false);
      setMenuOpen(false);
      return;
    }
    const wake = () => {
      setIdle(false);
      window.clearTimeout(idleTimer.current);
      if (!menuOpen) idleTimer.current = window.setTimeout(() => setIdle(true), IDLE_MS); // เมนูเปิดอยู่ไม่ซ่อน
    };
    wake();
    const el = rootRef.current;
    el?.addEventListener("mousemove", wake);
    el?.addEventListener("pointerdown", wake);
    el?.addEventListener("touchstart", wake, { passive: true });
    window.addEventListener("keydown", wake);
    return () => {
      window.clearTimeout(idleTimer.current);
      el?.removeEventListener("mousemove", wake);
      el?.removeEventListener("pointerdown", wake);
      el?.removeEventListener("touchstart", wake);
      window.removeEventListener("keydown", wake);
    };
  }, [isFullscreen, menuOpen]);

  // ---- คีย์ลัด ----
  useEffect(() => {
    if (!ready) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (studioPickerRef.current?.open || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return; // ไม่ชนกับคีย์ลัดของเบราว์เซอร์
      if (isTextEntry(e.target)) return;
      if (e.target instanceof HTMLInputElement && e.target.type === "range" && e.key.startsWith("Arrow")) return;

      switch (e.key) {
        case " ":
          e.preventDefault();
          if (!e.repeat) togglePlay();
          break;
        case "ArrowLeft":
          e.preventDefault();
          skip(-KEY_SKIP_SECONDS);
          break;
        case "ArrowRight":
          e.preventDefault();
          skip(KEY_SKIP_SECONDS);
          break;
        case "ArrowUp":
          e.preventDefault();
          changeVolume(volumeRef.current + VOLUME_STEP);
          showFlash(`${tr("Volume", "เสียง")} ${volumeRef.current}%`, "center");
          break;
        case "ArrowDown":
          e.preventDefault();
          changeVolume(volumeRef.current - VOLUME_STEP);
          showFlash(`${tr("Volume", "เสียง")} ${volumeRef.current}%`, "center");
          break;
      }
    };

    // กันปุ่มที่โฟกัสอยู่ (เช่น ปุ่มผลลัพธ์ที่เพิ่งคลิก) ถูก "กด" ซ้ำตอนปล่อยปุ่มเว้นวรรค
    const onKeyUp = (e: KeyboardEvent) => {
      if (!studioPickerRef.current?.open && e.key === " " && !isTextEntry(e.target)) e.preventDefault();
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [ready, togglePlay, skip, changeVolume, showFlash, language]);

  // แตะครั้งเดียว = เล่น/หยุด, แตะสองครั้ง = ข้าม/ย้อน 10 วิ (ขวา = ข้าม, ซ้าย = ย้อน)
  const handleTap = (e: React.PointerEvent<HTMLDivElement>) => {
    if (menuOpen) {
      setMenuOpen(false); // แตะที่จอตอนเมนูเปิด = ปิดเมนูอย่างเดียว ไม่สลับเล่น/หยุด
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const side = e.clientX - rect.left < rect.width / 2 ? "left" : "right";
    const now = Date.now();
    const prev = lastTap.current;

    if (prev && prev.side === side && now - prev.at < DOUBLE_TAP_MS) {
      window.clearTimeout(prev.timer);
      lastTap.current = null;
      skip(side === "left" ? -SKIP_SECONDS : SKIP_SECONDS);
      return;
    }
    window.clearTimeout(prev?.timer);
    const timer = window.setTimeout(() => {
      lastTap.current = null;
      togglePlay();
    }, DOUBLE_TAP_MS);
    lastTap.current = { side, at: now, timer };
  };

  function commitSeek(target: number) {
    seekDragging.current = false;
    const player = playerRef.current;
    if (!player || !Number.isFinite(target)) return;
    pendingVideoSeek.current = { time: target, until: performance.now() + 1250 };
    player.seekTo(target, true);
    setTime(target);
    setSeekVersion((v) => v + 1);
  }

  const seekBarHandlers = {
    onPointerDown: () => { seekDragging.current = true; },
    onPointerUp: (event: ReactPointerEvent<HTMLInputElement>) => commitSeek(event.currentTarget.valueAsNumber),
    onPointerCancel: () => { seekDragging.current = false; },
    onBlur: () => { seekDragging.current = false; },
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
      const target = event.currentTarget.valueAsNumber;
      if (seekDragging.current) setTime(target);
      else commitSeek(target);
    },
  };

  const getLiveVideoTime = useCallback(() => safe(playerRef.current?.getCurrentTime()), []);
  /** วินาทีของคลิปตอนที่มาร์กมุมเวที (ใช้ชดเชยกล้องซูม/แพน) */
  const cornersTimeRef = useRef(0);

  function openStudioPicker() {
    if (loginRequired) { onRequireLogin?.(); return; }
    playerRef.current?.pauseVideo();
    setChoosingProjectStart(formationProjects.length === 0);
    studioPickerRef.current?.showModal();
  }

  function chooseStudioProject(projectId?: string | null, copyFromCurrent = false) {
    studioPickerRef.current?.close();
    onOpenFormationStudio?.(getLiveVideoTime(), volume, duration, projectId, copyFromCurrent);
  }

  const stopFormationAnalysis = useCallback(() => {
    formationAbortRef.current?.abort();
    formationAbortRef.current = null;
    setFormationStatus("off");
  }, []);

  const toVisibleCorners = useCallback((corners: StageCorner[]) => corners.length === 4
    ? (mirrored
      ? [corners[1], corners[0], corners[3], corners[2]].map((point) => ({ x: 1 - point.x, y: point.y }))
      : corners.map((point) => ({ ...point })))
    : DEFAULT_CALIBRATION.map((point) => ({ ...point })), [mirrored]);

  const beginStageCalibration = useCallback(() => {
    if (loginRequired) { onRequireLogin?.(); return; }
    // Calibration coordinates are measured against the video frame. Leave the
    // viewport-filling player first so letterboxing cannot shift the corners.
    if (document.fullscreenElement) void document.exitFullscreen();
    playerRef.current?.pauseVideo();
    setFormationError(null);
    setAnalysisTarget(NEW_PROJECT);
    setAnalysisName(nextProjectName());
    // Edit a draft only. Existing calibration and analyzed formations remain
    // active until the user explicitly saves a replacement.
    setCalibrationDraft(toVisibleCorners(stageCorners));
    setCalibrationArmed(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toVisibleCorners, stageCorners, loginRequired, onRequireLogin]);

  const reanalyzing = formationTimeline.length > 0;
  function chooseAnalysisTarget(value: string) {
    setAnalysisTarget(value);
    const corners = (formationProjects.find((project) => project.id === value) as { stageCorners?: StageCorner[] } | undefined)?.stageCorners;
    if (corners?.length === 4) setCalibrationDraft(toVisibleCorners(corners));
  }

  const moveCalibrationCorner = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!calibrationArmed || draggingCornerRef.current === null) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const point = {
      x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)),
    };
    setCalibrationDraft((draft) => draft.map((corner, index) => index === draggingCornerRef.current ? point : corner));
  };

  const cancelStageCalibration = () => {
    draggingCornerRef.current = null;
    setCalibrationArmed(false);
    setCalibrationDraft([]);
  };

  const saveStageCalibrationDraft = () => {
    if (calibrationDraft.length !== 4) return;
    const ordered = mirrored
      ? [calibrationDraft[1], calibrationDraft[0], calibrationDraft[3], calibrationDraft[2]]
      : calibrationDraft;
    const corners = ordered.map((point) => ({ x: mirrored ? 1 - point.x : point.x, y: point.y }));
    // The worker measures camera zoom/pan relative to the frame the corners were marked on.
    cornersTimeRef.current = getLiveVideoTime();
    const changed = stageCorners.length !== 4 || corners.some((corner, index) =>
      Math.abs(corner.x - stageCorners[index].x) > 0.001 || Math.abs(corner.y - stageCorners[index].y) > 0.001);
    if (changed) {
      formationAbortRef.current?.abort();
      formationAbortRef.current = null;
      setFormationStatus("off");
    }
    if (reanalyzing) {
      const project = formationProjects.find((item) => item.id === analysisTarget);
      cancelStageCalibration();
      void startFormationAnalysis(corners, { projectId: project?.id, name: project?.name ?? (analysisName.trim() || nextProjectName()) });
      return;
    }
    setStageCorners(corners);
    saveStageCalibration(videoId, corners);
    cancelStageCalibration();
    void startFormationAnalysis(corners);
  };

  const startFormationAnalysis = useCallback(async (analysisCorners = stageCorners, into?: { projectId?: string; name: string }) => {
    if (analysisCorners.length !== 4) {
      setFormationError(tr("Set all 4 floor corners first.", "ตั้งค่ามุมพื้นเวทีให้ครบ 4 จุดก่อน"));
      return;
    }
    formationAbortRef.current?.abort();
    const controller = new AbortController();
    formationAbortRef.current = controller;
    setFormationError(null);
    setFormationStage("downloading");
    setFormationStatus("loading");
    setAnalysisInto(into?.name ?? null);
    try {
      let result: { status: string; stage?: string; reason?: string; saved?: boolean; formations?: FormationSnapshot[] };
      do {
        const response = await fetch(`/api/youtube/formations?v=${encodeURIComponent(videoId)}${into ? "&into=project" : ""}`, {
          method: "POST", cache: "no-store", signal: controller.signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ stageCorners: analysisCorners, cornersTime: cornersTimeRef.current }),
        });
        result = await response.json();
        if (controller.signal.aborted) return;
        if (response.status === 401) throw new Error(tr("Log in to analyze formations.", "เข้าสู่ระบบเพื่อวิเคราะห์ฟอร์เมชัน"));
        if (!response.ok && response.status !== 429) throw new Error(tr("Could not reach the video analysis service.", "ติดต่อระบบวิเคราะห์คลิปไม่ได้"));
        setFormationStage(result.stage ?? null);
        if (result.status === "processing" || result.status === "queued") setFormationStatus("running");
        if (result.status === "busy") throw new Error(tr("Another video is being analyzed. Try again later.", "มีคลิปอื่นกำลังวิเคราะห์อยู่ ลองอีกครั้งภายหลัง"));
        if (["processing", "queued"].includes(result.status)) {
          await new Promise<void>((resolve, reject) => {
            const onAbort = () => {
              window.clearTimeout(timer);
              reject(new DOMException("Cancelled", "AbortError"));
            };
            const timer = window.setTimeout(() => {
              controller.signal.removeEventListener("abort", onAbort);
              resolve();
            }, 2000);
            controller.signal.addEventListener("abort", onAbort, { once: true });
          });
        }
      } while (["processing", "queued"].includes(result.status) && !controller.signal.aborted);
      if (controller.signal.aborted) return;
      if (result.status !== "ready") {
        const messages: Record<string, [string, string]> = {
          "worker-unavailable": ["Could not reach the Ubuntu analysis service.", "ติดต่อบริการวิเคราะห์ใน Ubuntu ไม่ได้"],
          "download-timeout": ["The video download timed out. Try again.", "รับวิดีโอไม่ทันเวลาที่กำหนด ลองใหม่อีกครั้ง"],
          "download-failed": ["Could not download the video for analysis.", "ดาวน์โหลดวิดีโอเพื่อวิเคราะห์ไม่สำเร็จ"],
          "download-rejected": ["This video is live, longer than 15 minutes, or unavailable for download from YouTube.", "คลิปนี้เป็นไลฟ์ คลิปยาวเกิน 15 นาที หรือ YouTube ไม่อนุญาตให้ดึงวิดีโอ"],
          "decode-failed": ["Could not read video frames. Check that FFmpeg is installed.", "อ่านเฟรมวิดีโอไม่สำเร็จ ตรวจว่าติดตั้ง FFmpeg แล้ว"],
          "dependency-missing": ["MediaPipe is not installed for formation analysis.", "ยังไม่ได้ติดตั้ง MediaPipe สำหรับวิเคราะห์แถว"],
          "tool-missing": ["FFmpeg was not found in Ubuntu.", "ไม่พบ FFmpeg ใน Ubuntu"],
          "invalid-stage-corners": ["The floor corners overlap or are out of order. Set all four again.", "มุมพื้นเวทีซ้อนกันหรือเรียงผิดลำดับ ลองตั้งค่า 4 มุมใหม่"],
        };
        const message = messages[result.reason ?? ""] ?? ["Formation analysis failed.", "วิเคราะห์แถวไม่สำเร็จ"];
        throw new Error(tr(message[0], message[1]));
      }
      const formations = result.formations ?? [];
      if (into) {
        // A re-analysis becomes the target project's formation; the project's own highlights stay.
        if (!formations.length) throw new Error(tr("No formation was detected. Try marking the floor corners again.", "ไม่พบฟอร์เมชัน ลองมาร์กมุมพื้นเวทีอีกครั้ง"));
        if (!onSaveFormationProject) throw new Error(tr("Log in to save projects.", "เข้าสู่ระบบเพื่อบันทึกโปรเจกต์"));
        const id = onSaveFormationProject({ plan: seedFormationPlan(formations, duration, tr("Formation", "ฟอร์เมชัน")),
          projectId: into.projectId, name: into.projectId ? undefined : into.name, stageCorners: analysisCorners,
          time: getLiveVideoTime(), volume, duration });
        setFormationProjectId(id);
        setFormationStatus("ready");
        return;
      }
      if (result.saved && formations.length) cacheOriginalFormations(videoId, formations);
      setFormationTimeline(formations);
      setFormationStatus("ready");
    }
    catch (error) {
      if (controller.signal.aborted) return;
      setFormationError(error instanceof Error ? error.message : tr("Formation analysis failed.", "วิเคราะห์แถวไม่สำเร็จ"));
      setFormationStatus("error");
    } finally {
      if (formationAbortRef.current === controller) formationAbortRef.current = null;
      setAnalysisInto(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stageCorners, videoId, language, onSaveFormationProject, duration, volume]);

  useEffect(() => () => stopFormationAnalysis(), [stopFormationAnalysis]);

  const settings = (
    <>
          <label>
            {tr("Volume", "เสียง")} {" "}
            <input
              type="range"
              min={0}
              max={100}
              value={volume}
              onChange={(e) => changeVolume(Number(e.target.value))}
            />
          </label>

          <label>
            <input type="checkbox" checked={mirrored} onChange={(e) => setMirrored(e.target.checked)} /> {tr("Mirror", "กลับด้านซ้าย-ขว")}
          </label>

          <label>
            {tr("Speed", "ความเร็ว")} {" "}
            <select
              value={rate}
              disabled={!ready}
              onChange={(e) => {
                changeRate(Number(e.target.value));
                e.currentTarget.blur(); // คืนโฟกัสให้คีย์ลัดใช้ต่อได้
              }}
            >
              {RATES.map((r) => (
                <option key={r} value={r}>
                  {r === 1 ? tr("Normal", "ปกติ") : `${r}x`}
                </option>
              ))}
            </select>
          </label>

    </>
  );

  const selectedHighlight = activeHl === null ? undefined : waveformHighlights[activeHl];
  const activeHighlight = selectedHighlight && highlightRangePreview?.index === activeHl
    ? { ...selectedHighlight, start: highlightRangePreview.start, end: highlightRangePreview.end }
    : selectedHighlight;
  const seekPercent = duration > 0 ? Math.min(100, Math.max(0, (time / duration) * 100)) : 0;
  const activeRangeControls = highlightDraft && activeHighlight && Number.isFinite(activeHighlight.start) &&
    Number.isFinite(activeHighlight.end) && activeHighlight.end > activeHighlight.start && (
    <div className="yp-ab-range">
      {!isFullscreen && <small>{tr("EDIT A–B · DRAG THE EDGES", "แก้ไข A–B · ลากขอบเพื่อปรับช่วง")}</small>}
      <div className="yp-ab-values">
        <button type="button" disabled={!ready} aria-label={tr("Go to highlight start", "ไปยังจุดเริ่มของช่วงไฮไลท์")} onClick={() => commitSeek(activeHighlight.start)}>
          {formatTime(activeHighlight.start)}
        </button>
        <button type="button" disabled={!ready} aria-label={tr("Go to highlight end", "ไปยังจุดจบของช่วงไฮไลท์")} onClick={() => commitSeek(activeHighlight.end)}>
          {formatTime(activeHighlight.end)}
        </button>
      </div>
      <div className="yp-ab-labels"><span>{tr("A / START", "A / เริ่ม")}</span><span>{tr("B / END", "B / จบ")}</span></div>
    </div>
  );
  const fullscreenHighlights = showAnalysisTools && (
    <section className="yp-fullscreen-highlights" aria-label={tr("Clip highlights", "ไฮไลท์คลิป")}>
      <div className="yp-highlight-heading">
        <strong>{tr("HIGHLIGHT / A–B", "ไฮไลท์ / A–B")}</strong>
        <small>{highlightSummary}</small>
      </div>
      <div className="yp-fullscreen-waveform" aria-hidden="true">
        {WAVEFORM_BARS.map((height, index) => {
          const at = (index / (WAVEFORM_BARS.length - 1)) * duration;
          const selected = !!activeHighlight && at >= activeHighlight.start && at <= activeHighlight.end;
          const automatic = highlights.some((segment) => at >= segment.start && at <= segment.end);
          return <span key={index} className={selected ? "is-selected" : automatic ? "is-auto" : ""} style={{ height: `${height}%` }} />;
        })}
      </div>
      <div className="yp-waveform-legend" aria-label={tr("Highlight color legend", "คำอธิบายสีไฮไลท์")}>
        <span><i className="is-auto" />{tr("Auto highlight", "ไฮไลท์อัตโนมัติ")}</span>
        <span><i className="is-selected" />{tr("Selected A–B", "ช่วงที่เลือก A–B")}</span>
      </div>
      {highlights.length > 0 && (
        <div className="yp-hls" role="group" aria-label={tr("Popular segments", "ท่อนยอดนิยม")}>
          {highlights.map((segment, index) => (
            <button key={`${segment.start}-${index}`} type="button" className="yp-hl-chip"
              disabled={!ready} aria-pressed={activeHl === index} onClick={() => selectHighlight(index)}>
              ▶ {formatTime(segment.start)}–{formatTime(segment.end)}
            </button>
          ))}
        </div>
      )}
      {activeRangeControls}
      {highlights.length > 0 && (
        <label className="yp-hl-loop">
          <input type="checkbox" checked={loopHl} disabled={activeHl === null} onChange={(event) => setLoopHl(event.target.checked)} />
          {" "}{tr("Loop selected range", "วนซ้ำท่อนที่เลือก")}
        </label>
      )}
      <HighlightEditor key={`fullscreen-highlight-editor-${videoId}`} highlights={highlights} duration={duration}
        currentTime={time} language={language} draft={highlightDraft} setDraft={setHighlightDraft}
        projects={formationProjects} selectedProjectId={selectedFormationProject?.id}
        originalHighlights={originalHighlights} canEditOriginal={Boolean(onHighlightsChange)} canSaveProjects={Boolean(onSaveFormationProject)}
        newProjectName={nextProjectName} onSaveTarget={saveHighlightTarget} onRequireLogin={loginRequired ? onRequireLogin : undefined} />
    </section>
  );

  const controls = (
      <div className="yp-controls">
        {showAnalysisTools && !isFullscreen && <div className="yp-highlight-heading"><strong>{tr("HIGHLIGHT / A–B", "ไฮไลท์ / A–B")}</strong><small>{highlightSummary}</small></div>}

        <div className="yp-seek">
          <span>{formatTime(time)}</span>
          <div ref={waveformTrackRef} onPointerMove={moveHighlightDrag} onPointerUp={finishHighlightDrag} onPointerCancel={cancelHighlightDrag}
            className={`yp-track ${showAnalysisTools && !isFullscreen ? "yp-track--waveform" : ""}`}>
            {showAnalysisTools && !isFullscreen && duration > 0 && (
              <div className="yp-waveform-bars" aria-hidden="true">
                {WAVEFORM_BARS.map((height, index) => {
                  const barTime = (index / (WAVEFORM_BARS.length - 1)) * duration;
                  const selected = !!activeHighlight && barTime >= activeHighlight.start && barTime <= activeHighlight.end;
                  const automatic = waveformHighlights.some((segment) => barTime >= segment.start && barTime <= segment.end);
                  return <span key={index} className={selected ? "is-selected" : automatic ? "is-auto" : ""} style={{ height: `${height}%` }} />;
                })}
              </div>
            )}
            {showAnalysisTools && !isFullscreen && <span className="yp-wave-progress" aria-hidden="true">
              <span style={{ width: `${seekPercent}%` }} />
            </span>}
            {/* แถบสีบอกช่วงท่อนยอดนิยม (ไม่รับเมาส์ ให้คลิกกรอที่แถบกรอได้ตามปกติ) */}
            {showAnalysisTools && !isFullscreen && duration > 0 && waveformHighlights.length > 0 && (
              <div className="yp-hl-lane">
                {waveformHighlights.map((h, i) => {
                  const range = highlightRangePreview?.index === i ? highlightRangePreview : h;
                  return Number.isFinite(range.start) && Number.isFinite(range.end) && range.end > range.start && range.start < duration ? (
                    <span
                      key={highlightDraft?.[i].id ?? `${h.start}-${i}`}
                      className={`yp-hl ${h.confidence === "high" ? "is-high" : ""} ${activeHl === i ? "is-active" : ""} ${highlightDraft && activeHl === i ? "is-editable" : ""}`}
                      style={{
                        left: `${(range.start / duration) * 100}%`,
                        width: `${((Math.min(range.end, duration) - range.start) / duration) * 100}%`,
                      }}
                      title={`${highlightLabel(h.label, language)} (${formatTime(range.start)}–${formatTime(range.end)})`}
                      onPointerDown={highlightDraft && activeHl === i ? (event) => beginHighlightDrag(event, i, "move") : undefined}
                    >
                      {highlightDraft && activeHl === i && <>
                        <button type="button" className="yp-hl-handle yp-hl-handle--start" aria-label={tr("Drag to change highlight start", "ลากเพื่อเปลี่ยนเวลาเริ่มไฮไลท์")}
                          onPointerDown={(event) => beginHighlightDrag(event, i, "start")} />
                        <button type="button" className="yp-hl-handle yp-hl-handle--end" aria-label={tr("Drag to change highlight end", "ลากเพื่อเปลี่ยนเวลาจบไฮไลท์")}
                          onPointerDown={(event) => beginHighlightDrag(event, i, "end")} />
                      </>}
                    </span>
                  ) : null;
                })}
              </div>
            )}
            <input
              className={showAnalysisTools && !isFullscreen ? "yp-wave-seek" : ""}
              type="range"
              min={0}
              max={Math.max(duration, 1)}
              step={0.1}
              value={Math.min(time, Math.max(duration, 1))}
              disabled={!ready}
              aria-label={tr("Seek video", "กรอวิดีโอ")}
              {...seekBarHandlers}
            />
          </div>
          <span>{formatTime(duration)}</span>
        </div>

        {showAnalysisTools && !isFullscreen && highlights.length > 0 && (
          <div className="yp-waveform-legend" aria-label={tr("Highlight color legend", "คำอธิบายสีไฮไลท์")}>
            <span><i className="is-auto" />{tr("Auto highlight", "ไฮไลท์อัตโนมัติ")}</span>
            <span><i className="is-selected" />{tr("Selected A–B", "ช่วงที่เลือก A–B")}</span>
          </div>
        )}

        {showAnalysisTools && !isFullscreen && highlights.length > 0 && (
          <div className="yp-hls" role="group" aria-label={tr("Popular segments", "ท่อนยอดนิยม")} style={{ "--highlight-count": highlights.length } as React.CSSProperties}>
            {highlights.map((h, i) => (
              <button
                key={`${h.start}-${i}`}
                type="button"
                className="yp-hl-chip"
                disabled={!ready}
                aria-pressed={activeHl === i}
                onClick={(e) => {
                  selectHighlight(i);
                  e.currentTarget.blur(); // คืนโฟกัสให้คีย์ลัดใช้ต่อได้
                }}
              >
                ▶ {formatTime(h.start)}–{formatTime(h.end)}
              </button>
            ))}
          </div>
        )}

        {showAnalysisTools && !isFullscreen && activeRangeControls}

        {showAnalysisTools && !isFullscreen && highlights.length > 0 && (
          <button type="button" className="yp-hl-loop" aria-pressed={loopHl} disabled={activeHl === null}
            onClick={() => setLoopHl((value) => !value)}>
            {loopHl ? tr("Loop on", "วนซ้ำ: เปิด") : tr("Loop off", "วนซ้ำ: ปิด")}
          </button>
        )}

        {showAnalysisTools && !isFullscreen && <HighlightEditor
          key={`highlight-editor-${videoId}`}
          highlights={highlights}
          duration={duration}
          currentTime={time}
          language={language}
          draft={highlightDraft}
          setDraft={setHighlightDraft}
          projects={formationProjects} selectedProjectId={selectedFormationProject?.id}
        originalHighlights={originalHighlights} canEditOriginal={Boolean(onHighlightsChange)} canSaveProjects={Boolean(onSaveFormationProject)}
        newProjectName={nextProjectName} onSaveTarget={saveHighlightTarget} onRequireLogin={loginRequired ? onRequireLogin : undefined}
        />}

        {/* ปกติแสดงเป็นแถวใต้จอ แต่ตอนเต็มจอจะไปอยู่ในเมนูจุดสามจุดแทน */}
        {!isFullscreen && showAnalysisTools && <div className="yp-extra-settings">{settings}</div>}
      </div>
  );

  const analysisTargetProject = formationProjects.find((project) => project.id === analysisTarget);
  const floorCornerControls = calibrationArmed && <>
    <small className="yp-position-help">{tr("Drag points 1–4 to the floor corners, then confirm.", "ลากจุด 1–4 ไปยังมุมพื้นเวที แล้วกดยืนยัน")}</small>
    {reanalyzing && <div className="yp-analysis-target">
      <label className="yp-formation-field">{tr("Analyze into project", "วิเคราะห์ลงโปรเจกต์")}
        <select value={analysisTarget} onChange={(event) => chooseAnalysisTarget(event.target.value)}>
          <option value={NEW_PROJECT}>{tr("New project", "โปรเจกต์ใหม่")}</option>
          {formationProjects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select>
      </label>
      {!analysisTargetProject && <label className="yp-formation-field">{tr("Project name", "ชื่อโปรเจกต์")}
        <input value={analysisName} maxLength={180} onChange={(event) => setAnalysisName(event.target.value)} />
      </label>}
      <small role="status" className={analysisTargetProject ? "yp-analysis-target__warning" : undefined}>{analysisTargetProject
        ? tr(`Replaces the formation in “${analysisTargetProject.name}”. Its highlights stay. The Original does not change.`,
          `จะแทนที่ฟอร์เมชันในโปรเจกต์ “${analysisTargetProject.name}” ไฮไลต์ของโปรเจกต์ยังอยู่ และ Original ไม่เปลี่ยน`)
        : tr("The result is saved as a new project. The Original does not change.", "ผลวิเคราะห์จะถูกบันทึกเป็นโปรเจกต์ใหม่ Original ไม่เปลี่ยน")}</small>
    </div>}
    <div className="yp-floor-corner-actions">
      <button type="button" className="yp-position-cancel" onClick={cancelStageCalibration}>{tr("Cancel", "ยกเลิก")}</button>
      <button type="button" className="yp-position-button" onClick={saveStageCalibrationDraft}>{tr("Confirm & analyze", "ยืนยันและวิเคราะห์")}</button>
    </div>
  </>;

  return (
    <div ref={rootRef} className={`yp-root ${isFullscreen ? "is-fullscreen" : ""} ${isFullscreen && idle ? "is-idle" : ""}`}>
      <div className={`yp-view-layout ${showAnalysisTools ? "has-formation" : ""} ${isFullscreen && !showPracticePanel ? "practice-panel-closed" : ""}`}>
        <div className="yp-video-column">
        <div className={`yp-stage ${mirrored ? "is-mirrored" : ""} ${calibrationArmed ? "is-calibrating" : ""}`}>
        {/* yp-frame ถูกขยายให้สูงกว่าเวที แล้วตัดส่วนเกินทิ้ง เพื่อซ่อนแถบชื่อคลิปของ YouTube
            (ตัวอักษรนั้นอยู่ใน iframe ข้ามโดเมน จึงกลับด้านเฉพาะตัวอักษรไม่ได้ ต้องซ่อนแทน) */}
        <div className="yp-frame" ref={hostRef} />

        {/* ชั้นรับการแตะ อยู่เหนือ iframe และไม่ถูกกลับด้าน ซ้าย/ขวาจึงตรงกับที่ผู้ใช้เห็นเสมอ */}
        <div className="yp-tap" onPointerUp={handleTap} aria-hidden="true">
          {flash && <span className={`yp-flash yp-flash--${flash.pos}`}>{flash.text}</span>}
        </div>
        <div className={`yp-hover-controls${calibrationArmed ? " is-disabled" : ""}`} aria-label={tr("Video controls", "ปุ่มควบคุมวิดีโอ")}>
          <div className="yp-hover-center">
            <button type="button" className="yp-hover-button yp-hover-skip" disabled={!ready || calibrationArmed}
              onClick={() => skip(-SKIP_SECONDS)} aria-label={tr("Rewind 10 seconds", "ย้อน 10 วินาที")}>
              <svg viewBox="0 0 32 32" aria-hidden="true"><path d="M10 8 4 13l6 5"/><path d="M5 13h12a9 9 0 1 1-7.6 13.8"/><text x="16" y="21" textAnchor="middle">10</text></svg>
            </button>
            <button type="button" className="yp-hover-button yp-hover-skip" disabled={!ready || calibrationArmed}
              onClick={() => skip(SKIP_SECONDS)} aria-label={tr("Forward 10 seconds", "ข้าม 10 วินาที")}>
              <svg viewBox="0 0 32 32" aria-hidden="true"><path d="m22 8 6 5-6 5"/><path d="M27 13H15a9 9 0 1 0 7.6 13.8"/><text x="16" y="21" textAnchor="middle">10</text></svg>
            </button>
          </div>
          <div className="yp-hover-bottom">
            <div className="yp-hover-bottom-left">
              <button type="button" className="yp-hover-button yp-hover-transport" disabled={!ready || !onPrevious || calibrationArmed}
                onClick={onPrevious} aria-label={tr("Previous video", "คลิปก่อนหน้า")}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5v14M19 6 8 12l11 6z"/></svg>
              </button>
              <button type="button" className="yp-hover-button yp-hover-transport yp-hover-play-bottom" disabled={!ready || calibrationArmed}
                onClick={() => togglePlay(false)} aria-label={playing ? tr("Pause", "หยุดชั่วคราว") : tr("Play", "เล่น")}>
                {playing ? <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14M16 5v14"/></svg> : <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m8 5 12 7-12 7z"/></svg>}
              </button>
              <button type="button" className="yp-hover-button yp-hover-transport" disabled={!ready || !onNext || calibrationArmed}
                onClick={onNext} aria-label={tr("Next video", "คลิปถัดไป")}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 5v14M5 6l11 6-11 6z"/></svg>
              </button>
              <div className="yp-hover-volume">
                <button type="button" className="yp-hover-button yp-hover-transport" disabled={!ready || calibrationArmed}
                  onClick={() => changeVolume(volume > 0 ? 0 : previousVolumeRef.current)} aria-label={volume > 0 ? tr("Mute", "ปิดเสียง") : tr("Unmute", "เปิดเสียง")}>
                  {volume > 0 ? <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10v4h4l5 4V6l-5 4H4Zm12-2a6 6 0 0 1 0 8m2-11a10 10 0 0 1 0 14"/></svg> : <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10v4h4l5 4V6l-5 4H4Zm12 0 5 5m0-5-5 5"/></svg>}
                </button>
                <input className="yp-hover-volume-slider" type="range" min={0} max={100} step={1} value={volume}
                  disabled={!ready || calibrationArmed} aria-label={tr("Volume", "ระดับเสียง")} onChange={(event) => changeVolume(Number(event.target.value))} />
              </div>
            </div>
            <span className="yp-hover-time">{formatTime(time)} / {formatTime(duration)}</span>
            <input className="yp-hover-seek" type="range" min={0} max={Math.max(duration, 1)} step={0.1}
              value={Math.min(time, Math.max(duration, 1))} disabled={!ready || calibrationArmed}
              aria-label={tr("Seek video", "กรอวิดีโอ")} {...seekBarHandlers} />
          </div>
          <button type="button" className="yp-hover-button yp-hover-youtube" onClick={() => window.open(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`, "_blank", "noopener,noreferrer")}
            aria-label={tr("Open video on YouTube", "เปิดวิดีโอบน YouTube")}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="4"/><path d="m10 9 5 3-5 3z"/></svg>
          </button>
        </div>
        {focusCountdown !== null && (
          <div className="yp-focus-countdown" aria-live="assertive" aria-label={tr(`Next video in ${focusCountdown} seconds`, `คลิปถัดไปใน ${focusCountdown} วินาที`)}>
            {focusCountdown}
          </div>
        )}
        {calibrationArmed && (
          <div className="yp-calibration-overlay" onPointerMove={moveCalibrationCorner}
            onPointerUp={() => { draggingCornerRef.current = null; }}
            onPointerCancel={() => { draggingCornerRef.current = null; }}>
            <svg className="yp-calibration-shape" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
              <polygon points={calibrationDraft.map((point) => `${point.x * 100},${point.y * 100}`).join(" ")} />
            </svg>
            {calibrationDraft.map((point, index) => (
              <button key={`cal-${index}`} type="button" className="yp-calibration-mark"
                style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%` }}
                onPointerDown={(event) => {
                  event.preventDefault(); event.stopPropagation();
                  draggingCornerRef.current = index;
                  event.currentTarget.setPointerCapture(event.pointerId);
                }}
                aria-label={tr(`Drag floor corner ${index + 1}`, `ลากมุมเวที ${index + 1}`)} title={tr(`Floor corner ${index + 1}`, `มุมเวที ${index + 1}`)}>{index + 1}</button>
            ))}
          </div>
        )}
        {/* ปุ่มเต็มจอ: จางๆ มุมขวาล่างของจอ ชัดขึ้นเมื่อเอาเมาส์ไปจ่อ (อยู่นอก yp-frame จึงไม่ถูกกลับด้าน) */}
        <button
          type="button"
          className="yp-fs"
          onClick={toggleFullscreen}
          disabled={!ready}
          aria-label={isFullscreen ? tr("Exit fullscreen", "ออกจากเต็มจอ") : tr("Fullscreen", "เต็มจอ")}
          title={isFullscreen ? tr("Exit fullscreen", "ออกจากเต็มจอ") : tr("Fullscreen", "เต็มจอ")}
        >
          {isFullscreen ? (
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
            </svg>
          )}
        </button>

        {isFullscreen && (
          <>
            {showAnalysisTools && <button type="button" className="yp-panel-toggle"
              onClick={() => setShowPracticePanel((visible) => !visible)}
              aria-label={showPracticePanel ? tr("Hide Practice Tools", "ซ่อนแถบ Practice Tools") : tr("Show Practice Tools", "แสดงแถบ Practice Tools")}
              aria-pressed={showPracticePanel}
              title={showPracticePanel ? tr("Hide Practice Tools", "ซ่อน Practice Tools") : tr("Show Practice Tools", "แสดง Practice Tools")}>
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                {showPracticePanel ? <path d="m15 18-6-6 6-6" /> : <path d="m9 18 6-6-6-6" />}
              </svg>
            </button>}
            <button
              type="button"
              className="yp-more"
              onClick={() => setMenuOpen((o) => !o)}
              aria-label={tr("Settings", "ตั้งค่า")}
              aria-expanded={menuOpen}
              title={tr("Settings", "ตั้งค่า")}
            >
              <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true">
                <circle cx="12" cy="5" r="2" />
                <circle cx="12" cy="12" r="2" />
                <circle cx="12" cy="19" r="2" />
              </svg>
            </button>
            {menuOpen && <div className="yp-menu">{settings}</div>}
          </>
        )}

        {!ready && !error && <div className="yp-msg">{tr("Loading player…", "กำลังโหลดเครื่องเล่น…")}</div>}
        {error && (
          <div className="yp-msg" role="alert">
            {error}
          </div>
        )}
        </div>
        {!isFullscreen && (videoInfo || videoFooter) && <div className="yp-video-details">
          {videoInfo}
          {videoFooter && <div className="yp-video-footer">{videoFooter}</div>}
        </div>}
        </div>

        {showAnalysisTools && (
          <aside className="yp-formation-map" aria-label={tr("Practice tools", "เครื่องมือฝึกเต้น")} tabIndex={0}>
            <div className="yp-practice-header">
              <strong className="yp-practice-heading">{tr("PRACTICE TOOLS", "เครื่องมือฝึกเต้น")}</strong>
              <div className="yp-practice-shortcuts" aria-label={tr("Playback tools", "เครื่องมือเล่นคลิป")}>
                <button type="button" className="yp-tool-icon-button" aria-label={tr("Mirror video", "กลับภาพวิดีโอ")} aria-pressed={mirrored} title={tr("Mirror", "กลับภาพ")}
                  onClick={() => setMirrored((value) => !value)}>
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v18M4 18l4-9 4 9H4Zm8 0 4-9 4 9h-8Z" /></svg>
                </button>
                <label className="yp-tool-icon-button yp-speed-icon" title={tr("Playback speed", "ความเร็วคลิป")}>
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 17a8 8 0 1 1 16 0H4Zm8-7-3 5m3-5 3 2" /></svg>
                  <select aria-label={tr("Playback speed", "ความเร็วคลิป")} value={rate} disabled={!ready} onChange={(e) => {
                    changeRate(Number(e.target.value));
                    e.currentTarget.blur();
                  }}>
                    {RATES.map((r) => <option key={r} value={r}>×{r}</option>)}
                  </select>
                </label>
              </div>
            </div>
            <div className="yp-practice-scroll">
            {hasFormation && floorCornerControls && <div className="yp-formation-tools">{floorCornerControls}</div>}
            {formationError && <small className="yp-formation-error" role="status">{formationError}</small>}
            <div className="yp-formation-heading">
              <strong className="yp-formation-subheading">{tr("FORMATION TIMELINE", "ไทม์ไลน์ตำแหน่งนักเต้น")}</strong>
              <div className="yp-formation-heading-actions">
                {hasFormation && !calibrationArmed && !analyzingFormation && !editingFormation && <details className="yp-formation-options">
                  <summary aria-label={tr("Formation options", "ตัวเลือกฟอร์เมชัน")}>⋯</summary>
                  <button type="button" onClick={(event) => {
                    event.currentTarget.closest("details")?.removeAttribute("open");
                    beginStageCalibration();
                  }} title={tr("You mark the 4 corners of the dance floor on the video, then the formation is analyzed again and saved in a project. The Original is not changed.",
                    "มาร์กมุมพื้นเวที 4 มุมบนวิดีโอ แล้วระบบวิเคราะห์ตำแหน่งใหม่และบันทึกลงโปรเจกต์ Original ไม่เปลี่ยน")}>
                    {tr("Re-analyze positions into a project", "วิเคราะห์ตำแหน่งใหม่ลงโปรเจกต์")}
                    <small className="yp-formation-options__hint">{tr("Mark the dance floor's corners first", "เริ่มจากมาร์กมุมพื้นเวที")}</small>
                  </button>
                </details>}
              {hasFormation && <button type="button" className="yp-formation-edit-icon" onClick={loginRequired ? onRequireLogin : beginFormationEdit}
                aria-label={loginRequired ? tr("Log in to edit formations", "เข้าสู่ระบบเพื่อแก้ไขฟอร์เมชัน")
                  : selectedFormationProject ? tr(`Edit project “${selectedFormationProject.name}”`, `แก้ไขโปรเจกต์ “${selectedFormationProject.name}”`) : tr("Copy to My Projects to edit", "คัดลอกไป My Projects เพื่อแก้ไข")}
                title={loginRequired ? tr("Log in to edit formations", "เข้าสู่ระบบเพื่อแก้ไขฟอร์เมชัน")
                  : selectedFormationProject ? tr("Edit formation", "แก้ไขฟอร์เมชัน") : tr("Copy to My Projects to edit", "คัดลอกไป My Projects เพื่อแก้ไข")}
                disabled={editingFormation || calibrationArmed || (!onSaveFormationProject && !loginRequired) ||
                  !(savedFormationPlan?.length ?? formationTimeline.length)}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14.5 5.5 4 4M4 20l4.5-1 11-11a2.8 2.8 0 0 0-4-4l-11 11L4 20Z" /></svg>
              </button>}
              </div>
            </div>
            <div className="yp-formation-map__stage">
              {!hasFormation && <div className="yp-formation-placeholder">
                {calibrationArmed ? floorCornerControls : analyzingFormation ? <div role="status" className="yp-formation-progress">
                  <strong>{tr("Analyzing formation…", "กำลังวิเคราะห์ฟอร์เมชัน…")}</strong>
                  <small>{formationProgress} {tr("You can keep watching.", "คลิปยังเล่นต่อได้")}</small>
                </div> : <>
                  <small>{formationStatus === "ready"
                    ? tr("No formation was detected. Try marking the floor corners again.", "ไม่พบฟอร์เมชัน ลองมาร์กมุมพื้นเวทีอีกครั้ง")
                    : tr("Mark the four floor corners to start formation analysis.", "มาร์กมุมพื้นเวที 4 จุดเพื่อเริ่มวิเคราะห์ฟอร์เมชัน")}</small>
                  <button type="button" className="yp-position-button" onClick={beginStageCalibration}>{tr("Mark 4 points", "มาร์ก 4 จุด")}</button>
                </>}
              </div>}
              {formationPoints.map((point, index) => (
                <span
                  key={index}
                  className="yp-formation-map__dot"
                  data-editing={formationEdit ? "true" : undefined}
                  role={formationEdit ? "button" : undefined}
                  tabIndex={formationEdit ? 0 : undefined}
                  aria-label={formationEdit ? point.name || tr(`Dancer ${index + 1}`, `นักเต้น ${index + 1}`) : undefined}
                  aria-pressed={formationEdit ? formationEdit.pointIndex === index : undefined}
                  style={{ left: `${(mirrored ? 1 - point.x : point.x) * 100}%`, top: `${point.y * 100}%`, background: dotColor(point) }}
                  data-absent={point.absent ? "true" : undefined}
                  title={`${point.name || tr(`Dancer ${index + 1}`, `นักเต้น ${index + 1}`)}${point.absent ? tr(" (off stage)", " (อยู่นอกเวที)") : ""}`}
                  onPointerDown={formationEdit ? (event) => {
                    if (event.button !== 0 || !event.isPrimary) return;
                    ++formationUndoGroup.current;
                    event.currentTarget.focus({ preventScroll: true });
                    event.currentTarget.setPointerCapture(event.pointerId);
                    setFormationEdit((edit) => edit && { ...edit, pointIndex: index });
                  } : undefined}
                  onPointerMove={formationEdit ? (event) => {
                    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
                    const bounds = event.currentTarget.parentElement?.getBoundingClientRect();
                    if (!bounds?.width || !bounds.height) return;
                    const x = (event.clientX - bounds.left) / bounds.width;
                    moveFormationPoint(index, mirrored ? 1 - x : x, (event.clientY - bounds.top) / bounds.height, formationUndoGroup.current);
                  } : undefined}
                  onKeyDown={formationEdit ? (event) => {
                    const dx = event.key === "ArrowLeft" ? -.01 : event.key === "ArrowRight" ? .01 : 0;
                    const dy = event.key === "ArrowUp" ? -.01 : event.key === "ArrowDown" ? .01 : 0;
                    if (dx || dy) {
                      event.preventDefault();
                      moveFormationPoint(index, point.x + (mirrored ? -dx : dx), point.y + dy);
                    } else if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      setFormationEdit((edit) => edit && { ...edit, pointIndex: index });
                    }
                  } : undefined}
                >{point.name && <span className="yp-formation-map__name">{point.name}</span>}</span>
              ))}
            </div>
              {hasFormation && <small className="yp-formation-status" role={analyzingFormation ? "status" : undefined}>
                {analyzingFormation ? formationProgress : visiblePlan ? plannedSection
                  ? `${plannedSection.name} · ${formationPoints.length} ${tr("dancers", "คน")} · ${formatTime(time)}`
                  : tr("No planned formation at this time.", "ช่วงนี้ไม่มีฟอร์เมชันในแผน")
                  : analysisIndex < 0 ? tr("No formation at this time.", "ช่วงนี้ไม่มีฟอร์เมชัน")
                    : tr(`Formation ${analysisIndex + 1} / ${formationTimeline.length} · ${formationPoints.length} dancers · ${formatTime(time)}`, `แถว ${analysisIndex + 1} / ${formationTimeline.length} · ${formationPoints.length} คน · ${formatTime(time)}`)}
              </small>}
            <div className="yp-formation-editor">
              {(visiblePlan?.length ?? formationTimeline.length) > 0 && (
                <label className="yp-formation-field">{tr("Go to formation", "ไปยังฟอร์เมชัน")}
                  <select value={visiblePlan ? plannedSection?.id ?? "" : analysisIndex < 0 ? "" : String(analysisIndex)} onChange={(event) => {
                    const targetTime = visiblePlan
                      ? visiblePlan.find((section) => section.id === event.target.value)?.start
                      : formationTimeline[Number(event.target.value)]?.time;
                    if (targetTime === undefined) return;
                    if (formationEdit) {
                      const sectionId = event.target.value;
                      setFormationEdit((edit) => edit && { ...edit, sectionId, pointIndex: null });
                    }
                    seekFormation(targetTime);
                  }}>
                    <option value="" disabled>{tr("Select a formation", "เลือกฟอร์เมชัน")}</option>
                    {visiblePlan ? visiblePlan.map((section) => <option key={section.id} value={section.id}>{section.name} · {formatTime(section.start)}</option>)
                      : formationTimeline.map((item, index) => <option key={index} value={index}>{tr(`Formation ${index + 1}`, `แถว ${index + 1}`)} · {formatTime(item.time)}</option>)}
                  </select>
                </label>
              )}
              {formationEdit ? <>
                <label className="yp-formation-field">{tr("Editing project", "กำลังแก้ไขโปรเจกต์")}
                  <select value={formationEdit.projectId ?? NEW_PROJECT} disabled={formationEdit.past.length > 0}
                    onChange={(event) => switchFormationEditTarget(event.target.value)}>
                    {formationProjects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
                    <option value={NEW_PROJECT} disabled={!formationEdit.copySections?.length}>
                      {formationEdit.copySource === "clip"
                        ? tr("New project · copy of the clip formation", "โปรเจกต์ใหม่ · คัดลอกจากฟอร์เมชันของคลิป")
                        : tr("New project · copy of Original", "โปรเจกต์ใหม่ · คัดลอกจาก Original")}
                    </option>
                  </select>
                </label>
                {!formationEdit.projectId && <label className="yp-formation-field">{tr("Project name", "ชื่อโปรเจกต์")}
                  <input value={formationEdit.newName} maxLength={180}
                    onChange={(event) => { const newName = event.target.value; setFormationEdit((edit) => edit && { ...edit, newName }); }} />
                </label>}
                <small className="yp-formation-edit-target" role="status">
                  {formationEdit.projectId
                    ? tr(`Saving to “${formationProjects.find((project) => project.id === formationEdit.projectId)?.name ?? ""}”.`, `บันทึกลงโปรเจกต์ “${formationProjects.find((project) => project.id === formationEdit.projectId)?.name ?? ""}”`)
                    : tr("Original stays unchanged. Saving adds this copy to My Projects.", "Original จะไม่ถูกแก้ไข การบันทึกจะเพิ่มสำเนานี้ลงใน My Projects")}
                  {formationEdit.past.length > 0 && <> {tr("Save or cancel before switching projects.", "บันทึกหรือยกเลิกก่อนจึงจะเปลี่ยนโปรเจกต์ได้")}</>}
                </small>
                <small>{tr("Drag a dot to move it in this section. Select a dot to name that dancer.", "ลากจุดเพื่อย้ายตำแหน่งในช่วงนี้ หรือเลือกจุดเพื่อใส่ชื่อนักเต้น")}</small>
                {selectedDancer && <label>{tr("Dancer name", "ชื่อนักเต้น")}
                  <input data-formation-dancer-name value={selectedDancer.name ?? ""} maxLength={40}
                    onFocus={() => { ++formationUndoGroup.current; }}
                    onChange={(event) => nameFormationDancer(event.target.value)} />
                </label>}
                {formationSaveError && <small role="alert">{tr("Could not save these changes.", "บันทึกการแก้ไขไม่สำเร็จ")}</small>}
                <button type="button" disabled={!formationEdit.past.length} aria-keyshortcuts="Control+Z Meta+Z"
                  onClick={undoFormationEdit}>{tr("Undo", "ย้อนการแก้ไข")}</button>
                <div className="yp-formation-edit-actions">
                  <button type="button" onClick={() => setFormationEdit(null)}>{tr("Cancel", "ยกเลิก")}</button>
                  <button type="button" className="yp-formation-save-button" onClick={saveFormationEdit}>{formationEdit.projectId
                    ? tr("Save changes", "บันทึกการแก้ไข") : tr("Save to My Projects", "บันทึกเข้าโปรเจกต์ของฉัน")}</button>
                </div>
              </> : <>
                <div className="yp-formation-source" role="group" aria-label={tr("Formation source", "แผนฟอร์เมชันที่แสดง")}>
                  <div className="yp-formation-source-switch">
                    <button type="button" aria-pressed={!savedFormationPlan} onClick={() => {
                      projectChoicesRef.current?.hidePopover();
                      setFormationProjectId("");
                      setShowFormationPlan(false);
                    }}>{tr("Original", "ต้นฉบับ")}</button>
                    <button type="button" ref={projectChoicesTrigger} aria-pressed={Boolean(selectedFormationProject)} popoverTarget={projectChoicesId}>
                      {tr("My Projects", "โปรเจกต์ของฉัน")} <span aria-hidden="true" className="yp-formation-project-caret">▾</span>
                    </button>
                  </div>
                  <div id={projectChoicesId} ref={projectChoicesRef} className="yp-formation-project-choices" popover="auto">
                    <div className="yp-formation-project-choices__header">
                      <strong>{tr("My Projects", "โปรเจกต์ของฉัน")}</strong>
                      {onOpenFormationStudio && <button type="button" aria-haspopup="dialog"
                        aria-label={tr("New project", "สร้างโปรเจกต์ใหม่")} title={tr("New project", "สร้างโปรเจกต์ใหม่")}
                        onClick={() => {
                          projectChoicesRef.current?.hidePopover();
                          playerRef.current?.pauseVideo();
                          setChoosingProjectStart(true);
                          studioPickerRef.current?.showModal();
                        }}><span aria-hidden="true">+</span></button>}
                    </div>
                    {formationProjects.map((project) => <div key={project.id} className="yp-formation-project-row">
                      <button type="button" aria-pressed={selectedFormationProject?.id === project.id}
                        onClick={() => choosePracticeFormation(project.id)}>{project.name}
                        <small className="yp-formation-project-row__meta">{project.highlights?.length
                          ? tr(`Own highlights (${project.highlights.length})`, `ไฮไลท์ของโปรเจกต์ (${project.highlights.length})`)
                          : tr("Highlights from the Original", "ไฮไลท์จาก Original")}</small></button>
                      {onChooseRandomDanceProject && <button type="button" className="yp-formation-project-random"
                        aria-pressed={Boolean(project.randomDance)}
                        aria-label={project.randomDance
                          ? tr(`Stop using “${project.name}” in Random Dance`, `เลิกใช้ “${project.name}” ใน Random Dance`)
                          : tr(`Use “${project.name}” in Random Dance`, `ใช้ “${project.name}” ใน Random Dance`)}
                        title={tr("Use this project in Random Dance (My Projects mode)", "ใช้โปรเจกต์นี้ใน Random Dance (โหมด My Projects)")}
                        onClick={() => onChooseRandomDanceProject(project.randomDance ? null : project.id)}>
                        {project.randomDance ? "★" : "☆"} <span>Random</span>
                      </button>}
                    </div>)}
                    {!formationProjects.length && <small>{tr("No saved projects for this clip.", "คลิปนี้ยังไม่มีโปรเจกต์ที่บันทึกไว้")}</small>}
                  </div>
                </div>
                {onOpenFormationStudio && <button type="button" onClick={openStudioPicker}
                  aria-haspopup="dialog" className="yp-formation-studio-button">{tr("Open in Studio", "เปิดใน Studio")}</button>}
              </>}
            </div>
            <section className="yp-metronome-section" aria-label={tr("Metronome", "เมโทรนอม")}>
              <strong className="yp-metronome-heading">{tr("METRONOME", "เมโทรนอม")}</strong>
              <MetronomePanel
                videoId={videoId}
                playing={playing}
                rate={rate}
                getVideoTime={getLiveVideoTime}
                currentTime={time}
                seekVersion={seekVersion}
                language={language}
                isAdmin={Boolean(onHighlightsChange)}
                videoTitle={videoTitle}
              />
            </section>
            {isFullscreen && fullscreenHighlights}
            {!isFullscreen && <div className="yp-right-media-controls">{controls}</div>}
            </div>
          </aside>
        )}
      </div>

      {(isFullscreen || !showAnalysisTools) && controls}
      {!isFullscreen && !showAnalysisTools && onOpenFormationStudio && (
        <button type="button" className="yp-formation-studio-button"
          aria-haspopup="dialog" onClick={openStudioPicker}>
          {tr("Open in Studio", "เปิดใน Studio")}
        </button>
      )}
      {onOpenFormationStudio && <dialog ref={studioPickerRef} className="yp-studio-picker" aria-labelledby="yp-studio-picker-title">
        {choosingProjectStart ? <>
          <h2 id="yp-studio-picker-title">{tr("New project", "สร้างโปรเจกต์ใหม่")}</h2>
          <button type="button" className="yp-studio-picker__new" onClick={() => chooseStudioProject()}>
            {tr("Start with an empty project", "เริ่มจากโปรเจกต์ว่าง")}
          </button>
          <button type="button" disabled={!(savedFormationPlan?.length ?? formationTimeline.length)}
            onClick={() => chooseStudioProject(selectedFormationProject?.id ?? (savedFormationPlan ? null : undefined), true)}>
            {tr("Copy the formation being shown", "คัดลอกฟอร์เมชันที่กำลังแสดง")}
          </button>
        </> : <>
        <h2 id="yp-studio-picker-title">{tr("Open in Studio", "เปิดใน Studio")}</h2>
        {formationProjects.length > 0 && <section className="yp-studio-picker__projects" aria-labelledby="yp-studio-picker-existing">
          <h3 id="yp-studio-picker-existing">{tr("My Projects", "โปรเจกต์ของฉัน")}</h3>
          {formationProjects.map((project) => <button key={project.id} type="button" onClick={() => chooseStudioProject(project.id)}>
            {project.name}
          </button>)}
        </section>}
        <button type="button" className="yp-studio-picker__new" onClick={() => setChoosingProjectStart(true)}>
          {tr("+ New project", "+ โปรเจกต์ใหม่")}
        </button>
        </>}
        <button type="button" onClick={() => studioPickerRef.current?.close()}>{tr("Cancel", "ยกเลิก")}</button>
      </dialog>}
    </div>
  );
}

function highlightSeconds(seconds: number) {
  return Number.isFinite(seconds) ? String(Number(seconds.toFixed(2))) : "";
}

function editableHighlight(source: AutoSegment) {
  return {
    id: crypto.randomUUID(),
    source,
    label: source.label,
    start: highlightSeconds(source.start),
    end: highlightSeconds(source.end),
  };
}

type HighlightDraft = ReturnType<typeof editableHighlight>;

function toHighlightSegment({ source, label, start, end }: HighlightDraft): AutoSegment {
  const timeNumber = (input: string, original: number) =>
    input === highlightSeconds(original) ? original : input === "" ? Number.NaN : Number(input);
  return { ...source, label, start: timeNumber(start, source.start), end: timeNumber(end, source.end) };
}

type HighlightTarget = { kind: "project"; id: string } | { kind: "new"; name: string } | { kind: "original" };
const ORIGINAL_TARGET = "__original__";

/**
 * แก้ไฮไลต์: Original แก้ไม่ได้ (ยกเว้น admin) — แก้ในโปรเจกต์ที่เลือก หรือสร้างสำเนาจาก Original เป็นโปรเจกต์ใหม่
 * แสดงชัดเจนว่ากำลังแก้ลงที่ไหน และล็อกการเปลี่ยนปลายทางเมื่อมีการแก้ที่ยังไม่บันทึก
 */
/** Analyzer-made highlight labels are stored in Thai; show them in English when the site is in English. */
function highlightLabel(label: string | undefined, language: string) {
  if (!label || language === "ไทย") return label ?? "";
  return label
    .replace("ท่อนซ้ำที่อาจเป็นฮุค (โหมดเร็ว · ทดลอง)", "Possible hook (fast mode · experimental)")
    .replace("ท่อนฮุค (วิเคราะห์เสียง · ระบบคาดการณ์)", "Hook (audio analysis · predicted)")
    .replace(/^ท่อนฮุค รอบ (\d+)\/(\d+) \(ระบบคาดการณ์\)$/, "Hook $1/$2 (predicted)")
    .replace("(ผู้อัปโหลดระบุ)", "(from the uploader)")
    .replace("(คอมเมนต์ระบุ — โปรดตรวจสอบ)", "(from comments — please check)")
    .replace(/^เบรคแดนซ์/, "Dance break")
    .replace("ท่อนที่เพิ่มเอง", "Added segment");
}

function HighlightEditor({ highlights, duration, currentTime, language, draft, setDraft, projects, selectedProjectId,
  originalHighlights, canEditOriginal, canSaveProjects, newProjectName, onSaveTarget, onRequireLogin }: {
  highlights: AutoSegment[];
  duration: number;
  currentTime: number;
  language: string;
  draft: HighlightDraft[] | null;
  setDraft: React.Dispatch<React.SetStateAction<HighlightDraft[] | null>>;
  projects: { id: string; name: string; highlights?: AutoSegment[] }[];
  selectedProjectId?: string;
  originalHighlights: AutoSegment[];
  canEditOriginal: boolean;
  canSaveProjects: boolean;
  newProjectName: () => string;
  onSaveTarget: (segments: AutoSegment[], target: HighlightTarget) => void;
  onRequireLogin?: () => void;
}) {
  const th = language === "ไทย";
  const tr = (english: string, thai: string) => th ? thai : english;
  const [saved, setSaved] = useState(false);
  const [target, setTarget] = useState<string>(NEW_PROJECT);
  const [newName, setNewName] = useState("");
  const [dirty, setDirty] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const segments = draft?.map(toHighlightSegment) ?? [];
  const valid = segments.every(segment => Number.isFinite(segment.start) && Number.isFinite(segment.end) &&
    segment.start >= 0 && segment.end > segment.start && (!duration || segment.end <= duration));
  const targetProject = projects.find((project) => project.id === target);
  const canEdit = canSaveProjects || canEditOriginal;

  function sourceFor(value: string) {
    return projects.find((project) => project.id === value)?.highlights ?? originalHighlights;
  }

  function beginEditing() {
    const initial = selectedProjectId && projects.some((project) => project.id === selectedProjectId) ? selectedProjectId
      : canSaveProjects ? NEW_PROJECT : ORIGINAL_TARGET;
    setTarget(initial);
    setNewName(newProjectName());
    setDraft((initial === NEW_PROJECT || initial === ORIGINAL_TARGET ? originalHighlights : highlights).map(editableHighlight));
    setDirty(false);
    setSaved(false);
    setSaveError(false);
  }

  function chooseTarget(value: string) {
    if (dirty) return;
    setTarget(value);
    setDraft(sourceFor(value).map(editableHighlight));
  }

  function update(index: number, changes: Partial<Pick<ReturnType<typeof editableHighlight>, "label" | "start" | "end">>) {
    setDraft(items => items?.map((item, i) => i === index ? { ...item, ...changes } : item) ?? null);
    setDirty(true);
    setSaved(false);
  }

  function addSegment() {
    if (!duration) return;
    const start = Math.min(currentTime, Math.max(0, duration - 1));
    const end = Math.min(duration, start + 10);
    const segment = editableHighlight({ origin: "manual", kind: "chorus", start, end, label: tr("Added segment", "ท่อนที่เพิ่มเอง"),
      confidence: "medium", evidence: tr("Added by user", "เพิ่มโดยผู้ใช้") });
    setDraft(items => [...(items ?? []), segment]);
    setDirty(true);
    setSaved(false);
  }

  function save() {
    if (!valid) return;
    const sorted = segments.sort((a, b) => a.start - b.start);
    try {
      onSaveTarget(sorted, target === ORIGINAL_TARGET ? { kind: "original" }
        : targetProject ? { kind: "project", id: targetProject.id } : { kind: "new", name: newName });
    } catch {
      setSaveError(true);
      return;
    }
    setDraft(null);
    setDirty(false);
    setSaved(true);
  }

  const editLabel = selectedProjectId ? tr("Edit highlights", "แก้ไขไฮไลท์") : tr("Copy to My Projects to edit", "คัดลอกไป My Projects เพื่อแก้ไข");
  const saveLabel = target === ORIGINAL_TARGET ? tr("Save to Original (admin)", "บันทึกทับ Original (admin)")
    : targetProject ? tr("Save changes", "บันทึกการแก้ไข") : tr("Save to My Projects", "บันทึกเข้าโปรเจกต์ของฉัน");

  return (
    <div className="yp-highlight-editor">
      {!draft ? (
        <>
          {onRequireLogin && !canEdit
            ? <button type="button" onClick={onRequireLogin}>{tr("Log in to edit highlights", "เข้าสู่ระบบเพื่อแก้ไขไฮไลท์")}</button>
            : <button type="button" onClick={beginEditing} disabled={!canEdit}>{editLabel}</button>}
          {saved && <small role="status">{tr("Highlights saved.", "บันทึกไฮไลท์แล้ว")}</small>}
        </>
      ) : (
        <div className="yp-highlight-editor__panel">
          <strong>{tr("Edit highlight segments", "แก้ไขท่อนไฮไลท์")}</strong>
          <label className="yp-highlight-editor__target">{tr("Editing project", "กำลังแก้ไขโปรเจกต์")}
            <select value={target} disabled={dirty} onChange={(event) => chooseTarget(event.target.value)}>
              {canSaveProjects && projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
              {canSaveProjects && <option value={NEW_PROJECT}>{tr("New project · copy of Original", "โปรเจกต์ใหม่ · คัดลอกจาก Original")}</option>}
              {canEditOriginal && <option value={ORIGINAL_TARGET}>{tr("Original (admin)", "Original (admin)")}</option>}
            </select>
          </label>
          {target === NEW_PROJECT && <label className="yp-highlight-editor__target">{tr("Project name", "ชื่อโปรเจกต์")}
            <input value={newName} maxLength={180} onChange={(event) => setNewName(event.target.value)} />
          </label>}
          <small role="status">
            {target === ORIGINAL_TARGET ? tr("You are editing the shared Original highlights for everyone.", "กำลังแก้ไฮไลต์ Original ที่ทุกคนใช้ร่วมกัน")
              : targetProject ? tr(`Saving to “${targetProject.name}”.`, `บันทึกลงโปรเจกต์ “${targetProject.name}”`)
                : tr("Original stays unchanged. Saving adds this copy to My Projects.", "Original จะไม่ถูกแก้ไข การบันทึกจะเพิ่มสำเนานี้ลงใน My Projects")}
            {dirty && <> {tr("Save or cancel before switching.", "บันทึกหรือยกเลิกก่อนจึงจะเปลี่ยนปลายทางได้")}</>}
          </small>
          {draft.length === 0 && <small>{tr("No highlights yet. Select Add segment to create one.", "ยังไม่มีท่อนไฮไลท์ กด “เพิ่มท่อน” เพื่อสร้างเอง")}</small>}
          {draft.map((segment, index) => (
            <fieldset className="yp-highlight-editor__row" key={segment.id}>
              <legend>{tr(`Segment ${index + 1}`, `ท่อนที่ ${index + 1}`)}</legend>
              <label>{tr("Name", "ชื่อ")}
                <input value={segment.label} onChange={event => update(index, { label: event.target.value })} />
              </label>
              <label>{tr("Start (seconds)", "เริ่ม (วินาที)")}
                <input type="number" min={0} max={duration || undefined} step={0.01} value={segment.start}
                  onChange={event => update(index, { start: event.target.value })} />
              </label>
              <label>{tr("End (seconds)", "จบ (วินาที)")}
                <input type="number" min={0} max={duration || undefined} step={0.01} value={segment.end}
                  onChange={event => update(index, { end: event.target.value })} />
              </label>
              <button type="button" onClick={() => { setDraft(items => items?.filter((_, i) => i !== index) ?? null); setDirty(true); }}>{tr("Remove segment", "ลบท่อน")}</button>
            </fieldset>
          ))}
          <div className="yp-highlight-editor__actions">
            <button type="button" onClick={addSegment} disabled={!duration}>{tr("Add segment at current time", "เพิ่มท่อน ณ เวลาปัจจุบัน")}</button>
            <button type="button" onClick={() => { setDraft(null); setDirty(false); }}>{tr("Cancel", "ยกเลิก")}</button>
            <button type="button" onClick={save} disabled={!valid}>{saveLabel}</button>
            {!valid && <small role="alert">{tr("Check the start and end: values must be non-negative, end must be after start, and within the video duration.", "ตรวจเวลาเริ่มและเวลาจบ: ต้องไม่ติดลบ เวลาจบต้องมากกว่าเวลาเริ่มและไม่เกินความยาวคลิป")}</small>}
            {saveError && <small role="alert">{tr("Could not save these highlights.", "บันทึกไฮไลท์ไม่สำเร็จ")}</small>}
          </div>
        </div>
      )}
    </div>
  );
}
