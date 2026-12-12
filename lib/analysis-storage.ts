import type { AutoSegment } from "@/lib/highlight-analysis";
import { readFormationPlan, saveFormationPlan, type FormationSection } from "./formation-plan";
import recommendedSeed from "@/data/recommended-playlists.json";

// ผลวิเคราะห์ (ไฮไลต์ / ฟอร์เมชัน / มุมเวที) ของแต่ละคลิป
//   - เก็บสำเนาในเบราว์เซอร์ แยกตามบัญชี (ฟังก์ชันอ่านทั้งหมดยังอ่านแบบทันทีเหมือนเดิม)
//   - ซิงก์กับเซิร์ฟเวอร์ (/api/analysis): ผลหลักที่ทุกคนใช้ร่วมกัน + ส่วนที่ผู้ใช้แก้เอง
//     กติกาอยู่ที่ lib/analysis-store.ts (ฝั่งเซิร์ฟเวอร์)

export interface FormationPoint {
  x: number;
  y: number;
  color: number;
  track_id?: number;
  name?: string;
  /** คนนี้ออกนอกเวที/นอกภาพอยู่ แสดงเป็นจุดสีเทาอยู่กับที่ */
  absent?: boolean;
}

export interface FormationSnapshot {
  time: number;
  points: FormationPoint[];
}

export type AnalysisKind = "highlights" | "formations";

const HIGHLIGHT_KEY = "muverse:analyzed-highlights:v1";
// ไฮไลต์ส่วนตัวแบบเก่า (ก่อนย้ายไปอยู่ในโปรเจกต์) เก็บแยกไว้รอย้ายเข้า My Projects ไม่ใช้แสดงผลแล้ว
const LEGACY_HIGHLIGHT_KEY = "muverse:legacy-personal-highlights:v1";
const migratedHighlightKey = (videoId: string) => scoped(`muverse:legacy-highlights-migrated:${videoId}`);
const FORMATION_KEY = "muverse:original-formations:v1";
const CALIBRATION_KEY = "muverse:stage-calibration:v1";
const LEGACY_OWNER_KEY = "muverse:analysis-legacy-owner";
const USER_MARK_KEY = "muverse:analysis-user"; // จำว่าครั้งล่าสุดเป็นบัญชีไหน ให้รีเฟรชหน้าแล้วอ่านถูกบัญชีทันที
const bundledAnalysis = recommendedSeed as {
  highlights: Record<string, { segments: AutoSegment[]; manuallyEdited?: boolean }>;
  formations: Record<string, { formations: FormationSnapshot[] }>;
};

// ---------- แยกข้อมูลในเบราว์เซอร์ตามบัญชี ----------

let userId: number | null = null;
try {
  const mark = Number(window.localStorage.getItem(USER_MARK_KEY));
  if (Number.isInteger(mark) && mark > 0) userId = mark;
} catch { /* ยังไม่อยู่ในเบราว์เซอร์ หรือ storage ใช้ไม่ได้ */ }

const scoped = (key: string) => `${key}:${userId === null ? "guest" : `u${userId}`}`;

/** เรียกหลังรู้ว่าใครล็อกอิน (null = ออกจากระบบ) */
export function setAnalysisUser(id: number | null) {
  if (id === userId) return;
  userId = id;
  synced.clear();
  serverState.clear();
  finalHighlightIds.clear();
  adminFlag = false;
  for (const job of pending.values()) clearTimeout(job.timer);
  pending.clear();
  try {
    if (id === null) window.localStorage.removeItem(USER_MARK_KEY);
    else {
      window.localStorage.setItem(USER_MARK_KEY, String(id));
      if (!window.localStorage.getItem(LEGACY_OWNER_KEY)) {
        window.localStorage.setItem(LEGACY_OWNER_KEY, String(id));
      }
    }
  } catch { /* ignore */ }
  window.dispatchEvent(new Event("muverse:analysis-updated"));
}

/** id บัญชีที่ล็อกอินอยู่ (null = ผู้เยี่ยมชม) */
export const analysisUserId = () => userId;

/** ข้อมูลแบบเก่าที่ไม่ได้แยกบัญชีในเบราว์เซอร์นี้ เป็นของบัญชีปัจจุบันหรือไม่ (บัญชีแรกที่ล็อกอินในเบราว์เซอร์นี้) */
export function canReadLegacy() {
  return userId === null || window.localStorage.getItem(LEGACY_OWNER_KEY) === String(userId);
}

