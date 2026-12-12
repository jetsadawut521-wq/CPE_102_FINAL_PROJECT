"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import type { FormationPoint, FormationSnapshot } from "@/lib/analysis-storage";
import type { AutoSegment } from "@/lib/highlight-analysis";
import {
  dotColor, FORMATION_PRESETS, FORMATION_TEAM_SIZES, fitFormationPlanToVideo, insertFormationSection, presetFormation,
  rippleInsertFormationSection,
  sectionAt, seedFormationPlan, validateFormationPlan,
  type FormationSection,
} from "@/lib/formation-plan";
import "./formation-studio.css";
import FormationVideoPreview, { type FormationPlayback, type FormationPreviewControls } from "./formation-video-preview";

const roundTime = (n: number) => Math.round(n * 1000) / 1000;
const pointColor = (point: FormationPoint) => dotColor(point);
const HISTORY_LIMIT = 80;
type StagePosition = Pick<FormationPoint, "x" | "y">;
type StageBox = { left: number; right: number; top: number; bottom: number };
const stageBox = (a: StagePosition, b: StagePosition): StageBox => ({
  left: Math.max(0, Math.min(a.x, b.x)),
  right: Math.min(1, Math.max(a.x, b.x)),
  top: Math.max(0, Math.min(a.y, b.y)),
  bottom: Math.min(1, Math.max(a.y, b.y)),
});
const timestamp = (time: number) => {
  if (!Number.isFinite(time) || time < 0) return "–";
  const rounded = Math.round(time * 100) / 100;
  return `${Math.floor(rounded / 60)}:${(rounded % 60).toFixed(2).padStart(5, "0")}`;
};

function SplitAtPlayheadIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="2.5" y="9" width="6" height="8" rx="1.5" />
    <rect x="15.5" y="9" width="6" height="8" rx="1.5" />
    <path d="M9.5 4h5L12 7 9.5 4ZM12 7v13" />
  </svg>;
}

interface Props {
  videoId: string;
  videoTitle?: string;
  projectName?: string;
  pendingProjectName?: string;
  onProjectNameChange: (name: string | undefined) => void;
  hasSavedProject: boolean;
  enteredFromClip: boolean;
  language: string;
  duration: number;
  currentTime: number;
  volume: number;
  analysis: FormationSnapshot[];
  highlights: AutoSegment[];
  saved: FormationSection[] | null;
  pendingDraft?: FormationSection[];
  onDraftChange: (draft: FormationSection[]) => void;
  onSave: (plan: FormationSection[], projectName?: string) => void;
  onClose: (destination: "origin" | "practice") => void;
  onDeleteProject?: () => void;
  /** Saved project only: whether Random Dance uses this project for its clip, and the toggle. */
  randomDance?: boolean;
  onToggleRandomDance?: () => void;
  /** Saved project only: propose it as the clip's Original (admins replace the Original). */
  onProposeOriginal?: () => void;
  isAdmin?: boolean;
}

interface DraftHistory {
  past: FormationSection[][];
  draft: FormationSection[];
  future: FormationSection[][];
  group?: number;
}