const planScope = () => userId === null ? "" : `:u${userId}`;
const sharedPlanKey = (videoId: string) => scoped(`muverse:shared-formation-plan:${videoId}`);

export function readAnalysisPlan(videoId: string) {
  try {
    const plan = readFormationPlan(videoId, planScope());
    if (plan || userId === null || !canReadLegacy()) return plan;
    if (window.localStorage.getItem(`muverse:formation-plan-reset:${userId}:${videoId}`)) return null;
    return readFormationPlan(videoId);
  } catch { return null; }
}

export function saveAnalysisPlan(videoId: string, plan: FormationSection[]) {
  saveFormationPlan(videoId, plan, planScope());
  try { localStorage.removeItem(sharedPlanKey(videoId)); } catch { /* storage unavailable */ }
  pushToServer(videoId, "formations", "manual", () => localFormationsPayload(videoId));
}

function readMap<T>(key: string): Record<string, T> {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(scoped(key)) ?? (canReadLegacy() ? window.localStorage.getItem(key) : null) ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, T> : {};
  } catch {
    return {};
  }
}

function writeMap<T>(key: string, map: Record<string, T>) {
  try {
    window.localStorage.setItem(scoped(key), JSON.stringify(map));
    window.dispatchEvent(new Event("muverse:analysis-updated"));
  } catch { /* storage may be full/disabled */ }
}

// ---------- อ่าน (เหมือนเดิม) ----------

/** ไฮไลต์ Original ของคลิป (ผลกลาง) — ไม่รวมไฮไลต์ที่ผู้ใช้แก้เอง ซึ่งตอนนี้อยู่ในโปรเจกต์ */
export function readSavedHighlights(videoId: string): AutoSegment[] | null {
  const saved = readMap<{ segments?: AutoSegment[]; manuallyEdited?: boolean }>(HIGHLIGHT_KEY);
  const local = Object.prototype.hasOwnProperty.call(saved, videoId) && !saved[videoId]?.manuallyEdited ? saved[videoId] : undefined;
  const value = local ?? bundledAnalysis.highlights[videoId];
  return value && Array.isArray(value.segments) ? value.segments : null;
}

/** ไฮไลต์ Original ที่คัดไว้แล้วในชุดเริ่มต้น (ไม่ต้องวิเคราะห์อัตโนมัติซ้ำ) */
export function hasCuratedHighlights(videoId: string): boolean {
  const saved = readMap<{ manuallyEdited?: boolean }>(HIGHLIGHT_KEY);
  const local = Object.prototype.hasOwnProperty.call(saved, videoId) && !saved[videoId]?.manuallyEdited;
  return !local && bundledAnalysis.highlights[videoId]?.manuallyEdited === true;
}

/**
 * ไฮไลต์ส่วนตัวแบบเก่าที่ยังไม่ได้ย้ายเข้าโปรเจกต์ (ทั้งที่ค้างในเบราว์เซอร์และที่ดึงจากบัญชี)
 * ย้ายสำเนาในเบราว์เซอร์ออกจากที่เก็บไฮไลต์ Original ไว้ที่นี่ ไม่ลบข้อมูลในบัญชี
 */
export function readLegacyPersonalHighlights(): Record<string, AutoSegment[]> {
  const highlights = readMap<{ segments?: AutoSegment[]; savedAt?: number; manuallyEdited?: boolean }>(HIGHLIGHT_KEY);
  const legacy = readMap<{ segments: AutoSegment[] }>(LEGACY_HIGHLIGHT_KEY);
  let moved = false;
  for (const [id, value] of Object.entries(highlights)) {
    if (!value?.manuallyEdited) continue;
    if (Array.isArray(value.segments) && value.segments.length && !isLegacyHighlightMigrated(id)) legacy[id] = { segments: value.segments };
    delete highlights[id];
    moved = true;
  }
  if (moved) {
    writeMap(LEGACY_HIGHLIGHT_KEY, legacy);
    writeMap(HIGHLIGHT_KEY, highlights);
  }
  return Object.fromEntries(Object.entries(legacy).filter(([id, value]) => Array.isArray(value?.segments) && !isLegacyHighlightMigrated(id))
    .map(([id, value]) => [id, value.segments]));
}

function isLegacyHighlightMigrated(videoId: string) {
  try { return window.localStorage.getItem(migratedHighlightKey(videoId)) === "1"; } catch { return false; }
}

export function markLegacyHighlightsMigrated(videoId: string) {
  try { window.localStorage.setItem(migratedHighlightKey(videoId), "1"); } catch { /* storage unavailable */ }
  const legacy = readMap<unknown>(LEGACY_HIGHLIGHT_KEY);
  if (Object.prototype.hasOwnProperty.call(legacy, videoId)) {
    delete legacy[videoId];
    writeMap(LEGACY_HIGHLIGHT_KEY, legacy);
  }
}

function validFormations(value: { formations?: unknown } | null | undefined): FormationSnapshot[] | null {
  if (!value || !Array.isArray(value.formations)) return null;
  return (value.formations as FormationSnapshot[]).filter((entry) => Number.isFinite(entry?.time) && Array.isArray(entry.points) &&
    entry.points.every((point) => Number.isFinite(point?.x) && Number.isFinite(point?.y) &&
      Number.isFinite(point?.color) && point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1));
}

export function readSavedFormations(videoId: string): FormationSnapshot[] | null {
  const saved = readMap<{ formations?: FormationSnapshot[] }>(FORMATION_KEY)[videoId];
  const local = validFormations(saved);
  if (local?.length) return local;
  return validFormations(bundledAnalysis.formations[videoId]) ?? local;
}

export interface StageCorner { x: number; y: number }

export function readStageCalibration(videoId: string): StageCorner[] | null {
  const corners = readMap<StageCorner[]>(CALIBRATION_KEY)[videoId];
  return Array.isArray(corners) && corners.length === 4 && corners.every((point) =>
    Number.isFinite(point?.x) && Number.isFinite(point?.y)) ? corners : null;
}

// ---------- บันทึก (เหมือนเดิม + ส่งขึ้นเซิร์ฟเวอร์) ----------

/**
 * ผลไฮไลต์อัตโนมัติ final = วิเคราะห์ครบแล้ว (รวมผลวิเคราะห์เสียง) เซิร์ฟเวอร์จะล็อกผลหลักเมื่อ final
 * ถ้าผู้ใช้เคยแก้ไฮไลต์คลิปนี้เอง จะไม่ส่งผลอัตโนมัติขึ้นไป (กันของส่วนตัวหลุดไปเป็นผลหลัก)
 */
export function saveAnalyzedHighlights(videoId: string, segments: AutoSegment[]) {
  if (hasCuratedHighlights(videoId) || hasFinalHighlights(videoId)) return;
  const map = readMap<{ segments: AutoSegment[]; savedAt: number }>(HIGHLIGHT_KEY);
  if (JSON.stringify(map[videoId]?.segments) !== JSON.stringify(segments)) {
    map[videoId] = { segments, savedAt: Date.now() };
    writeMap(HIGHLIGHT_KEY, map);
  }

}

/** (admin) แก้ไฮไลต์ Original ของคลิปโดยตรง ผู้ใช้ทั่วไปแก้ไฮไลต์ในโปรเจกต์ของตัวเองแทน */
export function saveOriginalHighlights(videoId: string, segments: AutoSegment[]) {
  if (!adminFlag) throw new Error("Only admins can edit the Original highlights");
  const map = readMap<{ segments: AutoSegment[]; savedAt: number }>(HIGHLIGHT_KEY);
  map[videoId] = { segments, savedAt: Date.now() };
  writeMap(HIGHLIGHT_KEY, map);
  finalHighlightIds.add(videoId);
  pushToServer(videoId, "highlights", "shared", { segments });
}

export function cacheOriginalFormations(videoId: string, formations: FormationSnapshot[]) {
  if (!formations.length) return;
  const map = readMap<{ formations: FormationSnapshot[]; savedAt: number }>(FORMATION_KEY);
  map[videoId] = { formations, savedAt: Date.now() };
  writeMap(FORMATION_KEY, map);
}

/** ฟอร์เมชัน + มุมเวทีล่าสุดในเบราว์เซอร์ (อ่านตอนส่งจริง จะได้ส่งค่าล่าสุดเสมอ) */
function localFormationsPayload(videoId: string) {
  return { formations: [], stageCorners: readStageCalibration(videoId), plan: readAnalysisPlan(videoId) };
}