export default function FormationStudio({ videoId, videoTitle, projectName, pendingProjectName, onProjectNameChange, hasSavedProject, enteredFromClip, language, duration: videoDuration, currentTime, volume, analysis, highlights, saved, pendingDraft, onDraftChange, onSave, onClose, onDeleteProject, randomDance, onToggleRandomDance, onProposeOriginal, isAdmin = false }: Props) {
  const tr = (en: string, th: string) => language === "ไทย" ? th : en;
  const projectSaveLabel = hasSavedProject
    ? tr("Save changes", "บันทึกการเปลี่ยนแปลง")
    : tr("Save to My Projects", "บันทึกเข้าโปรเจกต์ของฉัน");
  const [history, setHistory] = useState<DraftHistory>(() => ({
    past: [],
    draft: pendingDraft ?? (saved ? fitFormationPlanToVideo(saved, videoDuration) : seedFormationPlan(analysis, videoDuration, tr("Formation", "ฟอร์เมชัน"))),
    future: [],
  }));
  const { draft, past, future } = history;
  const initialDraft = useRef(draft);
  const [draftProjectName, setDraftProjectName] = useState(pendingProjectName);
  const defaultProjectName = projectName ?? videoTitle ?? tr("Untitled project", "โปรเจกต์ไม่มีชื่อ");
  const heading = draftProjectName ?? defaultProjectName;
  const hasPlanChanges = pendingDraft !== undefined || past.length > 0 || future.length > 0;
  const hasDraftChanges = hasPlanChanges || draftProjectName !== undefined;

  useEffect(() => {
    if (draft !== initialDraft.current && hasPlanChanges) onDraftChange(draft);
  }, [draft, hasPlanChanges, onDraftChange]);
  const [preferredId, setSelectedId] = useState<string | null | undefined>(() => sectionAt(draft, currentTime)?.id);
  const [selectedPoints, setSelectedPoints] = useState<number[]>([]);
  const [memberNameEdit, setMemberNameEdit] = useState<{ sectionId: string; index: number; name: string } | null>(null);
  const swapEndRef = useRef<HTMLSelectElement>(null);
  const [selectionBox, setSelectionBox] = useState<StageBox | null>(null);
  const selectedPoint = selectedPoints.length === 1 ? selectedPoints[0] : null;
  const [playback, setPlayback] = useState<FormationPlayback | null>(null);
  const [scrubTime, setScrubTime] = useState<number | null>(null);
  const previewControls = useRef<FormationPreviewControls>(null);
  const [seekRequest, setSeekRequest] = useState<{ time: number } | null>(null);
  const [previewGap, setPreviewGap] = useState(false);
  const [memberCount, setMemberCount] = useState(5);
  const [showClip, setShowClip] = useState(true);
  const [showOriginal, setShowOriginal] = useState(true);
  const [inspectorView, setInspectorView] = useState<"members" | "templates">("members");
  const [storageError, setStorageError] = useState(false);
  const [titleEdit, setTitleEdit] = useState<string | null>(null);
  const titleButtonRef = useRef<HTMLButtonElement>(null);
  const [confirmExit, setConfirmExit] = useState<"origin" | "practice" | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmImportOriginal, setConfirmImportOriginal] = useState(false);
  const [deleteError, setDeleteError] = useState(false);
  const exitPending = useRef(false);
  const [splitMenu, setSplitMenu] = useState<{ id: string; time: number; x: number; y: number; trigger: HTMLButtonElement } | null>(null);
  const splitMenuRef = useRef<HTMLDivElement>(null);
  const [renameSection, setRenameSection] = useState<{ id: string; name: string; trigger: HTMLButtonElement } | null>(null);
  const renameDialogRef = useRef<HTMLDialogElement>(null);
  const isRenamingSection = renameSection !== null;
  const dialogRef = useRef<HTMLDialogElement>(null);
  const exitDialogRef = useRef<HTMLDialogElement>(null);
  const deleteDialogRef = useRef<HTMLDialogElement>(null);
  const importOriginalDialogRef = useRef<HTMLDialogElement>(null);
  const moreActionsRef = useRef<HTMLDetailsElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const timelineRef = useRef<HTMLDivElement>(null);
  const addSectionButtonRef = useRef<HTMLButtonElement>(null);
  const copiedSection = useRef<FormationSection | null>(null);
  const [pasteOutOfBounds, setPasteOutOfBounds] = useState(false);
  const focusSelectedClip = useRef(false);
  const trackRef = useRef<HTMLDivElement>(null);
  const scrub = useRef<{ pointerId: number; clientX: number; frame: number | null } | null>(null);
  const sectionDrag = useRef<{ id: string; pointerId: number; originX: number; clientX: number;
    offset: number; moved: boolean; frame: number | null } | null>(null);
  const [sectionDrop, setSectionDrop] = useState<{ id: string; index: number; start: number } | null>(null);
  const suppressSectionClick = useRef(false);
  const stageSelection = useRef<{ pointerId: number; origin: StagePosition } | null>(null);
  const drag = useRef<{ pointerId: number; group: number; origin: StagePosition; points: Map<number, StagePosition> } | null>(null);
  const trim = useRef<{ edge: "start" | "end"; pointerId: number; group: number; origin: number; value: number; secondsPerPixel: number } | null>(null);
  const nextGroup = useRef(0);
  const inputGroup = useRef<number | undefined>(undefined);
  const previousPlayback = useRef<FormationPlayback | null>(null);
  const [timelineScale, setTimelineScale] = useState(16);
  const duration = playback?.duration || videoDuration;
  const formationLabel = tr("Formation", "ฟอร์เมชัน");
  const automaticPlan = useMemo(() => seedFormationPlan(analysis, duration, formationLabel), [analysis, duration, formationLabel]);
  const hasAutomaticPlanChanges = useMemo(
    () => automaticPlan.length > 0 && JSON.stringify(draft) !== JSON.stringify(automaticPlan),
    [automaticPlan, draft],
  );
  const [fittedDuration, setFittedDuration] = useState(videoDuration);
  if (Number.isFinite(duration) && duration > 0 && duration !== fittedDuration) {
    setFittedDuration(duration);
    setHistory((current) => ({
      draft: fitFormationPlanToVideo(current.draft, duration),
      past: current.past.map((plan) => fitFormationPlanToVideo(plan, duration)),
      future: current.future.map((plan) => fitFormationPlanToVideo(plan, duration)),
    }));
  }
  const previewTime = playback?.time ?? currentTime;
  const timelineTime = scrubTime ?? previewTime;
  const scrubbing = scrubTime !== null;
  const previewPlaying = playback?.playing ?? false;
  const sorted = useMemo(() => [...draft].sort((a, b) => a.start - b.start), [draft]);
  const section = preferredId === null ? undefined : draft.find((item) => item.id === preferredId) ?? sorted[0];
  const selectedId = section?.id;
  const stageSection = previewPlaying || scrubbing || preferredId === null
    ? sectionAt(sorted, timelineTime) : previewGap ? undefined : section;
  const referenceSection = sectionAt(automaticPlan, timelineTime);
  const playingId = previewPlaying ? sectionAt(sorted, previewTime)?.id : undefined;
  const dancer = section && selectedPoint !== null ? section.points[selectedPoint] : undefined;
  const issue = useMemo(() => validateFormationPlan(draft, duration), [draft, duration]);
  const splitTime = roundTime(timelineTime);
  const sectionAtPlayhead = sectionAt(sorted, splitTime);
  const canSplitAt = (item: FormationSection | undefined | null, time: number) =>
    Boolean(item && !issue && !scrubbing && !previewPlaying && time > item.start && time < item.end);
  const splitSection = splitMenu && draft.find((item) => item.id === splitMenu.id);
  const canSplit = Boolean(splitMenu && canSplitAt(splitSection, splitMenu.time));
  const analyzedHighlightRanges = useMemo(() => highlights.flatMap((segment, index) => {
    if (segment.origin === "manual" || !Number.isFinite(segment.start) || !Number.isFinite(segment.end)) return [];
    const start = Math.max(0, segment.start);
    const end = duration > 0 ? Math.min(duration, segment.end) : segment.end;
    return end > start ? [{ index, start, end }] : [];
  }), [highlights, duration]);
  const { timelineEnd, timelineClips, laneCount } = useMemo(() => {
    let timelineEnd = analyzedHighlightRanges.reduce((end, range) => Math.max(end, range.end), Math.max(1, duration || currentTime));
    const laneEnds: number[] = [];
    const timelineClips = sorted.map((item) => {
      const start = Math.max(0, Number.isFinite(item.start) ? item.start : 0);
      const end = Number.isFinite(item.end) && item.end > start ? item.end : start + 1;
      const availableLane = laneEnds.findIndex((laneEnd) => laneEnd <= start);
      const lane = availableLane < 0 ? laneEnds.length : availableLane;
      laneEnds[lane] = end;
      timelineEnd = Math.max(timelineEnd, end);
      return { item, start, end, lane };
    });
    return { timelineEnd, timelineClips, laneCount: Math.max(1, laneEnds.length) };
  }, [sorted, duration, currentTime, analyzedHighlightRanges]);
  const sectionAtAddBoundary = sorted.find((item) => Math.abs(item.start - timelineTime) < .001);
  const addStart = sectionAtAddBoundary?.start ?? Math.max(0, timelineTime);
  const sectionToSplit = sectionAt(sorted, addStart);
  const nextSectionStart = sorted.find((item) => item.start > addStart)?.start ?? Infinity;
  const rippleSpace = duration > 0 ? duration - (sorted.at(-1)?.end ?? 0) : Infinity;
  const addEnd = sectionAtAddBoundary ? addStart + Math.min(8, rippleSpace)
    : sectionToSplit?.end ?? Math.min(addStart + 8, nextSectionStart, duration || Infinity);
  const canAddSection = !issue && !scrubbing && !previewPlaying && Number.isFinite(addStart) && addEnd > addStart;
  const tickStep = Math.max(Math.ceil(timelineEnd / 200 / 5) * 5, timelineScale <= 8 ? 20 : timelineScale <= 16 ? 10 : 5);
  const ticks = Array.from({ length: Math.ceil(timelineEnd / tickStep) }, (_, index) => index * tickStep);

  const leave = useCallback((destination: "origin" | "practice") => {
    if (exitPending.current) return;
    exitPending.current = true;
    onClose(destination);
  }, [onClose]);

  const requestExit = useCallback((destination: "origin" | "practice" = "origin") => {
    if (exitPending.current) return;
    if (!hasDraftChanges) {
      leave(destination);
      return;
    }
    setConfirmExit(destination);
    previewControls.current?.pause();
  }, [hasDraftChanges, leave]);

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  useEffect(() => () => {
    const frame = scrub.current?.frame;
    if (frame != null) cancelAnimationFrame(frame);
    const dragFrame = sectionDrag.current?.frame;
    if (dragFrame != null) cancelAnimationFrame(dragFrame);
  }, []);

  useEffect(() => {
    if (!confirmExit) return;
    const dialog = exitDialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, [confirmExit]);

  useEffect(() => {
    if (!confirmDelete) return;
    const dialog = deleteDialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, [confirmDelete]);

  useEffect(() => {
    if (!confirmImportOriginal) return;
    const dialog = importOriginalDialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, [confirmImportOriginal]);

  useEffect(() => {
    if (!isRenamingSection) return;
    const dialog = renameDialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, [isRenamingSection]);

  function closeSectionRename() {
    if (!renameSection) return;
    renameDialogRef.current?.close();
    renameSection.trigger.focus({ preventScroll: true });
    setRenameSection(null);
  }

  function closeMoreActions(restoreFocus = false) {
    const details = moreActionsRef.current;
    if (!details) return;
    details.open = false;
    if (restoreFocus) details.querySelector("summary")?.focus({ preventScroll: true });
  }

  useEffect(() => {
    const previous = previousPlayback.current;
    previousPlayback.current = playback;
    if (preferredId === null || !playback || !previous || previewPlaying || (!previous.playing && previous.time === playback.time)) return;

    const field = document.activeElement;
    if (field instanceof HTMLInputElement && dialogRef.current?.contains(field) &&
      (field.type === "text" || field.type === "number")) return;

    const at = sectionAt(sorted, previewTime);
    if (!previous.playing && sectionAt(sorted, previous.time)?.id === at?.id) return;
    if (at) setSelectedId(at.id);
    setPreviewGap(!at);
    setSelectedPoints([]);
  }, [playback, previewPlaying, previewTime, sorted, preferredId]);

  useEffect(() => {
    if (scrub.current) return;
    const viewport = timelineRef.current;
    const clip = viewport?.querySelector<HTMLElement>(playingId ? '[data-playing="true"]' : '[aria-pressed="true"]');
    if (!viewport || !clip) return;
    const outer = viewport.getBoundingClientRect();
    const inner = clip.getBoundingClientRect();
    if (inner.right <= outer.left || inner.left >= outer.right) viewport.scrollLeft += inner.left - outer.left - 8;
  }, [selectedId, playingId, timelineScale, timelineEnd]);

  useEffect(() => {
    if (!focusSelectedClip.current) return;
    focusSelectedClip.current = false;
    const next = dialogRef.current?.querySelector<HTMLButtonElement>(
      '.formation-studio__clip-button[aria-pressed="true"]',
    );
    (next ?? addSectionButtonRef.current)?.focus({ preventScroll: true });
  }, [selectedId]);

  function select(id: string | null | undefined) {
    setSelectedId(id);
    setPreviewGap(false);
    setSelectedPoints([]);
    setMemberNameEdit(null);
    drag.current = null;
    stageSelection.current = null;
    setSelectionBox(null);
  }

  function toggleTimelineSection(item: FormationSection, clientX?: number) {
    if (clientX !== undefined) {
      seekTimeline(Math.max(item.start, Math.min(roundTime(timeAtPointer(clientX)), Math.max(item.start, item.end - .001))), item.id);
      return;
    }
    if (item.id === selectedId) select(null);
    else seekTimeline(Number.isFinite(item.start) ? item.start : previewTime, item.id);
  }

  function seekTimeline(time: number, sectionId?: string) {
    if (!Number.isFinite(time)) return;
    const target = Math.max(0, Math.min(duration || timelineEnd, time));
    const id = sectionId ?? sectionAt(sorted, target)?.id;
    select(id);
    setPreviewGap(!id);
    setPlayback((current) => ({ time: target, playing: current?.playing ?? false, duration: current?.duration ?? 0, playable: current?.playable ?? false }));
    setSeekRequest({ time: target });
  }

  function timeAtPointer(clientX: number) {
    const bounds = trackRef.current?.getBoundingClientRect();
    if (!bounds?.width) return previewTime;
    const fraction = Math.max(0, Math.min(1, (clientX - bounds.left) / bounds.width));
    return fraction * timelineEnd;
  }

  function scrollTimelineAtEdge(clientX: number) {
    const viewport = timelineRef.current;
    if (!viewport) return false;
    const bounds = viewport.getBoundingClientRect();
    const direction = clientX < bounds.left + 28 ? -1 : clientX > bounds.right - 28 ? 1 : 0;
    if (!direction) return false;
    const before = viewport.scrollLeft;
    viewport.scrollLeft += direction * 12;
    return viewport.scrollLeft !== before;
  }

  function sectionDropTarget(id: string, clientX: number, offset: number) {
    const from = sorted.findIndex((item) => item.id === id);
    const item = sorted[from];
    if (!item) return null;
    const length = item.end - item.start;
    const desiredStart = timeAtPointer(clientX) - offset;
    const center = desiredStart + length / 2;
    const others = sorted.filter((other) => other.id !== id);
    const after = others.findIndex((other) => center < (other.start + other.end) / 2);
    const index = after === -1 ? others.length : after;
    if (index !== from) {
      const start = index < from ? sorted[index].start : sorted[index].end - length;
      return { id, index, start };
    }
    const min = others[index - 1]?.end ?? 0;
    const max = (others[index]?.start ?? (duration || timelineEnd)) - length;
    return { id, index, start: Math.max(min, Math.min(max, roundTime(desiredStart))) };
  }

  function moveTimelineSection(target: { id: string; index: number; start: number }) {
    if (issue || scrubbing) return;
    const from = sorted.findIndex((item) => item.id === target.id);
    const moved = sorted[from];
    if (!moved || target.index < 0 || target.index >= sorted.length) return;
    let next = [...sorted];
    if (from === target.index) {
      if (Math.abs(target.start - moved.start) < .001) return;
      const length = moved.end - moved.start;
      const end = Math.min(target.start + length, sorted[from + 1]?.start ?? (duration || timelineEnd));
      next[from] = { ...moved, start: target.start, end };
    } else {
      const first = Math.min(from, target.index);
      const last = Math.max(from, target.index);
      next.splice(from, 1);
      next.splice(target.index, 0, moved);
      // Keep durations and the existing gaps between slots when reordering.
      let start = sorted[first].start;
      next = next.map((item, index) => {
        if (index < first || index > last) return item;
        const end = index === last ? sorted[last].end : start + (item.end - item.start);
        const positioned = { ...item, start, end };
        if (index < last) start = end + (sorted[index + 1].start - sorted[index].end);
        return positioned;
      });
    }
    if (validateFormationPlan(next, duration)) return;
    previewControls.current?.pause();
    setDraft(next);
    focusSelectedClip.current = true;
    seekTimeline(next[target.index].start, moved.id);
  }

  function beginSectionDrag(event: PointerEvent<HTMLButtonElement>, item: FormationSection) {
    if (!event.isPrimary || event.button !== 0 || issue || scrubbing || sectionDrag.current) return;
    suppressSectionClick.current = false;
    sectionDrag.current = { id: item.id, pointerId: event.pointerId, originX: event.clientX,
      clientX: event.clientX, offset: timeAtPointer(event.clientX) - item.start, moved: false, frame: null };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function updateSectionDrag(event: PointerEvent<HTMLButtonElement>) {
    const active = sectionDrag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    active.clientX = event.clientX;
    if (!active.moved) {
      if (Math.abs(active.clientX - active.originX) < 5) return;
      active.moved = true;
      previewControls.current?.pause();
    }
    if (active.frame !== null) return;
    function updateDrop() {
      if (!active || sectionDrag.current !== active) return;
      active.frame = null;
      const scrolled = scrollTimelineAtEdge(active.clientX);
      setSectionDrop(sectionDropTarget(active.id, active.clientX, active.offset));
      if (scrolled) active.frame = requestAnimationFrame(updateDrop);
    }
    active.frame = requestAnimationFrame(updateDrop);
  }

  function finishSectionDrag(event: PointerEvent<HTMLButtonElement>, commit: boolean) {
    const active = sectionDrag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    sectionDrag.current = null;
    if (active.frame !== null) cancelAnimationFrame(active.frame);
    if (!active.moved) return;
    suppressSectionClick.current = commit;
    setSectionDrop(null);
    const target = commit ? sectionDropTarget(active.id, event.clientX, active.offset) : null;
    if (target) moveTimelineSection(target);
  }

  function beginScrub(event: PointerEvent<HTMLElement>) {
    if (!event.isPrimary || event.button !== 0 || scrub.current) return;
    previewControls.current?.pause();
    scrub.current = { pointerId: event.pointerId, clientX: event.clientX, frame: null };
    event.currentTarget.setPointerCapture(event.pointerId);
    setScrubTime(timeAtPointer(event.clientX));
  }

  function moveScrub(event: PointerEvent<HTMLElement>) {
    const active = scrub.current;
    if (!active || active.pointerId !== event.pointerId) return;
    active.clientX = event.clientX;
    if (active.frame !== null) return;
    function updateScrub() {
      if (!active || scrub.current !== active) return;
      active.frame = null;
      const scrolled = scrollTimelineAtEdge(active.clientX);
      setScrubTime(timeAtPointer(active.clientX));
      if (scrolled) active.frame = requestAnimationFrame(updateScrub);
    }
    active.frame = requestAnimationFrame(updateScrub);
  }

  function finishScrub(event: PointerEvent<HTMLElement>, commit = false) {
    const active = scrub.current;
    if (!active || active.pointerId !== event.pointerId) return;
    if (active.frame !== null) cancelAnimationFrame(active.frame);
    scrub.current = null;
    if (commit) seekTimeline(roundTime(timeAtPointer(event.clientX)));
    setScrubTime(null);
  }

  const scrubHandlers = {
    onPointerMove: moveScrub,
    onPointerUp: (event: PointerEvent<HTMLElement>) => finishScrub(event, true),
    onPointerCancel: finishScrub,
    onLostPointerCapture: finishScrub,
  };

  function setDraft(update: FormationSection[] | ((items: FormationSection[]) => FormationSection[]), group?: number) {
    setHistory((current) => {
      const next = typeof update === "function" ? update(current.draft) : update;
      const merged = group !== undefined && group === current.group;
      return {
        draft: next,
        past: merged ? current.past : [...current.past, current.draft].slice(-HISTORY_LIMIT),
        future: [],
        group,
      };
    });
  }

  function finishTitleEdit(commit: boolean, restoreFocus = false) {
    if (titleEdit === null) return;
    const name = titleEdit.trim();
    if (commit && name) {
      const nextName = name === defaultProjectName ? undefined : name;
      setDraftProjectName(nextName);
      onProjectNameChange(nextName);
    }
    setTitleEdit(null);
    if (restoreFocus) requestAnimationFrame(() => titleButtonRef.current?.focus({ preventScroll: true }));
  }

  function resetToAutomaticPlan() {
    if (!hasAutomaticPlanChanges || scrubbing) return;
    previewControls.current?.pause();
    inputGroup.current = undefined;
    trim.current = null;
    setSplitMenu(null);
    setDraft(automaticPlan);
    select((sectionAt(automaticPlan, previewTime) ?? automaticPlan[0])?.id);
  }

  function importOriginal() {
    if (!hasAutomaticPlanChanges || scrubbing) return;
    if (draft.length) setConfirmImportOriginal(true);
    else resetToAutomaticPlan();
  }

  function startFromScratch() {
    if (!draft.length || scrubbing) return;
    inputGroup.current = undefined;
    trim.current = null;
    setSplitMenu(null);
    setDraft([]);
    select(undefined);
  }

  function travelHistory(redo: boolean) {
    drag.current = null;
    trim.current = null;
    stageSelection.current = null;
    setSelectionBox(null);
    inputGroup.current = undefined;
    setSelectedPoints([]);
    setHistory((current) => {
      if (redo) {
        const next = current.future[0];
        return next ? { past: [...current.past, current.draft], draft: next, future: current.future.slice(1) } : current;
      }
      const previous = current.past.at(-1);
      return previous ? { past: current.past.slice(0, -1), draft: previous, future: [current.draft, ...current.future] } : current;
    });
  }

  function textEditGroup() {
    inputGroup.current ??= ++nextGroup.current;
    return inputGroup.current;
  }

  function changeSection(patch: Partial<FormationSection>, group?: number) {
    setDraft((items) => items.map((item) => item.id === selectedId ? { ...item, ...patch } : item), group);
  }

  function removeSelectedPoints() {
    if (!section || stageSection?.id !== section.id || previewPlaying || scrubbing || !selectedPoints.length) return;
    const selected = new Set(selectedPoints);
    changeSection({ points: section.points.filter((_, index) => !selected.has(index)) });
    setSelectedPoints([]);
    stageRef.current?.focus({ preventScroll: true });
  }

  function setTrim(edge: "start" | "end", value: number, group?: number) {
    if (!section) return;
    const index = sorted.indexOf(section);
    const minLength = Math.min(.1, section.end - section.start);
    const min = edge === "start" ? sorted[index - 1]?.end ?? 0 : section.start + minLength;
    const max = edge === "start" ? section.end - minLength : sorted[index + 1]?.start ?? (duration || timelineEnd);
    const next = Math.max(min, Math.min(max, value));
    if (next !== section[edge]) changeSection({ [edge]: next }, group);
  }

  function beginMemberNameEdit(index: number) {
    const point = section?.points[index];
    if (!section || !point || stageSection?.id !== section.id || previewPlaying || scrubbing) return;
    setSelectedPoints([index]);
    setMemberNameEdit({ sectionId: section.id, index, name: point.name ?? "" });
  }

  function finishMemberNameEdit(commit: boolean) {
    if (!memberNameEdit) return;
    setMemberNameEdit(null);
    const { sectionId, index } = memberNameEdit;
    const point = section?.id === sectionId ? section.points[index] : undefined;
    const name = memberNameEdit.name.trim();
    if (!commit || !point || name === (point.name ?? "")) return;
    const trackId = point.track_id;
    const sharedName = typeof trackId === "number" && Number.isInteger(trackId) && trackId >= 0;
    setDraft((items) => items.map((item) => !sharedName && item.id !== sectionId ? item : {
      ...item,
      points: item.points.map((member, position) =>
        (item.id === sectionId && position === index) || (sharedName && member.track_id === trackId)
          ? { ...member, name } : member),
    }));
  }

  function stagePosition(event: PointerEvent<HTMLElement>): StagePosition | undefined {
    const bounds = stageRef.current?.getBoundingClientRect();
    if (!bounds?.width || !bounds.height) return;
    return { x: (event.clientX - bounds.left) / bounds.width, y: (event.clientY - bounds.top) / bounds.height };
  }

  function selectOnStage(event: PointerEvent<HTMLDivElement>, finish = false) {
    const active = stageSelection.current;
    const point = stagePosition(event);
    if (!active || active.pointerId !== event.pointerId || !point) return;
    const box = stageBox(active.origin, point);
    if (!finish) {
      setSelectionBox(box);
      return;
    }
    setSelectedPoints(section?.points.flatMap(({ x, y }, index) =>
      x >= box.left && x <= box.right && y >= box.top && y <= box.bottom ? [index] : [],
    ) ?? []);
    stageSelection.current = null;
    setSelectionBox(null);
  }

  function selectedPositions(index: number) {
    return new Map(section?.points.flatMap((point, position) =>
      (selectedPoints.includes(index) ? selectedPoints.includes(position) : position === index)
        ? [[position, { x: point.x, y: point.y }] as const] : [],
    ));
  }

  function translateStagePoints(points: Map<number, StagePosition>, dx: number, dy: number, group?: number) {
    const positions = [...points.values()];
    if (!positions.length) return;
    const limit = (axis: keyof StagePosition, delta: number) => {
      const coordinates = positions.map((point) => point[axis]);
      const min = Math.min(...coordinates);
      const max = Math.max(...coordinates);
      return Math.max(Math.min(0, .04 - min), Math.min(Math.max(0, .96 - max), delta));
    };
    const x = limit("x", dx);
    const y = limit("y", dy);
    if (!section?.points.some((point, index) => {
      const start = points.get(index);
      return start && (point.x !== start.x + x || point.y !== start.y + y);
    })) return;
    changeSection({
      points: section.points.map((point, index) => {
        const start = points.get(index);
        return start ? { ...point, x: start.x + x, y: start.y + y } : point;
      }),
    }, group);
  }

  function movePoint(event: PointerEvent<HTMLButtonElement>) {
    const active = drag.current;
    const position = stagePosition(event);
    if (!active || active.pointerId !== event.pointerId || !position || previewPlaying || scrubbing) return;
    translateStagePoints(active.points, position.x - active.origin.x, position.y - active.origin.y, active.group);
  }

  /** สลับว่าคนนี้อยู่บนเวทีหรือนอกเวทีในช่วงนี้ (นอกเวที = จุดสีเทา) */
  function toggleAbsent(index: number) {
    if (!section) return;
    changeSection({ points: section.points.map((point, i) => {
      if (i !== index) return point;
      if (!point.absent) return { ...point, absent: true };
      const { absent: _absent, ...rest } = point;
      return rest;
    }) });
  }

  function addPoint() {
    if (!section) return;
    const color = section.points.reduce((highest, point) => Math.max(highest, point.color), -1) + 1;
    const x = .14 + .12 * (color % 7);
    const y = .2 + .15 * (Math.floor(color / 7) % 5);
    changeSection({ points: [...section.points, { x, y, color }] });
    setSelectedPoints([section.points.length]);
  }

  function swapRangeOptions() {
    if (!section || selectedPoints.length !== 2) return [];
    const ids = selectedPoints.map((index) => section.points[index]?.track_id);
    const options = [section];
    if (ids.some((id) => id === undefined || id < 0) || ids[0] === ids[1]) return options;
    for (const next of sorted.slice(sorted.indexOf(section) + 1)) {
      if (!ids.every((id) => next.points.filter((point) => point.track_id === id).length === 1)) break;
      options.push(next);
    }
    return options;
  }

  function swapSelectedPositions() {
    if (!section || stageSection?.id !== section.id || previewPlaying || scrubbing || selectedPoints.length !== 2) return;
    const [first, second] = selectedPoints;
    const a = section.points[first];
    const b = section.points[second];
    if (!a || !b) return;
    const options = swapRangeOptions();
    const end = options.findIndex((item) => item.id === swapEndRef.current?.value);
    const affected = new Set(options.slice(0, Math.max(0, end) + 1).map((item) => item.id));
    setDraft((items) => items.map((item) => {
      if (!affected.has(item.id)) return item;
      const left = item.id === section.id ? a : item.points.find((point) => point.track_id === a.track_id);
      const right = item.id === section.id ? b : item.points.find((point) => point.track_id === b.track_id);
      if (!left || !right) return item;
      return { ...item, points: item.points.map((point) => {
        const position = point === left ? right : point === right ? left : null;
        return position ? { ...point, x: position.x, y: position.y } : point;
      }) };
    }));
    setSelectedPoints([]);
  }

  function addSection() {
    if (!canAddSection) return;
    const previousSection = sorted.findLast((item) => item.end <= addStart);
    const next = {
      id: crypto.randomUUID(), start: addStart, end: addEnd,
      name: `${tr("Formation", "ฟอร์เมชัน")} ${draft.length + 1}`,
      points: sectionToSplit?.points ?? previousSection?.points ?? [],
    };
    setDraft(sectionAtAddBoundary ? rippleInsertFormationSection(draft, next) : insertFormationSection(draft, next));
    setPasteOutOfBounds(false);
    seekTimeline(addStart, next.id);
  }

  function pasteSection() {
    const copied = copiedSection.current;
    if (!copied || scrubbing || issue) return;
    const anchor = section ?? sectionAt(sorted, previewTime);
    const start = anchor?.end ?? Math.max(0, roundTime(previewTime));
    const length = copied.end - copied.start;
    if (length <= 0) return;
    const next = { ...copied, id: crypto.randomUUID(), start, end: start + length };
    const pasted = rippleInsertFormationSection(draft, next);
    if (validateFormationPlan(pasted, duration)) {
      setPasteOutOfBounds(true);
      return;
    }
    setPasteOutOfBounds(false);
    previewControls.current?.pause();
    setDraft(pasted);
    focusSelectedClip.current = true;
    seekTimeline(start, next.id);
  }

  function deleteSection(target = section) {
    if (!target || scrubbing) return;
    const index = sorted.indexOf(target);
    if (index === -1) return;
    previewControls.current?.pause();
    focusSelectedClip.current = Boolean(splitMenu || document.activeElement?.closest(".formation-studio__clip"));
    trim.current = null;
    setSplitMenu(null);
    setPasteOutOfBounds(false);
    setDraft((items) => items.filter((item) => item.id !== target.id));
    const remaining = sorted[index + 1] ?? sorted[index - 1];
    if (remaining) seekTimeline(remaining.start, remaining.id);
    else select(null);
  }

  function openSplitMenu(item: FormationSection, trigger: HTMLButtonElement, pointer?: { x: number; y: number }) {
    const bounds = trigger.getBoundingClientRect();
    setSplitMenu({
      id: item.id, time: roundTime(timelineTime), trigger,
      x: pointer?.x ?? bounds.left, y: pointer?.y ?? bounds.bottom,
    });
  }

  function splitFormation(item: FormationSection | undefined | null, time: number) {
    if (!item || !canSplitAt(item, time)) return;
    const next = {
      ...item,
      id: crypto.randomUUID(),
      name: `${item.name || tr("Formation", "ฟอร์เมชัน")} ${tr("(split)", "(ส่วนที่แบ่ง)")}`,
      start: time,
    };
    setDraft((items) => items.flatMap((section) => section.id === item.id ? [{ ...section, end: time }, next] : [section]));
    focusSelectedClip.current = Boolean(splitMenu);
    setSplitMenu(null);
    seekTimeline(time, next.id);
  }

  function useHighlight(segment: AutoSegment, index: number) {
    const start = Math.max(0, segment.start);
    const end = duration > 0 ? Math.min(duration, segment.end) : segment.end;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return;
    const original = sectionAt(automaticPlan, start) ?? automaticPlan.find((item) => item.start >= start && item.start < end);
    const points = original?.points ?? sectionAt(draft, start)?.points ?? section?.points ?? [];
    const next = { id: crypto.randomUUID(), start, end, points, name: `${tr("Highlight", "ไฮไลท์")} ${index + 1}` };
    previewControls.current?.pause();
    setDraft(insertFormationSection(draft, next));
    seekTimeline(start, next.id);
  }

  function save() {
    if (issue || exitPending.current) return;
    const plan = sorted.map((item, index) => ({
      ...item, name: item.name.trim() || `${tr("Formation", "ฟอร์เมชัน")} ${index + 1}`,
    }));
    try {
      onSave(plan, draftProjectName);
    } catch {
      setStorageError(true);
      return;
    }
    leave(confirmExit ?? "origin");
  }

  function togglePreviewPlayback() {
    if (!playback?.playable) return;
    if (previewPlaying) previewControls.current?.pause();
    else previewControls.current?.play(previewTime);
  }

  return (
    <dialog ref={dialogRef} className="formation-studio" aria-labelledby="formation-studio-title"
      onPointerDownCapture={(event) => {
        if (splitMenu && event.target instanceof Node && !splitMenuRef.current?.contains(event.target)) setSplitMenu(null);
      }}
      onScrollCapture={() => { if (splitMenu) setSplitMenu(null); }}
      onBlur={(event) => { if (event.target instanceof HTMLInputElement) inputGroup.current = undefined; }}
      onKeyDown={(event) => {
        if (confirmExit || confirmDelete || confirmImportOriginal || renameSection || event.defaultPrevented || event.altKey || event.nativeEvent.isComposing) return;
        if (splitMenu && event.key === "Escape") {
          event.preventDefault();
          setSplitMenu(null);
          splitMenu.trigger.focus({ preventScroll: true });
          return;
        }
        const command = event.ctrlKey || event.metaKey;
        const key = event.key.toLowerCase();
        const undoKey = event.code === "KeyZ" || key === "z" || key === "ผ";
        const redoKey = event.code === "KeyY" || key === "y" || key === "ั";
        if (command && (undoKey || redoKey)) {
          // Keep native text undo while editing an inline name before it is committed.
          if (event.target instanceof HTMLElement && event.target.matches(".formation-studio__title-input, .formation-studio__member-name-input")) return;
          event.preventDefault();
          if (splitMenu) {
            setSplitMenu(null);
            splitMenu.trigger.focus({ preventScroll: true });
          }
          const redo = redoKey || event.shiftKey;
          if (redo ? future.length > 0 : past.length > 0) travelHistory(redo);
          return;
        }
        const deleteKey = event.key === "Delete" || event.key === "Backspace";
        if (splitMenu && event.target instanceof Node && splitMenuRef.current?.contains(event.target) && !deleteKey) return;
        if ((event.key === "ArrowLeft" || event.key === "ArrowRight") &&
            !event.ctrlKey && !event.metaKey && !event.shiftKey) {
          const target = event.target;
          if (scrubbing || (target instanceof HTMLElement &&
              (target.closest("input, textarea, select") || target.isContentEditable))) return;
          event.preventDefault();
          seekTimeline(roundTime(previewTime + (event.key === "ArrowLeft" ? -5 : 5)));
          return;
        }
        const space = event.code === "Space" || event.key === " ";
        if ((space || deleteKey) && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
          const target = event.target;
          if (target instanceof HTMLElement && (target.closest("input, textarea, select") || target.isContentEditable)) return;
          if (space) {
            if (target instanceof HTMLElement && target.closest("summary, button:not(.formation-studio__clip-button):not([aria-keyshortcuts='Space'])")) return;
            event.preventDefault();
            if (!event.repeat) togglePreviewPlayback();
          } else if (!event.repeat && !scrubbing) {
            const focusedId = target instanceof HTMLElement ? target.closest<HTMLElement>("[data-section-id]")?.dataset.sectionId : undefined;
            const focusedSection = focusedId ? sorted.find((item) => item.id === focusedId) : undefined;
            const stageFocused = target instanceof Node && stageRef.current?.contains(target);
            if (!splitSection && !focusedSection && (stageFocused || selectedPoints.length)) {
              event.preventDefault();
              removeSelectedPoints();
              return;
            }
            const toDelete = splitSection || focusedSection || section;
            if (!toDelete) return;
            event.preventDefault();
            deleteSection(toDelete);
          }
          return;
        }
        if (!(event.ctrlKey || event.metaKey)) return;
        // The key value changes with the keyboard layout, but the physical code does not.
        const code = event.code || event.nativeEvent.code;
        const copyKey = code === "KeyC" || key === "c" || key === "แ";
        const pasteKey = code === "KeyV" || key === "v" || key === "อ";
        if ((copyKey || pasteKey) && !event.shiftKey && !event.repeat) {
          const target = event.target;
          if (target instanceof HTMLElement && (target.closest("input, textarea, select") || target.isContentEditable)) return;
          if (copyKey && section && !scrubbing && !issue) {
            event.preventDefault();
            copiedSection.current = section;
          } else if (pasteKey && copiedSection.current) {
            event.preventDefault();
            pasteSection();
          }
          return;
        }
      }}
      onCancel={(event) => { event.preventDefault(); requestExit(); }}>
      <header className="formation-studio__header">
        <button className="formation-studio__back" type="button" onClick={() => requestExit()}
          aria-label={enteredFromClip ? tr("Back to clip", "กลับหน้าคลิป") : tr("My Projects", "โปรเจกต์ของฉัน")}>
          <span aria-hidden="true">←</span>
        </button>
        <div className="formation-studio__title">
          <p>Formation Studio</p>
          <h1 id="formation-studio-title">
            {titleEdit !== null ? <input className="formation-studio__title-input" autoFocus maxLength={180}
              aria-label={tr("Project name", "ชื่อโปรเจกต์")} value={titleEdit}
              onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => setTitleEdit(event.target.value)}
              onBlur={() => finishTitleEdit(true)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
                event.preventDefault();
                event.stopPropagation();
                finishTitleEdit(event.key === "Enter", true);
              }} />
              : <button ref={titleButtonRef}
                className="formation-studio__title-button" type="button"
                title={tr("Click to rename this project", "คลิกเพื่อเปลี่ยนชื่อโปรเจกต์")}
                onClick={() => setTitleEdit(heading)}>
                {heading}
              </button>}
          </h1>
        </div>
        <div className="formation-studio__actions">
          <details className="formation-studio__more" ref={moreActionsRef}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) closeMoreActions();
            }}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || !event.currentTarget.open) return;
              event.preventDefault();
              event.stopPropagation();
              closeMoreActions(true);
            }}>
            <summary aria-label={tr("More project actions", "คำสั่งโปรเจกต์เพิ่มเติม")} title={tr("More project actions", "คำสั่งโปรเจกต์เพิ่มเติม")}>
              <span aria-hidden="true">⋯</span>
            </summary>
            <div className="formation-studio__more-panel">
              <button type="button" disabled={!draft.length || scrubbing} onClick={() => { closeMoreActions(true); startFromScratch(); }}>
                {tr("Start from scratch", "เริ่มจากแผนว่าง")}
              </button>
              {onToggleRandomDance ? <button type="button" aria-pressed={Boolean(randomDance)} onClick={() => { closeMoreActions(true); onToggleRandomDance(); }}>
                {randomDance ? tr("★ Used in Random Dance · stop", "★ ใช้ใน Random Dance อยู่ · เลิกใช้") : tr("☆ Use in Random Dance", "☆ ใช้ใน Random Dance")}
              </button> : <button type="button" disabled title={tr("Save the project first", "บันทึกโปรเจกต์ก่อน")}>
                {tr("☆ Use in Random Dance (save first)", "☆ ใช้ใน Random Dance (บันทึกก่อน)")}
              </button>}
              {onProposeOriginal && <button type="button" onClick={() => { closeMoreActions(true); previewControls.current?.pause(); onProposeOriginal(); }}>
                {isAdmin ? tr("Use as Original (admin)…", "ใช้เป็น Original (admin)…") : tr("Propose as Original…", "เสนอให้เป็น Original…")}
              </button>}
              {onDeleteProject && <button className="formation-studio__delete-link" type="button" onClick={() => {
                closeMoreActions(true);
                previewControls.current?.pause();
                setDeleteError(false);
                setConfirmDelete(true);
              }}>{tr("Delete project", "ลบโปรเจกต์")}</button>}
            </div>
          </details>
          <button type="button" className="formation-studio__primary" disabled={Boolean(issue)} onClick={save}>{projectSaveLabel}</button>
        </div>
      </header>
      <div className="formation-studio__content">
        {(issue || storageError) && <p className="formation-studio__error" role="alert">
          {issue === "range" ? tr("Enter an end time after the start and within the video.", "เวลาจบต้องอยู่หลังเวลาเริ่มและอยู่ภายในคลิป")
            : issue === "overlap" ? tr("Adjust the times so sections do not overlap.", "ปรับเวลาให้แต่ละช่วงไม่ทับกัน")
              : tr("Could not save the plan to this browser.", "บันทึกแผนลงเบราว์เซอร์นี้ไม่สำเร็จ")}
        </p>}
        <div className="formation-studio__workspace">
          <section className="formation-studio__panel formation-studio__reference" aria-labelledby="studio-reference">
            <h2 id="studio-reference">{tr("Reference", "คลิปอ้างอิง")}</h2>
            <div className="formation-studio__reference-toggles">
              <button type="button" aria-pressed={showClip} aria-controls="studio-reference-clip" onClick={() => setShowClip((visible) => !visible)}>
                {tr("Clip", "คลิป")}
              </button>
              <button type="button" aria-pressed={showOriginal} aria-controls="studio-reference-formation" onClick={() => setShowOriginal((visible) => !visible)}>
                Original
              </button>
            </div>
            {!enteredFromClip && <button className="formation-studio__reference-back" type="button" onClick={() => requestExit("practice")}>
              <span aria-hidden="true">←</span> {tr("Back to clip", "กลับไปหน้าคลิป")}
            </button>}
            <div id="studio-reference-clip" hidden={!showClip}>
              <FormationVideoPreview ref={previewControls} videoId={videoId} initialTime={currentTime} initialVolume={volume} seekRequest={seekRequest} language={language} onPlayback={setPlayback} />
            </div>
            {videoTitle && <p className="formation-studio__reference-title" title={videoTitle}>{videoTitle}</p>}
            <div id="studio-reference-formation" hidden={!showOriginal} className="formation-studio__original">
              <h3>{tr("Original formation", "ฟอร์เมชันต้นฉบับ")}</h3>
              {referenceSection?.points.length ? <MiniMap points={referenceSection.points} /> :
                <p className="formation-studio__hint">{tr("No analyzed formation at this time", "ช่วงนี้ยังไม่มีผลวิเคราะห์ฟอร์เมชัน")}</p>}
              <p className="formation-studio__audience">{tr("Front / Audience", "หน้าเวที / ผู้ชม")}</p>
            </div>
          </section>
          <section className="formation-studio__stage-workspace" aria-labelledby="studio-stage-label">
            <div className="formation-studio__stage-card">
              <h2 id="studio-stage-label">{tr("2D stage · Top view", "เวที 2D · มุมมองด้านบน")}</h2>
              <div ref={stageRef} className="formation-studio__stage" tabIndex={-1} data-crowded={(stageSection?.points.length ?? 0) > 10}
                data-editable={Boolean(section && !previewPlaying && !scrubbing)}
                onPointerDown={(event) => {
                  if (event.target !== event.currentTarget || !section || previewPlaying || scrubbing ||
                    !event.isPrimary || event.button !== 0) return;
                  const origin = stagePosition(event);
                  if (!origin) return;
                  event.currentTarget.focus({ preventScroll: true });
                  stageSelection.current = { pointerId: event.pointerId, origin };
                  event.currentTarget.setPointerCapture(event.pointerId);
                  setSelectionBox(stageBox(origin, origin));
                }}
                onPointerMove={selectOnStage}
                onPointerUp={(event) => selectOnStage(event, true)}
                onLostPointerCapture={(event) => {
                  if (stageSelection.current?.pointerId !== event.pointerId) return;
                  stageSelection.current = null;
                  setSelectionBox(null);
                }}>
                {selectionBox && <span className="formation-studio__selection" aria-hidden="true"
                  style={{ left: `${selectionBox.left * 100}%`, top: `${selectionBox.top * 100}%`,
                    width: `${(selectionBox.right - selectionBox.left) * 100}%`, height: `${(selectionBox.bottom - selectionBox.top) * 100}%` }} />}
                {stageSection?.points.map((point, index) => (
                  <button key={index} type="button" className="formation-studio__dot" disabled={!section || previewPlaying || scrubbing} aria-pressed={!previewPlaying && !scrubbing && selectedPoints.includes(index)}
                    aria-label={point.name || tr(`Dancer ${index + 1}`, `นักเต้น ${index + 1}`)}
                    title={point.absent ? `${point.name || tr(`Dancer ${index + 1}`, `นักเต้น ${index + 1}`)}${tr(" (off stage)", " (อยู่นอกเวที)")}` : point.name || undefined}
                    data-absent={point.absent ? "true" : undefined}
                    style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%`, backgroundColor: pointColor(point) }}
                    onClick={(event) => {
                      if (event.detail !== 0) return;
                      setSelectedPoints((current) => !event.shiftKey ? [index]
                        : current.includes(index) ? current.filter((point) => point !== index) : [...current, index]);
                    }}
                    onPointerDown={(event) => {
                      if (!event.isPrimary || event.button !== 0) return;
                      if (event.shiftKey) {
                        setSelectedPoints((current) => current.includes(index)
                          ? current.filter((point) => point !== index) : [...current, index]);
                        return;
                      }
                      const origin = stagePosition(event);
                      if (!origin) return;
                      const points = selectedPositions(index);
                      setSelectedPoints([...points.keys()]);
                      drag.current = { pointerId: event.pointerId, group: ++nextGroup.current, origin, points };
                      event.currentTarget.setPointerCapture(event.pointerId);
                    }}
                    onPointerMove={movePoint}
                    onLostPointerCapture={() => { drag.current = null; }}
                    onKeyDown={(event) => {
                      const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
                      if (!delta) return;
                      event.preventDefault();
                      translateStagePoints(selectedPositions(index), delta[0] * .01, delta[1] * .01);
                    }}>
                    {index + 1}
                    {point.name?.trim() && <span className="formation-studio__dancer-label" aria-hidden="true"
                      data-side={point.x < .16 ? "right" : point.x > .84 ? "left" : "center"}
                      data-above={point.y > .8}>{point.name.trim()}</span>}
                  </button>
                ))}
                {!stageSection && !previewPlaying && <p>{previewGap || scrubbing
                  ? tr("No formation at this time", "ช่วงนี้ไม่มีฟอร์เมชัน")
                  : tr("Add or select a section", "เพิ่มหรือเลือกช่วงฟอร์เมชัน")}</p>}
              </div>
              <p className="formation-studio__audience">{tr("Front / Audience", "หน้าเวที / ผู้ชม")}</p>
            </div>
          </section>
          <section className="formation-studio__panel formation-studio__inspector" aria-labelledby="studio-inspector">
            <h2 id="studio-inspector">{tr("Edit formation", "แก้ไขฟอร์เมชัน")}</h2>
            <div className="formation-studio__inspector-switch">
              <button type="button" aria-pressed={inspectorView === "members"} onClick={() => setInspectorView("members")}>{tr("Members", "สมาชิก")}</button>
              <button type="button" aria-pressed={inspectorView === "templates"} onClick={() => setInspectorView("templates")}>{tr("Templates", "แบบแนะนำ")}</button>
            </div>
            <div className="formation-studio__inspector-scroll" tabIndex={0} role="region"
              aria-label={tr("Formation tools", "เครื่องมือฟอร์เมชัน")}>
            <div hidden={inspectorView !== "members"} className="formation-studio__members">
              <p className="formation-studio__hint">{tr(`${stageSection?.points.length ?? 0} dancers`, `${stageSection?.points.length ?? 0} คน`)}</p>
              {Boolean(stageSection?.points.length) && <ul className="formation-studio__member-list">
                {stageSection?.points.map((point, index) => {
                  const label = point.name?.trim() || tr(`Dancer ${index + 1}`, `นักเต้น ${index + 1}`);
                  const color = <span className="formation-studio__member-color" style={{ backgroundColor: pointColor(point) }} aria-hidden="true" />;
                  const editing = !previewPlaying && !scrubbing && memberNameEdit?.sectionId === stageSection.id && memberNameEdit.index === index;
                  return <li key={index}>
                    {editing ? <div className="formation-studio__member-name-edit">
                      {color}
                      <input className="formation-studio__member-name-input" autoFocus value={memberNameEdit.name}
                        aria-label={tr(`Rename ${label}`, `เปลี่ยนชื่อ ${label}`)} placeholder={label}
                        onFocus={(event) => event.currentTarget.select()}
                        onChange={(event) => setMemberNameEdit({ ...memberNameEdit, name: event.target.value })}
                        onBlur={() => finishMemberNameEdit(true)}
                        onKeyDown={(event) => {
                          if (event.nativeEvent.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
                          event.preventDefault();
                          event.stopPropagation();
                          const row = event.currentTarget.closest("li");
                          finishMemberNameEdit(event.key === "Enter");
                          requestAnimationFrame(() => row?.querySelector("button")?.focus({ preventScroll: true }));
                        }} />
                    </div> : <button type="button" aria-pressed={!previewPlaying && !scrubbing && selectedPoints.includes(index)}
                      disabled={!section || previewPlaying || scrubbing}
                      title={tr("Click to rename · Shift-click to select", "คลิกเพื่อเปลี่ยนชื่อ · กด Shift แล้วคลิกเพื่อเลือก")}
                      onClick={(event) => {
                        if (!event.shiftKey) beginMemberNameEdit(index);
                        else setSelectedPoints((current) => current.includes(index) ? current.filter((active) => active !== index) : [...current, index]);
                      }}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        beginMemberNameEdit(index);
                      }}>
                      {color}<span>{label}</span>
                    </button>}
                    {section && stageSection?.id === section.id && !previewPlaying && !scrubbing &&
                      <button type="button" className="formation-studio__member-absent" aria-pressed={Boolean(point.absent)}
                        title={tr("Grey dot = this dancer is off stage in this section", "จุดสีเทา = คนนี้อยู่นอกเวทีในช่วงนี้")}
                        onClick={() => toggleAbsent(index)}>{point.absent ? tr("Off stage", "นอกเวที") : tr("On stage", "บนเวที")}</button>}
                  </li>;
                })}
              </ul>}
              <div className="formation-studio__actions">
                <button type="button" disabled={!section || !stageSection || previewPlaying || scrubbing} onClick={addPoint}>{tr("+ Add dancer", "+ เพิ่มจุด")}</button>
                {!previewPlaying && !scrubbing && selectedPoints.length > 1 &&
                  <span className="formation-studio__hint" role="status">{tr(`${selectedPoints.length} selected`, `เลือก ${selectedPoints.length} จุด`)}</span>}
                {!previewPlaying && !scrubbing && section && stageSection?.id === section.id && selectedPoints.length === 2 && <>
                  <label>{tr("Swap through ", "สลับจนถึง ")}
                    <select key={JSON.stringify([section.id, ...selectedPoints])} ref={swapEndRef} defaultValue={section.id}>
                      {swapRangeOptions().map((item) => <option key={item.id} value={item.id}>
                        {item.id === section.id ? tr("This section only", "เฉพาะช่วงนี้") : `${item.name} · ${timestamp(item.start)} – ${timestamp(item.end)}`}
                      </option>)}
                    </select>
                  </label>
                  <button type="button" onClick={swapSelectedPositions}>{tr("Swap positions", "สลับตำแหน่งสองจุด")}</button>
                </>}
                {!previewPlaying && section && dancer && selectedPoint !== null &&
                  <button type="button" onClick={removeSelectedPoints}>{tr("Remove dancer", "ลบจุด")}</button>
                }
              </div>
            </div>
            <div hidden={inspectorView !== "templates"} className="formation-studio__members">
              <div className="formation-studio__heading">
                <h3>{tr("Team size", "จำนวนคน")}</h3>
                <select aria-label={tr("Preset team size", "จำนวนคนในแบบแนะนำ")} value={memberCount} onChange={(event) => setMemberCount(Number(event.target.value))}>
                  {FORMATION_TEAM_SIZES.map((size) => <option key={size} value={size}>{size} {tr("people", "คน")}</option>)}
                </select>
              </div>
              <div className="formation-studio__presets">
                {FORMATION_PRESETS.filter(({ min, max }) => memberCount >= min && memberCount <= max).map(({ name, thai }) => {
                  const points = presetFormation(name, memberCount);
                  return <button key={name} type="button" disabled={!section} onClick={() => {
                    changeSection({ points: points.map((point, position) => ({ ...section?.points[position], x: point.x, y: point.y, color: section?.points[position]?.color ?? point.color })) });
                    setSelectedPoints([]);
                  }}>
                    <MiniMap points={points} />
                    <span>{tr(name, thai)}</span>
                  </button>;
                })}
              </div>
            </div>
            {section && <details className="formation-studio__settings">
              <summary>{tr("Formation settings", "ตั้งค่าฟอร์เมชัน")}</summary>
              <div className="formation-studio__fields">
                <label>{tr("Formation name", "ชื่อฟอร์เมชัน")}<input value={section.name} onChange={(event) => changeSection({ name: event.target.value }, textEditGroup())} /></label>
                {sorted.length > 1 && <label>{tr("Copy positions from another section", "คัดลอกตำแหน่งจากช่วงอื่น")}
                  <select value="" onChange={(event) => {
                    const source = draft.find((item) => item.id === event.target.value);
                    if (source) changeSection({ points: source.points });
                    setSelectedPoints([]);
                  }}>
                    <option value="" disabled>{tr("Choose a section", "เลือกช่วง")}</option>
                    {sorted.filter((item) => item.id !== section.id).map((item) => <option key={item.id} value={item.id}>{item.name} · {timestamp(item.start)}</option>)}
                  </select>
                </label>}
                <div className="formation-studio__times">
                  <label>{tr("Start (s)", "เริ่ม (วิ)")}<input type="number" min="0" step="any" value={Number.isFinite(section.start) ? section.start : ""}
                    onChange={(event) => changeSection({ start: event.target.valueAsNumber }, textEditGroup())} /></label>
                  <label>{tr("End (s)", "จบ (วิ)")}<input type="number" min="0" step="any" value={Number.isFinite(section.end) ? section.end : ""}
                    onChange={(event) => changeSection({ end: event.target.valueAsNumber }, textEditGroup())} /></label>
                </div>
                <div className="formation-studio__heading">
                  <small>{tr("Duration", "ระยะเวลา")} {Number.isFinite(section.end - section.start) ? `${roundTime(section.end - section.start)} s` : "–"}</small>
                </div>
              </div>
            </details>}
            </div>
          </section>
        </div>
        <section className="formation-studio__panel formation-studio__timeline-panel">
          <div className="formation-studio__timeline-toolbar">
            <h2>{tr("Formation timeline", "ไทม์ไลน์ฟอร์เมชัน")}</h2>
            <div className="formation-studio__transport">
              <button type="button" disabled={!past.length} onClick={() => travelHistory(false)}
                title={tr("Undo", "ย้อนการแก้ไข")} aria-label={tr("Undo", "ย้อนการแก้ไข")} aria-keyshortcuts="Control+Z Meta+Z">
                <span aria-hidden="true">↶</span>
              </button>
              <button type="button" className="formation-studio__primary" disabled={!playback?.playable}
                onClick={togglePreviewPlayback} aria-keyshortcuts="Space"
                aria-label={previewPlaying ? tr("Pause", "หยุดชั่วคราว") : tr("Play", "เล่น")}>
                <span aria-hidden="true">{previewPlaying ? "Ⅱ" : "▶"}</span>
              </button>
              <button type="button" disabled={!future.length} onClick={() => travelHistory(true)}
                title={tr("Redo", "ทำซ้ำ")} aria-label={tr("Redo", "ทำซ้ำ")} aria-keyshortcuts="Control+Y Control+Shift+Z Meta+Shift+Z">
                <span aria-hidden="true">↷</span>
              </button>
              <span className="formation-studio__timecode">{timestamp(timelineTime)} / {timestamp(duration)}</span>
            </div>
            <div className="formation-studio__actions formation-studio__timeline-options">
              {(automaticPlan.length > 0 || highlights.length > 0) && <select className="formation-studio__highlight-select" defaultValue=""
                aria-label={tr("Import formation", "นำเข้าฟอร์เมชัน")}
                disabled={scrubbing} onChange={(event) => {
                  const value = event.currentTarget.value;
                  event.currentTarget.value = "";
                  if (value === "original") importOriginal();
                  else if (value !== "" && !issue) {
                    const index = Number(value);
                    const segment = highlights[index];
                    if (segment) useHighlight(segment, index);
                  }
                }}>
                <option value="" disabled>{tr("Import formation", "นำเข้าฟอร์เมชัน")}</option>
                {automaticPlan.length > 0 && <option value="original" disabled={!hasAutomaticPlanChanges}>
                  {tr("Full song · Original", "ทั้งเพลง · Original")}
                </option>}
                {highlights.map((segment, index) => <option key={index} value={index} disabled={Boolean(issue)}>
                  {tr("Highlight", "ไฮไลท์")} {index + 1} · {timestamp(segment.start)} – {timestamp(segment.end)}
                </option>)}
              </select>}
              <button type="button" className="formation-studio__split-button" disabled={!canSplitAt(sectionAtPlayhead, splitTime)}
                aria-label={tr("Split at playhead", "แบ่งตรงหัวอ่าน")} title={tr("Split at playhead", "แบ่งตรงหัวอ่าน")}
                onClick={() => splitFormation(sectionAtPlayhead, splitTime)}>
                <SplitAtPlayheadIcon />
              </button>
              <label className="formation-studio__zoom">{tr("Zoom", "ซูม")}
                <select value={timelineScale} onChange={(event) => setTimelineScale(Number(event.target.value))}>
                  {[8, 16, 32, 64].map((scale) => <option key={scale} value={scale}>{scale / 16}×</option>)}
                </select>
              </label>
            </div>
          </div>
          <p className="formation-studio__hint">{tr(
            "Drag a section to move it, or focus it and press Shift + an arrow key. Press Delete to remove it.",
            "ลากช่วงเพื่อย้ายตำแหน่ง หรือเลือกช่วงแล้วกด Shift + ลูกศรซ้ายหรือขวา กด Delete เพื่อลบช่วง",
          )}</p>
          {pasteOutOfBounds && <p className="formation-studio__hint" role="status">{tr(
            "Not enough room to paste. Shorten the last section to make room.",
            "พื้นที่ท้ายคลิปไม่พอสำหรับวาง ลองย่อช่วงสุดท้ายก่อน",
          )}</p>}
          <div className="formation-studio__timeline-frame">
            <div ref={timelineRef} className="formation-studio__timeline" data-scrubbing={scrubbing} aria-label={tr("Timeline in seconds", "ไทม์ไลน์ตามวินาที")}>
              <div ref={trackRef} className="formation-studio__track" style={{ minWidth: Math.ceil(timelineEnd * timelineScale) }}>
                <div className="formation-studio__ruler" role="slider" tabIndex={0}
                  aria-label={tr("Seek video", "กรอคลิป")}
                  aria-keyshortcuts="ArrowLeft ArrowRight"
                  aria-valuemin={0} aria-valuemax={timelineEnd} aria-valuenow={Math.min(timelineTime, timelineEnd)}
                  aria-valuetext={timestamp(timelineTime)}
                  onPointerDown={beginScrub}
                  {...scrubHandlers}
                  onKeyDown={(event) => {
                    const step = event.shiftKey ? 5 : 1;
                    const target = { ArrowDown: previewTime - step,
                      ArrowUp: previewTime + step, Home: 0, End: timelineEnd }[event.key];
                    if (target === undefined) return;
                    event.preventDefault();
                    seekTimeline(target);
                  }}>
                  {ticks.map((tick) => <span aria-hidden="true" key={tick} style={{ left: `${tick / timelineEnd * 100}%` }}>{timestamp(tick).split(".")[0]}</span>)}
                  <span aria-hidden="true" className="formation-studio__ruler-end">{timestamp(timelineEnd).replace(/\.00$/, "")}</span>
                </div>
                <div className="formation-studio__lanes" style={{ height: laneCount * 106 }} onClick={(event) => {
                  if (event.target !== event.currentTarget) return;
                  const bounds = event.currentTarget.getBoundingClientRect();
                  seekTimeline(roundTime((event.clientX - bounds.left) / bounds.width * timelineEnd));
                }}>
                  {analyzedHighlightRanges.map(({ index, start, end }) => (
                    <span key={index} className="formation-studio__highlight-range" aria-hidden="true"
                      style={{ left: `${start / timelineEnd * 100}%`, width: `${(end - start) / timelineEnd * 100}%` }} />
                  ))}
                  {timelineClips.map(({ item, start, end, lane }, index) => {
                    const active = item.id === selectedId;
                    const label = item.name || `${tr("Formation", "ฟอร์เมชัน")} ${index + 1}`;
                    const range = `${timestamp(item.start)} – ${timestamp(item.end)}`;
                    return <div key={item.id} className="formation-studio__clip" data-section-id={item.id} data-active={active} data-playing={item.id === playingId}
                      data-moving={sectionDrop?.id === item.id}
                      style={{ top: lane * 106 + 4, left: `${start / timelineEnd * 100}%`, width: `${(end - start) / timelineEnd * 100}%` }}>
                      <button type="button" className="formation-studio__clip-button" aria-pressed={active}
                        title={`${label} · ${range}`} aria-label={`${label} · ${range}`}
                        aria-keyshortcuts="Shift+ArrowLeft Shift+ArrowRight"
                        onPointerDown={(event) => beginSectionDrag(event, item)}
                        onPointerMove={updateSectionDrag}
                        onPointerUp={(event) => finishSectionDrag(event, true)}
                        onPointerCancel={(event) => finishSectionDrag(event, false)}
                        onLostPointerCapture={(event) => finishSectionDrag(event, false)}
                        onClick={(event) => {
                          if (suppressSectionClick.current && event.detail > 0) {
                            suppressSectionClick.current = false;
                            return;
                          }
                          toggleTimelineSection(item, event.detail > 0 ? event.clientX : undefined);
                        }}
                        onContextMenu={(event) => {
                          event.preventDefault();
                          openSplitMenu(item, event.currentTarget, { x: event.clientX, y: event.clientY });
                        }}
                        onKeyDown={(event) => {
                          if (event.shiftKey && !event.ctrlKey && !event.metaKey &&
                              (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
                            event.preventDefault();
                            const from = sorted.findIndex((section) => section.id === item.id);
                            moveTimelineSection({ id: item.id, index: from + (event.key === "ArrowLeft" ? -1 : 1), start: item.start });
                            return;
                          }
                          if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
                          event.preventDefault();
                          openSplitMenu(item, event.currentTarget);
                        }}>
                        <MiniMap points={item.points} />
                        <strong>{label}</strong>
                        <span>{range}</span>
                      </button>
                      {active && !issue && (["start", "end"] as const).map((edge) => (
                        <button key={edge} className={`formation-studio__trim is-${edge}`} type="button"
                          aria-label={edge === "start" ? tr("Trim start", "ปรับขอบเริ่ม") : tr("Trim end", "ปรับขอบจบ")}
                          onPointerDown={(event) => {
                            const width = trackRef.current?.getBoundingClientRect().width;
                            if (event.button !== 0 || !event.isPrimary || !width) return;
                            trim.current = { edge, pointerId: event.pointerId, group: ++nextGroup.current, origin: event.clientX, value: item[edge], secondsPerPixel: timelineEnd / width };
                            event.currentTarget.setPointerCapture(event.pointerId);
                          }}
                          onPointerMove={(event) => {
                            const move = trim.current;
                            if (!move || move.pointerId !== event.pointerId) return;
                            const seconds = move.value + (event.clientX - move.origin) * move.secondsPerPixel;
                            setTrim(move.edge, Math.round(seconds * 10) / 10, move.group);
                          }}
                          onLostPointerCapture={() => { trim.current = null; }}
                          onKeyDown={(event) => {
                            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                            event.preventDefault();
                            const step = event.shiftKey ? 1 : .1;
                            setTrim(edge, roundTime(item[edge] + (event.key === "ArrowLeft" ? -step : step)));
                          }}
                        />
                      ))}
                    </div>;
                  })}
                  {sectionDrop && <span className="formation-studio__section-drop" aria-hidden="true"
                    style={{ left: `${sectionDrop.start / timelineEnd * 100}%` }} />}
                  <span className="formation-studio__playhead" aria-hidden="true"
                    onPointerDown={beginScrub} {...scrubHandlers}
                    style={{ left: `${Math.max(0, Math.min(100, timelineTime / timelineEnd * 100))}%` }} />
                </div>
              </div>
            </div>
            <button type="button" ref={addSectionButtonRef} className="formation-studio__timeline-add"
              aria-label={tr("Add section at playhead", "เพิ่มช่วงตรงหัวอ่าน")}
              title={addEnd > addStart ? tr("Add section at playhead", "เพิ่มช่วงตรงหัวอ่าน")
                : sectionAtAddBoundary ? tr("No room at the end of the clip to shift sections.", "พื้นที่ท้ายคลิปไม่พอสำหรับดันช่วงไปข้างหน้า")
                : tr("Move the playhead before the end of the clip.", "เลื่อนหัวอ่านมาไว้ก่อนท้ายคลิป")}
              disabled={!canAddSection} onClick={addSection}>+</button>
          </div>
        </section>
      </div>
      {splitMenu && <div ref={splitMenuRef} className="formation-studio__split-menu"
        style={{ left: `clamp(8px, ${splitMenu.x}px, calc(100% - var(--section-menu-width) - 8px))`, top: `clamp(8px, ${splitMenu.y}px, calc(100% - 124px))` }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setSplitMenu(null);
        }}>
        <button type="button" autoFocus={canSplit} disabled={!canSplit} onClick={() => {
          if (splitMenu) splitFormation(splitSection, splitMenu.time);
        }}>
          <SplitAtPlayheadIcon />
          {tr("Split at", "แบ่งช่วงที่")} {timestamp(splitMenu.time)}
        </button>
        <button type="button" autoFocus={!canSplit} disabled={!splitSection || scrubbing} onClick={() => {
          if (!splitSection) return;
          previewControls.current?.pause();
          setRenameSection({ id: splitSection.id, name: splitSection.name, trigger: splitMenu.trigger });
          setSplitMenu(null);
        }}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m15 5 4 4M4 20l4-.8L20 7l-4-4L4 15z" />
          </svg>
          {tr("Rename section", "เปลี่ยนชื่อช่วง")}
        </button>
        <button type="button" className="formation-studio__section-delete" disabled={!splitSection || scrubbing}
          onClick={() => { if (splitSection) deleteSection(splitSection); }} aria-keyshortcuts="Delete">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v7m4-7v7" />
          </svg>
          {tr("Delete section", "ลบช่วง")}
        </button>
      </div>}
      {renameSection && <dialog ref={renameDialogRef} className="formation-studio__exit-dialog"
        aria-labelledby="formation-studio-rename-heading"
        onCancel={(event) => { event.preventDefault(); event.stopPropagation(); closeSectionRename(); }}>
        <form onSubmit={(event) => {
          event.preventDefault();
          const name = renameSection.name.trim();
          if (!name) return;
          const target = draft.find((item) => item.id === renameSection.id);
          if (target && target.name !== name) {
            setDraft((items) => items.map((item) => item.id === target.id ? { ...item, name } : item));
          }
          closeSectionRename();
        }}>
          <div className="formation-studio__exit-copy">
            <h2 id="formation-studio-rename-heading">{tr("Rename section", "เปลี่ยนชื่อช่วง")}</h2>
            <label className="formation-studio__fields">{tr("Formation name", "ชื่อฟอร์เมชัน")}
              <input autoFocus maxLength={180} value={renameSection.name} onFocus={(event) => event.currentTarget.select()}
                onChange={(event) => setRenameSection({ ...renameSection, name: event.target.value })} />
            </label>
          </div>
          <div className="formation-studio__actions formation-studio__exit-actions">
            <button type="button" onClick={closeSectionRename}>{tr("Cancel", "ยกเลิก")}</button>
            <button type="submit" className="formation-studio__primary" disabled={!renameSection.name.trim()}>
              {tr("Save name", "บันทึกชื่อ")}
            </button>
          </div>
        </form>
      </dialog>}
      {confirmExit && <dialog ref={exitDialogRef} className="formation-studio__exit-dialog" aria-labelledby="formation-studio-exit-heading"
        onCancel={(event) => { event.preventDefault(); event.stopPropagation(); setConfirmExit(null); }}>
        <div className="formation-studio__exit-copy">
          <h2 id="formation-studio-exit-heading">{tr("Save before leaving?", "บันทึกก่อนออกไหม?")}</h2>
        </div>
        {issue && <p className="formation-studio__exit-warning" role="status">
          {issue === "overlap"
            ? tr("Some sections overlap. Adjust their times to save.", "มีช่วงฟอร์เมชันเวลาซ้อนกัน ปรับช่วงเวลาก่อนบันทึก")
            : tr("Some sections have invalid times. Adjust their times to save.", "มีช่วงฟอร์เมชันเวลาไม่ถูกต้อง ปรับช่วงเวลาก่อนบันทึก")}
        </p>}
        {storageError && <p className="formation-studio__exit-warning" role="alert">{tr("Could not save the plan to this browser.", "บันทึกแผนลงเบราว์เซอร์นี้ไม่สำเร็จ")}</p>}
        <div className="formation-studio__actions formation-studio__exit-actions">
          <button type="button" autoFocus onClick={() => setConfirmExit(null)}>{tr("Keep editing", "แก้ไขต่อ")}</button>
          <button type="button" onClick={() => leave(confirmExit)}>{tr("Leave without saving", "ออกโดยไม่บันทึก")}</button>
          <button type="button" className="formation-studio__primary" onClick={save} disabled={Boolean(issue)}>{projectSaveLabel}</button>
        </div>
      </dialog>}
      {confirmImportOriginal && <dialog ref={importOriginalDialogRef} className="formation-studio__exit-dialog"
        aria-labelledby="formation-studio-import-heading"
        onCancel={(event) => { event.preventDefault(); event.stopPropagation(); setConfirmImportOriginal(false); }}>
        <div className="formation-studio__exit-copy">
          <h2 id="formation-studio-import-heading">{tr("Import the full original formation?", "นำเข้า Original ทั้งเพลงไหม?")}</h2>
          <p>{tr("This replaces all sections in the current draft. You can undo the import.", "ระบบจะแทนที่ทุกช่วงในแผนที่กำลังแก้ไข และกดย้อนกลับได้")}</p>
        </div>
        <div className="formation-studio__actions formation-studio__exit-actions">
          <button type="button" autoFocus onClick={() => setConfirmImportOriginal(false)}>{tr("Cancel", "ยกเลิก")}</button>
          <button type="button" className="formation-studio__primary" onClick={() => {
            setConfirmImportOriginal(false);
            resetToAutomaticPlan();
          }}>{tr("Import Original", "นำเข้า Original")}</button>
        </div>
      </dialog>}
      {confirmDelete && <dialog ref={deleteDialogRef} className="formation-studio__exit-dialog" aria-labelledby="formation-studio-delete-heading"
        onCancel={(event) => { event.preventDefault(); event.stopPropagation(); setConfirmDelete(false); }}>
        <div className="formation-studio__exit-copy">
          <h2 id="formation-studio-delete-heading">{tr("Delete project?", "ลบโปรเจกต์นี้ไหม?")}</h2>
          <p>{tr("This permanently removes the project. The reference clip and the formation saved to the clip remain available.",
            "โปรเจกต์นี้จะถูกลบถาวร ส่วนคลิปอ้างอิงและฟอร์เมชันที่บันทึกไว้กับคลิปยังใช้ได้")}</p>
        </div>
        {deleteError && <p role="alert" className="formation-studio__exit-warning">{tr("Could not delete the project.", "ลบโปรเจกต์ไม่สำเร็จ")}</p>}
        <div className="formation-studio__actions formation-studio__exit-actions">
          <button type="button" autoFocus onClick={() => setConfirmDelete(false)}>{tr("Cancel", "ยกเลิก")}</button>
          <button type="button" className="formation-studio__delete-confirm" onClick={() => {
            if (!onDeleteProject || exitPending.current) return;
            try {
              onDeleteProject();
              leave("origin");
            } catch {
              setDeleteError(true);
            }
          }}>{tr("Delete project", "ลบโปรเจกต์")}</button>
        </div>
      </dialog>}
    </dialog>
  );
}

function MiniMap({ points }: { points: FormationPoint[] }) {
  return <span className="formation-studio__mini" data-crowded={points.length > 10} aria-hidden="true">
    {points.map((point, index) => <span key={index} style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%`, backgroundColor: pointColor(point) }} />)}
  </span>;
}