export function saveStageCalibration(videoId: string, corners: StageCorner[]) {
  const map = readMap<StageCorner[]>(CALIBRATION_KEY);
  map[videoId] = corners;
  writeMap(CALIBRATION_KEY, map);
  // ขยับมุมเวทีแล้ว แม้ยังไม่วิเคราะห์ ก็เก็บเป็นของส่วนตัว (เซิร์ฟเวอร์ไม่นับเป็นผลหลัก)
  pushToServer(videoId, "formations", "manual", () => localFormationsPayload(videoId));
}

export function removeVideoAnalysis(videoId: string) {
  const highlights = readMap<{ segments: AutoSegment[]; savedAt: number; manuallyEdited?: boolean }>(HIGHLIGHT_KEY);
  if (bundledAnalysis.highlights[videoId]) highlights[videoId] = { segments: [], savedAt: Date.now(), manuallyEdited: true };
  else delete highlights[videoId];
  writeMap(HIGHLIGHT_KEY, highlights);

  const calibrations = readMap<unknown>(CALIBRATION_KEY);
  delete calibrations[videoId];
  writeMap(CALIBRATION_KEY, calibrations);

  // ลบเฉพาะส่วนที่ผู้ใช้คนนี้แก้เองบนเซิร์ฟเวอร์ ผลหลักของคนอื่นไม่ถูกแตะ
  if (userId !== null) {
    for (const kind of ["highlights", "formations"] as const) {
      void fetch(`/api/analysis/${videoId}?kind=${kind}`, { method: "DELETE" }).catch(() => {});
    }
  }
}

// ---------- ซิงก์กับเซิร์ฟเวอร์ ----------

type ServerKind = { shared: unknown; final: boolean; mine: unknown };
export interface ServerAnalysisState {
  hasShared: Record<AnalysisKind, boolean>;
  hasMine: Record<AnalysisKind, boolean>;
}

const synced = new Map<string, number>(); // คลิปที่ดึงจากเซิร์ฟเวอร์แล้ว → เวลาที่ดึง
const SYNC_TTL_MS = 30_000; // ดึงใหม่ถ้าครั้งล่าสุดเกิน 30 วินาที (เห็นผลใหม่ของคนอื่นโดยไม่ต้องรีเฟรช)
const serverState = new Map<string, ServerAnalysisState>();
const finalHighlightIds = new Set<string>();
let adminFlag = false;

const mainMetronomes = new Map<string, { bpm: number; offsetSec: number }>();
export const readMainMetronome = (videoId: string) => mainMetronomes.get(videoId);

/** admin: ตั้ง BPM กลาง (และจังหวะแรก) ของคลิป แล้วแจ้งทุกส่วนที่ใช้ค่ากลางให้โหลดใหม่ */
export async function saveOriginalMetronome(videoId: string, bpm: number, offsetSec: number, videoTitle = ""): Promise<boolean> {
  const res = await fetch(`/api/analysis/metronome/${videoId}`, {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ bpm, firstBeatSec: offsetSec, videoTitle }),
  }).catch(() => null);
  if (!res?.ok) return false;
  mainMetronomes.set(videoId, { bpm, offsetSec });
  window.dispatchEvent(new CustomEvent("muverse:analysis-synced", { detail: [videoId] }));
  return true;
}

export const isSynced = (videoId: string) => Date.now() - (synced.get(videoId) ?? 0) < SYNC_TTL_MS;
export const getServerAnalysisState = (videoId: string) => serverState.get(videoId) ?? null;
export const isAnalysisAdmin = () => adminFlag;
export const hasFinalHighlights = (videoId: string) => finalHighlightIds.has(videoId);
export const hasAnalysisUser = () => userId !== null;

function notifyServer() {
  window.dispatchEvent(new Event("muverse:analysis-server"));
}

/** ดึงผลจากเซิร์ฟเวอร์มาเก็บในเบราว์เซอร์ (ของตัวเองถ้ามี ไม่มีใช้ผลหลัก) ข้ามคลิปที่ดึงแล้ว เว้นแต่ force */
export async function syncAnalysis(videoIds: string[], options: { force?: boolean } = {}) {
  const owner = userId;
  const ids = [...new Set(videoIds)].filter((id) => /^[A-Za-z0-9_-]{11}$/.test(id) && (options.force || !isSynced(id)));
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    let data: { isAdmin?: boolean; results?: Record<string, Record<AnalysisKind, ServerKind>>; metronome?: Record<string, { bpm: number; offsetSec: number }> };
    try {
      const res = await fetch(`/api/analysis?ids=${chunk.join(",")}`, { cache: "no-store" });
      if (!res.ok) continue;
      data = await res.json();
    } catch {
      continue; // เซิร์ฟเวอร์ใช้ไม่ได้ → ใช้ข้อมูลในเบราว์เซอร์ต่อไป
    }
    if (owner !== userId) return; // สลับบัญชีระหว่างรอ
    adminFlag = data.isAdmin === true;
    const highlights = readMap<{ segments: unknown[]; savedAt: number; manuallyEdited?: boolean }>(HIGHLIGHT_KEY);
    const legacyHighlights = readMap<{ segments: unknown[] }>(LEGACY_HIGHLIGHT_KEY);
    const formations = readMap<{ formations: unknown[]; savedAt: number }>(FORMATION_KEY);
    const calibrations = readMap<StageCorner[]>(CALIBRATION_KEY);
    for (const id of chunk) {
      const tempo = data.metronome?.[id];
      if (tempo) mainMetronomes.set(id, tempo);
      else mainMetronomes.delete(id);
      const r = data.results?.[id];
      if (!r) continue;
      // ไฮไลต์: ใช้ผล Original เสมอ ไฮไลต์ส่วนตัวแบบเก่าเก็บแยกไว้รอย้ายเข้าโปรเจกต์
      const h = r.highlights.shared as { segments?: unknown[] } | null;
      const localPersonal = highlights[id]?.manuallyEdited ? highlights[id].segments : null;
      if (localPersonal?.length && !isLegacyHighlightMigrated(id)) legacyHighlights[id] = { segments: localPersonal };
      if (localPersonal) delete highlights[id];
      if (h && Array.isArray(h.segments) && !pending.has(`${id}:highlights`)) {
        highlights[id] = { segments: h.segments, savedAt: Date.now() };
        if (r.highlights.final) finalHighlightIds.add(id);
        else finalHighlightIds.delete(id);
      }
      const mine = r.highlights.mine as { segments?: unknown[] } | null;
      if (mine && Array.isArray(mine.segments) && mine.segments.length && !isLegacyHighlightMigrated(id)) legacyHighlights[id] = { segments: mine.segments };
      const sharedFormation = r.formations.shared as { formations?: unknown[]; stageCorners?: StageCorner[]; plan?: FormationSection[] } | null;
      const f = (r.formations.mine ?? sharedFormation) as typeof sharedFormation;
      const original = validFormations(sharedFormation);
      if (original?.length) formations[id] = { formations: original, savedAt: Date.now() };
      else delete formations[id];
      if (f && Array.isArray(f.formations)) {
        if (!pending.has(`${id}:formations`)) {
          if (Array.isArray(f.stageCorners) && f.stageCorners.length === 4) calibrations[id] = f.stageCorners;
        }
      }
      if (!pending.has(`${id}:formations`)) try {
        const personalPlan = r.formations.mine && Array.isArray(f?.plan) ? f.plan : null;
        const previouslyShared = localStorage.getItem(sharedPlanKey(id)) === "1";
        if (personalPlan || previouslyShared) {
          saveFormationPlan(id, personalPlan, planScope());
          localStorage.removeItem(sharedPlanKey(id));
        }
      } catch { /* storage unavailable */ }
      serverState.set(id, {
        hasShared: { highlights: r.highlights.shared !== null, formations: r.formations.shared !== null },
        // ไฮไลต์ส่วนตัวแบบเก่าไม่ได้ใช้แล้ว จึงไม่นับเป็น "ของฉัน" ในเมนูรีเซ็ต/ใช้เป็นผลหลัก
        hasMine: { highlights: false, formations: r.formations.mine !== null },
      });
      synced.set(id, Date.now());
    }
    writeMap(HIGHLIGHT_KEY, highlights);
    writeMap(LEGACY_HIGHLIGHT_KEY, legacyHighlights);
    writeMap(FORMATION_KEY, formations);
    writeMap(CALIBRATION_KEY, calibrations);
    notifyServer();
    window.dispatchEvent(new CustomEvent("muverse:analysis-synced", { detail: chunk }));
  }
}

/** ซิงก์คลิปเดียว แต่รอไม่เกิน timeoutMs (ใช้ตอนเปิดคลิป กันหน้าค้างถ้าเซิร์ฟเวอร์ช้า) */
export function syncAnalysisWithin(videoId: string, timeoutMs = 1500): Promise<void> {
  return Promise.race([syncAnalysis([videoId]), new Promise<void>((r) => setTimeout(r, timeoutMs))]);
}

// ส่งขึ้นเซิร์ฟเวอร์แบบหน่วงเวลาเล็กน้อย (ผู้ใช้ลากจุดหลายครั้ง ส่งครั้งเดียวตอนหยุด)
const pending = new Map<string, { timer: ReturnType<typeof setTimeout>; send: () => Promise<void> }>();
const SEND_DELAY_MS = 800;

function pushToServer(videoId: string, kind: AnalysisKind, mode: "auto" | "auto-final" | "manual" | "shared", data: unknown | (() => unknown)) {
  if (userId === null) return;
  const owner = userId;
  const key = `${videoId}:${kind}`;
  const previous = pending.get(key);
  if (previous) clearTimeout(previous.timer);
  const send = async () => {
    pending.delete(key);
    if (userId !== owner) return;
    try {
      const res = await fetch(`/api/analysis/${videoId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, mode, data: typeof data === "function" ? data() : data }),
      });
      const { outcome } = await res.json().catch(() => ({}));
      if (userId !== owner) return;
      const state = serverState.get(videoId) ?? {
        hasShared: { highlights: false, formations: false },
        hasMine: { highlights: false, formations: false },
      };
      if (outcome === "personal") state.hasMine[kind] = true;
      if (outcome === "personal-cleared") state.hasMine[kind] = false;
      if (outcome === "shared-created" || outcome === "shared-updated") {
        state.hasShared[kind] = true;
        if (outcome === "shared-created") state.hasMine[kind] = false;
      }
      serverState.set(videoId, state);
      notifyServer();
    } catch { /* ส่งไม่สำเร็จ ข้อมูลยังอยู่ในเบราว์เซอร์ */ }
  };
  pending.set(key, { timer: setTimeout(send, SEND_DELAY_MS), send });
}

/** ส่งที่ค้างอยู่ให้หมดทันที (ใช้ก่อน admin กดใช้ผลเป็นผลหลัก) */
async function flushPending(videoId: string) {
  const jobs = [...pending.entries()].filter(([key]) => key.startsWith(`${videoId}:`));
  for (const [, job] of jobs) clearTimeout(job.timer);
  await Promise.all(jobs.map(([, job]) => job.send()));
}

/** รีเซ็ต: ลบส่วนที่ตัวเองแก้ กลับไปใช้ผลหลัก (โหลดหน้าใหม่หลังเรียก เพื่อให้เครื่องมือทุกตัวอ่านค่าใหม่) */
export async function resetToShared(videoId: string, kinds: AnalysisKind[]) {
  await flushPending(videoId);
  for (const kind of kinds) {
    const response = await fetch(`/api/analysis/${videoId}?kind=${kind}`, { method: "DELETE" });
    if (!response.ok) throw new Error("กลับไปใช้ผลหลักไม่สำเร็จ");
    if (kind === "highlights") {
      const map = readMap<unknown>(HIGHLIGHT_KEY);
      delete map[videoId];
      writeMap(HIGHLIGHT_KEY, map);
      finalHighlightIds.delete(videoId);
    } else {
      saveFormationPlan(videoId, null, planScope());
      window.localStorage.removeItem(sharedPlanKey(videoId));
      window.localStorage.setItem(`muverse:formation-plan-reset:${userId}:${videoId}`, "1");
      const corners = readMap<unknown>(CALIBRATION_KEY);
      delete corners[videoId];
      writeMap(CALIBRATION_KEY, corners);
    }
  }
  await syncAnalysis([videoId], { force: true });
}

/** (admin) ใช้ผลของตัวเองเป็นผลหลัก เฉพาะหัวข้อที่เลือก */
export async function promoteToShared(videoId: string, kinds: AnalysisKind[]) {
  await flushPending(videoId);
  const res = await fetch(`/api/analysis/${videoId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "promote", kinds }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? "บันทึกเป็นผลหลักไม่สำเร็จ");
  await syncAnalysis([videoId], { force: true });
  return data as { promoted: AnalysisKind[]; missing: AnalysisKind[]; closed: number };
}
