// lib/analysis-store.ts — ผลวิเคราะห์ไฮไลต์/ฟอร์เมชันที่เก็บส่วนกลาง (ใช้ได้เฉพาะฝั่งเซิร์ฟเวอร์)
//
// กติกา
//   highlights : ผลหลัก = ผลวิเคราะห์อัตโนมัติ ระบบอัปเดตได้จนวิเคราะห์ครบ (final) แล้วล็อก
//   formations : ผลหลัก = ผลอัตโนมัติชุดแรกของคลิป ล็อกทันที
//   ที่ผู้ใช้แก้เองเก็บแยกเป็นของคนนั้น (user_analysis) ลบทิ้ง = รีเซ็ตกลับผลหลัก
//   หลังล็อก แก้/ลบผลหลักได้เฉพาะ admin
import { retainDisplayedHighlights, selectHighlightProposal } from "./audio-highlights";
import type { AutoSegment, HighlightsResponse } from "./highlight-analysis";
import { db } from "./db";
import recommendedSeed from "@/data/recommended-playlists.json";

export const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
export type AnalysisKind = "highlights" | "formations";
export const KINDS: readonly AnalysisKind[] = ["highlights", "formations"];
export const isKind = (k: unknown): k is AnalysisKind => typeof k === "string" && (KINDS as readonly string[]).includes(k);

/** auto = ผลอัตโนมัติที่ยังไม่ครบ, auto-final = ผลอัตโนมัติที่ครบแล้ว, manual = ผู้ใช้แก้เอง, shared = admin แก้ผลหลัก */
export type SaveMode = "auto" | "auto-final" | "manual" | "shared";
export const isMode = (m: unknown): m is SaveMode => m === "auto" || m === "auto-final" || m === "manual" || m === "shared";

export const MAX_DATA_CHARS = 1_500_000;
const MAX_SEGMENTS = 50;
const MAX_SNAPSHOTS = 3000;
const MAX_POINTS = 60;

const now = () => Math.floor(Date.now() / 1000);
const num = (v: unknown, min: number, max: number) => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : undefined);

// ---------- ตรวจและทำความสะอาดข้อมูลที่หน้าเว็บส่งมา (คืน null ถ้าใช้ไม่ได้) ----------

function cleanHighlights(data: unknown): { segments: unknown[] } | null {
  const segments = (data as { segments?: unknown })?.segments;
  if (!Array.isArray(segments) || segments.length > MAX_SEGMENTS) return null;
  const out = [];
  for (const s of segments as Record<string, unknown>[]) {
    if (!s || !num(s.start, 0, 86_400) || !num(s.end, 0, 86_400) || (s.end as number) <= (s.start as number)) return null;
    out.push({
      start: s.start,
      end: s.end,
      label: str(s.label, 200) ?? "",
      confidence: str(s.confidence, 20) ?? "low",
      evidence: str(s.evidence, 500) ?? "",
      ...(typeof s.origin === "string" ? { origin: s.origin.slice(0, 20) } : {}),
      ...(typeof s.kind === "string" ? { kind: s.kind.slice(0, 20) } : {}),
    });
  }
  return { segments: out };
}

function cleanPoint(p: Record<string, unknown>) {
  if (!p || !num(p.x, 0, 1) || !num(p.y, 0, 1)) return null;
  return {
    x: p.x,
    y: p.y,
    color: num(p.color, 0, 1000) ? p.color : 0,
    ...(num(p.track_id, 0, 1_000_000) ? { track_id: p.track_id } : {}),
    ...(typeof p.name === "string" ? { name: p.name.slice(0, 40) } : {}),
    ...(p.absent === true ? { absent: true } : {}),
  };
}

function cleanFormations(data: unknown): { formations: unknown[]; stageCorners?: unknown[]; plan?: unknown[] } | null {
  const d = data as { formations?: unknown; stageCorners?: unknown; plan?: unknown };
  if (!Array.isArray(d?.formations) || d.formations.length > MAX_SNAPSHOTS) return null;
  const formations = [];
  for (const f of d.formations as Record<string, unknown>[]) {
    if (!f || !num(f.time, 0, 86_400) || !Array.isArray(f.points) || f.points.length > MAX_POINTS) return null;
    const points = (f.points as Record<string, unknown>[]).map(cleanPoint);
    if (points.some((p) => p === null)) return null;
    formations.push({ time: f.time, points });
  }
  let stageCorners: unknown[] | undefined;
  if (d.stageCorners !== undefined && d.stageCorners !== null) {
    const c = d.stageCorners as Record<string, unknown>[];
    if (!Array.isArray(c) || c.length !== 4 || !c.every((p) => p && num(p.x, 0, 1) && num(p.y, 0, 1))) return null;
    stageCorners = c.map((p) => ({ x: p.x, y: p.y }));
  }
  let plan: unknown[] | undefined;
  if (d.plan != null) {
    if (!Array.isArray(d.plan) || d.plan.length > MAX_SNAPSHOTS) return null;
    plan = [];
    let previousEnd = 0;
    for (const section of d.plan) {
      if (!section || typeof section.id !== "string" || typeof section.name !== "string" ||
          !num(section.start, previousEnd, 86_400) || !num(section.end, 0, 86_400) ||
          section.end <= section.start || !Array.isArray(section.points) || section.points.length > MAX_POINTS) return null;
      const points = section.points.map(cleanPoint);
      if (points.some((point: unknown) => point === null)) return null;
      plan.push({ id: section.id.slice(0, 200), name: section.name.slice(0, 200), start: section.start, end: section.end, points });
      previousEnd = section.end;
    }
  }
  return { formations, ...(stageCorners ? { stageCorners } : {}), ...(plan ? { plan } : {}) };
}

export function cleanData(kind: AnalysisKind, data: unknown) {
  return kind === "highlights" ? cleanHighlights(data) : cleanFormations(data);
}

function isEmpty(kind: AnalysisKind, data: { segments?: unknown[]; formations?: unknown[]; plan?: unknown[] }) {
  return kind === "highlights" ? !data.segments?.length : !data.formations?.length && !data.plan?.length;
}

// ---------- อ่าน ----------

export interface KindResult {
  shared: unknown | null; // ผลหลัก
  final: boolean; // ผลหลักล็อกแล้วหรือยัง
  mine: unknown | null; // ที่ผู้ใช้คนนี้แก้เอง (null = ใช้ผลหลัก)
}
export type VideoAnalysis = Record<AnalysisKind, KindResult>;

const parse = (text: string | undefined) => {
  if (text === undefined) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** ผลของหลายคลิปในครั้งเดียว (ใช้ตอนเปิดเพลย์ลิสต์/Random Dance) */
export function getAnalysis(videoIds: string[], userId: number | null): Record<string, VideoAnalysis> {
  const ids = [...new Set(videoIds.filter((id) => VIDEO_ID_RE.test(id)))];
  const result: Record<string, VideoAnalysis> = {};
  for (const id of ids) {
    result[id] = {
      highlights: { shared: null, final: false, mine: null },
      formations: { shared: null, final: false, mine: null },
    };
  }
  if (!ids.length) return result;
  const marks = ids.map(() => "?").join(",");

  const shared = db
    .prepare(`SELECT video_id, kind, data, final, updated_by FROM shared_analysis WHERE video_id IN (${marks})`)
    .all(...ids) as { video_id: string; kind: AnalysisKind; data: string; final: number; updated_by: number | null }[];
  for (const row of shared) {
    const data = parse(row.data);
    if (row.kind === "formations") {
      result[row.video_id].formations.shared = originalSnapshots(data);
      // Older versions could publish a personal plan as the first shared result.
      if (userId !== null && row.updated_by === userId && Array.isArray(data?.plan)) {
        result[row.video_id].formations.mine = { formations: [], plan: data.plan };
      }
    } else {
      result[row.video_id][row.kind].shared = data;
    }
    result[row.video_id][row.kind].final = row.final === 1;
  }

  if (userId !== null) {
    const mine = db
      .prepare(`SELECT video_id, kind, data FROM user_analysis WHERE user_id = ? AND video_id IN (${marks})`)
      .all(userId, ...ids) as { video_id: string; kind: AnalysisKind; data: string }[];
    for (const row of mine) {
      const personal = parse(row.data);
      const entry = result[row.video_id][row.kind];
      const legacy = entry.mine as { plan?: unknown[] } | null;
      entry.mine = row.kind === "formations" && legacy?.plan && !Array.isArray(personal?.plan)
        ? { ...personal, formations: personal?.formations ?? [], plan: legacy.plan } : personal;
    }
  }
  for (const id of ids) {
    const formation = result[id].formations;
    formation.shared ??= bundledOriginal(id);
    formation.final = formation.shared !== null;
  }
  return result;
}

// ---------- เขียน ----------

export type SaveOutcome =
  | "shared-created" // กลายเป็นผลหลัก
  | "shared-updated" // อัปเดตผลหลัก (ผลอัตโนมัติที่ยังไม่ครบ หรือ admin แก้)
  | "personal" // เก็บเป็นของส่วนตัว
  | "personal-cleared" // ส่งค่าว่างมา = ลบของส่วนตัว (กลับไปใช้ผลหลัก)
  | "ignored" // ผลอัตโนมัติมาทีหลังผลหลักที่ล็อกแล้ว ไม่ต้องทำอะไร
  | "forbidden"; // ไม่มีสิทธิ์แก้ผลหลัก

const insertShared = db.prepare(
  `INSERT INTO shared_analysis (video_id, kind, data, final, created_by, updated_by, created_at, updated_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(video_id, kind) DO NOTHING`,
);
const updateSharedIfOpen = db.prepare(
  `UPDATE shared_analysis SET data = ?, final = ?, updated_by = ?, updated_at = ? WHERE video_id = ? AND kind = ? AND final = 0`,
);
const overwriteShared = db.prepare(
  `INSERT INTO shared_analysis (video_id, kind, data, final, created_by, updated_by, created_at, updated_at)
   VALUES (?, ?, ?, 1, ?, ?, ?, ?)
   ON CONFLICT(video_id, kind) DO UPDATE SET data = excluded.data, final = 1, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
);
const upsertPersonal = db.prepare(
  `INSERT INTO user_analysis (user_id, video_id, kind, data, updated_at) VALUES (?, ?, ?, ?, ?)
   ON CONFLICT(user_id, video_id, kind) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
);
const deletePersonal = db.prepare("DELETE FROM user_analysis WHERE user_id = ? AND video_id = ? AND kind = ?");
const deleteSharedRow = db.prepare("DELETE FROM shared_analysis WHERE video_id = ? AND kind = ?");

/** บันทึกตามกติกา (ทำใน transaction เดียว กันสองคนบันทึกชนกัน) */
export function getFinalHighlights(videoId: string): AutoSegment[] | null {
  const row = db.prepare("SELECT data FROM shared_analysis WHERE video_id = ? AND kind = 'highlights' AND final = 1")
    .get(videoId) as { data: string } | undefined;
  return parse(row?.data)?.segments ?? null;
}

// Keep server-produced metadata until the audio result is available. A locked
// main result can only be changed through the existing admin flow.
export function recordHighlightMetadata(videoId: string, result: HighlightsResponse) {
  const t = now();
  const text = JSON.stringify({ segments: result.segments, source: result.source });
  insertShared.run(videoId, "highlights", text, 0, null, null, t, t);
  finishAutomaticHighlights(videoId);
}

export const finishAutomaticHighlights = db.transaction((videoId: string, settled = false) => {
  const row = db.prepare("SELECT final, data FROM shared_analysis WHERE video_id = ? AND kind = 'highlights'")
    .get(videoId) as { final: number; data: string } | undefined;
  if (row?.final) return;
  const metadata = parse(row?.data) as Pick<HighlightsResponse, "segments" | "source"> | null;
  const audio = readWorkerCache(videoId)?.result as { status?: string; segments?: AutoSegment[]; engine?: string } | undefined;
  if (!settled && (!metadata || audio?.status !== "ready")) return;
  const options = { engine: audio?.engine, source: metadata?.source };
  const provisional = selectHighlightProposal(metadata?.segments ?? [], [], { ...options, pending: true });
  const proposal = selectHighlightProposal(metadata?.segments ?? [], audio?.segments ?? [], { ...options, pending: false });
  const segments = retainDisplayedHighlights(provisional, proposal);
  if (!segments.length) return;
  const data = JSON.stringify({ segments });
  const t = now();
  if (!insertShared.run(videoId, "highlights", data, 1, null, null, t, t).changes) {
    updateSharedIfOpen.run(data, 1, null, t, videoId, "highlights");
  }
});

export function saveFirstMetronome(videoId: string, bpm: number, firstBeatSec: number) {
  db.prepare("INSERT INTO shared_metronome VALUES (?, ?, ?) ON CONFLICT(video_id) DO NOTHING")
    .run(videoId, bpm, firstBeatSec);
}

export function getMainMetronome(videoIds: string[]) {
  const marks = videoIds.map(() => "?").join(",");
  // Bootstrap older clips from the tempo already measured by the audio worker.
  const rows = db.prepare(`
    SELECT video_id, bpm, first_beat_sec AS firstBeatSec FROM shared_metronome WHERE video_id IN (${marks})
    UNION ALL
    SELECT w.video_id, json_extract(w.result, '$.tempo.bpm'), json_extract(w.result, '$.tempo.firstBeatSec')
    FROM worker_cache w WHERE w.kind = 'audio' AND w.video_id IN (${marks})
      AND NOT EXISTS (SELECT 1 FROM shared_metronome m WHERE m.video_id = w.video_id)
  `).all(...videoIds, ...videoIds) as { video_id: string; bpm: number; firstBeatSec: number }[];
  return Object.fromEntries(rows.filter(({ bpm, firstBeatSec }) => num(bpm, 40, 240) && num(firstBeatSec, 0, 86_400))
    .map(({ video_id, bpm, firstBeatSec }) => [video_id, { bpm, offsetSec: firstBeatSec }]));
}

// ---------- admin แก้ BPM กลาง ----------

/** admin ตั้ง BPM กลาง (และจังหวะแรก) ของคลิป เก็บค่าเดิมเข้า metronome_history แล้วปิดรายงาน tempo-wrong เป็น fixed */
export const setOriginalMetronome = db.transaction((adminId: number, videoId: string, bpm: number, firstBeatSec: number, videoTitle = "") => {
  const t = now();
  const current = getMainMetronome([videoId])[videoId];
  if (current && Math.abs(current.bpm - bpm) < 1e-6 && Math.abs(current.offsetSec - firstBeatSec) < 1e-6) return false;
  if (current) {
    const title = videoTitle.trim().slice(0, 300) || (db.prepare("SELECT video_title FROM metronome_history WHERE video_id = ? AND video_title IS NOT NULL ORDER BY id DESC LIMIT 1")
      .get(videoId) as { video_title: string } | undefined)?.video_title || null;
    db.prepare("INSERT INTO metronome_history (video_id, bpm, first_beat_sec, video_title, replaced_at, replaced_by) VALUES (?, ?, ?, ?, ?, ?)")
      .run(videoId, current.bpm, current.offsetSec, title, t, adminId);
  }
  db.prepare(
    `INSERT INTO shared_metronome (video_id, bpm, first_beat_sec) VALUES (?, ?, ?)
     ON CONFLICT(video_id) DO UPDATE SET bpm = excluded.bpm, first_beat_sec = excluded.first_beat_sec`,
  ).run(videoId, bpm, firstBeatSec);
  db.prepare("UPDATE analysis_reports SET status = 'fixed', resolved_by = ?, resolved_at = ? WHERE status = 'open' AND video_id = ? AND reason = 'tempo-wrong'")
    .run(adminId, t, videoId);
  return true;
});

export function listMetronomeHistory(limit = 50) {
  return db.prepare(
    `SELECT h.id, h.video_id AS videoId, h.bpm, h.first_beat_sec AS firstBeatSec, h.replaced_at AS replacedAt, u.username AS replacedBy,
            COALESCE(h.video_title, (SELECT o.video_title FROM original_proposals o WHERE o.video_id = h.video_id AND o.video_title IS NOT NULL ORDER BY o.id DESC LIMIT 1)) AS videoTitle
     FROM metronome_history h LEFT JOIN users u ON u.id = h.replaced_by
     ORDER BY h.replaced_at DESC, h.id DESC LIMIT ?`,
  ).all(limit) as { id: number; videoId: string; bpm: number; firstBeatSec: number; replacedAt: number; replacedBy: string | null; videoTitle: string | null }[];
}

/** admin ย้อน BPM กลางกลับเป็นค่าในประวัติ (ค่าปัจจุบันเก็บเข้าประวัติก่อน จึงย้อนซ้ำได้) */
export function revertMetronome(adminId: number, historyId: number) {
  const row = db.prepare("SELECT video_id, bpm, first_beat_sec FROM metronome_history WHERE id = ?").get(historyId) as
    | { video_id: string; bpm: number; first_beat_sec: number }
    | undefined;
  if (!row) return null;
  setOriginalMetronome(adminId, row.video_id, row.bpm, row.first_beat_sec);
  return { videoId: row.video_id };
}

function originalSnapshots(data: unknown) {
  const input = data as { formations?: unknown; stageCorners?: unknown } | null;
  const clean = cleanFormations({ formations: input?.formations, stageCorners: input?.stageCorners });
  if (!clean?.formations.some((frame) => (frame as { points: unknown[] }).points.length > 0)) return null;
  return { formations: clean.formations, ...(clean.stageCorners ? { stageCorners: clean.stageCorners } : {}) };
}

function bundledOriginal(videoId: string) {
  return originalSnapshots((recommendedSeed.formations as Record<string, unknown>)[videoId]);
}

function sharedFormationRow(videoId: string) {
  return db.prepare("SELECT data, updated_by FROM shared_analysis WHERE video_id = ? AND kind = 'formations'")
    .get(videoId) as { data: string; updated_by: number | null } | undefined;
}

/** Original จากชุดเริ่มต้น (data/recommended-playlists.json) ของคลิปที่ยังไม่มีแถวใน shared_analysis */
export function readBundledOriginal(videoId: string, kind: AnalysisKind): { formations?: unknown[]; segments?: unknown[] } | null {
  if (kind === "formations") return bundledOriginal(videoId) ?? null;
  const segments = (recommendedSeed.highlights as Record<string, { segments?: unknown[] }>)[videoId]?.segments;
  return Array.isArray(segments) && segments.length ? { segments } : null;
}

export function readOriginalFormation(videoId: string) {
  return originalSnapshots(parse(sharedFormationRow(videoId)?.data)) ?? bundledOriginal(videoId);
}

export const saveFirstAutomaticFormation = db.transaction((videoId: string, data: unknown, userId: number | null) => {
  const row = sharedFormationRow(videoId);
  const previous = parse(row?.data);
  const original = originalSnapshots(previous) ?? bundledOriginal(videoId);
  if (original) return original;
  const automatic = originalSnapshots(data);
  if (!automatic) return null;
  const t = now();
  if (row) {
    if (row.updated_by !== null && Array.isArray(previous?.plan)) {
      const personalRow = db.prepare("SELECT data FROM user_analysis WHERE user_id = ? AND video_id = ? AND kind = 'formations'")
        .get(row.updated_by, videoId) as { data: string } | undefined;
      const personal = parse(personalRow?.data);
      if (!Array.isArray(personal?.plan)) {
        upsertPersonal.run(row.updated_by, videoId, "formations", JSON.stringify({
          ...personal, formations: personal?.formations ?? [], plan: previous.plan,
        }), t);
      }
    }
    deleteSharedRow.run(videoId, "formations");
  }
  insertShared.run(videoId, "formations", JSON.stringify(automatic), 1, userId, userId, t, t);
  return automatic;
});

export const saveAnalysis = db.transaction(
  (
    user: { id: number; admin: boolean },
    videoId: string,
    kind: AnalysisKind,
    data: { segments?: unknown[]; formations?: unknown[]; plan?: unknown[] },
    mode: SaveMode,
  ): SaveOutcome => {
    if (kind === "formations" && mode !== "manual") return "forbidden";
    const text = JSON.stringify(data);
    const t = now();

    if (mode === "shared") {
      if (!user.admin) return "forbidden";
      // Keep the replaced Original so an admin edit can be reverted from the admin page.
      const previous = (db.prepare("SELECT data FROM shared_analysis WHERE video_id = ? AND kind = ?").get(videoId, kind) as { data: string } | undefined)?.data
        ?? (readBundledOriginal(videoId, kind) ? JSON.stringify(readBundledOriginal(videoId, kind)) : null);
      if (previous) db.prepare("INSERT INTO original_history (video_id, kind, data, replaced_at, replaced_by, proposal_id) VALUES (?, ?, ?, ?, ?, NULL)")
        .run(videoId, kind, previous, t, user.id);
      overwriteShared.run(videoId, kind, text, user.id, user.id, t, t);
      return "shared-updated";
    }

    if (kind === "highlights") {
      if (mode === "manual") {
        upsertPersonal.run(user.id, videoId, kind, text, t);
        return "personal";
      }
      // ผลอัตโนมัติ: สร้างผลหลักถ้ายังไม่มี หรืออัปเดตถ้ายังไม่ล็อก
      if (isEmpty(kind, data) && mode === "auto") return "ignored"; // ผลขั้นแรกที่ว่าง รอผลถัดไป
      const final = mode === "auto-final" ? 1 : 0;
      if (insertShared.run(videoId, kind, text, final, user.id, user.id, t, t).changes) return "shared-created";
      if (updateSharedIfOpen.run(text, final, user.id, t, videoId, kind).changes) return "shared-updated";
      return "ignored";
    }

    if (isEmpty(kind, data) && !Array.isArray(data.plan)) {
      // ฟอร์เมชันว่าง + มุมเวทีใหม่ = กำลังตั้งมุมเวที ยังไม่วิเคราะห์ → เก็บเป็นของส่วนตัว (ไม่นับเป็นผลหลักเด็ดขาด)
      if ((data as { stageCorners?: unknown[] }).stageCorners?.length === 4) {
        upsertPersonal.run(user.id, videoId, kind, text, t);
        return "personal";
      }
      deletePersonal.run(user.id, videoId, kind);
      return "personal-cleared";
    }
    upsertPersonal.run(user.id, videoId, kind, text, t);
    return "personal";
  },
);

/** รีเซ็ต: ลบส่วนที่ผู้ใช้แก้เอง กลับไปใช้ผลหลัก */
export const resetPersonal = db.transaction((userId: number, videoId: string, kind: AnalysisKind) => {
  deletePersonal.run(userId, videoId, kind);
  if (kind !== "formations") return;
  const row = sharedFormationRow(videoId);
  const legacy = parse(row?.data);
  if (row?.updated_by !== userId || !Array.isArray(legacy?.plan)) return;
  const original = originalSnapshots(legacy);
  if (original) {
    db.prepare("UPDATE shared_analysis SET data = ? WHERE video_id = ? AND kind = 'formations'")
      .run(JSON.stringify(original), videoId);
  } else {
    deleteSharedRow.run(videoId, "formations");
  }
});

function clearAudioDefaults(videoId: string) {
  db.prepare("DELETE FROM worker_cache WHERE video_id = ?").run(videoId);
  db.prepare("DELETE FROM shared_metronome WHERE video_id = ?").run(videoId);
}

/** admin ลบผลหลัก เพื่อให้วิเคราะห์/บันทึกใหม่ (ลบผลดิบจาก worker ของคลิปนี้ด้วย ถ้าเป็นไฮไลต์) */
export const deleteShared = db.transaction((videoId: string, kind: AnalysisKind) => {
  deleteSharedRow.run(videoId, kind);
  if (kind === "highlights") clearAudioDefaults(videoId);
});

// ---------- ผลดิบจาก worker (ใช้โดย audio-highlights และการวิเคราะห์ล่วงหน้า) ----------

export function readWorkerCache(videoId: string): { engine: string; result: unknown } | null {
  const row = db.prepare("SELECT engine, result FROM worker_cache WHERE video_id = ? AND kind = 'audio'").get(videoId) as
    | { engine: string; result: string }
    | undefined;
  if (!row) return null;
  const result = parse(row.result);
  return result ? { engine: row.engine, result } : null;
}

export function writeWorkerCache(videoId: string, engine: string, result: unknown) {
  db.prepare(
    `INSERT INTO worker_cache (video_id, kind, engine, result, created_at) VALUES (?, 'audio', ?, ?, ?)
     ON CONFLICT(video_id, kind) DO UPDATE SET engine = excluded.engine, result = excluded.result, created_at = excluded.created_at`,
  ).run(videoId, engine, JSON.stringify(result), now());
}

// ---------- รายงานปัญหา ----------

export const REPORT_REASONS = ["highlights-wrong", "highlights-missing", "tempo-wrong", "formation-wrong", "other"] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];
export const isReason = (r: unknown): r is ReportReason => typeof r === "string" && (REPORT_REASONS as readonly string[]).includes(r);
const REPORTS_PER_DAY = 20; // กันคนเดียวส่งรายงานรัว ๆ

/** เหตุผลนี้เกี่ยวกับผลหลักประเภทไหน (ใช้ตอน admin กดลบผลหลัก) */
export const reasonKind = (r: ReportReason): AnalysisKind | null =>
  r === "formation-wrong" ? "formations" : r === "other" ? null : "highlights";

export function createReport(userId: number, videoId: string, reason: ReportReason, note: string, videoTitle = ""): "created" | "duplicate" | "too-many" {
  const recent = db
    .prepare("SELECT COUNT(*) AS n FROM analysis_reports WHERE user_id = ? AND created_at > ?")
    .get(userId, now() - 86_400) as { n: number };
  if (recent.n >= REPORTS_PER_DAY) return "too-many";
  const r = db
    .prepare(
      `INSERT INTO analysis_reports (video_id, reason, note, video_title, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT DO NOTHING`,
    )
    .run(videoId, reason, note.trim().slice(0, 500) || null, videoTitle.trim().slice(0, 300) || null, userId, now());
  return r.changes ? "created" : "duplicate";
}

export interface ReportGroup {
  videoId: string;
  reason: ReportReason;
  count: number; // จำนวนคนที่รายงาน
  lastAt: number;
  videoTitle: string | null;
  notes: { username: string; note: string; at: number }[]; // รายละเอียดล่าสุดไม่เกิน 5 รายการ
}

/** รายงานที่ยังเปิดอยู่ รวมตามคลิป + เหตุผล เรียงจากคนรายงานมากสุด */
export function listOpenReports(): ReportGroup[] {
  const groups = db
    .prepare(
      `SELECT video_id, reason, COUNT(*) AS count, MAX(created_at) AS last_at, MAX(video_title) AS video_title
       FROM analysis_reports WHERE status = 'open'
       GROUP BY video_id, reason ORDER BY count DESC, last_at DESC LIMIT 200`,
    )
    .all() as { video_id: string; reason: ReportReason; count: number; last_at: number; video_title: string | null }[];
  const notesStmt = db.prepare(
    `SELECT u.username AS username, r.note AS note, r.created_at AS at
     FROM analysis_reports r JOIN users u ON u.id = r.user_id
     WHERE r.status = 'open' AND r.video_id = ? AND r.reason = ? AND r.note IS NOT NULL
     ORDER BY r.created_at DESC LIMIT 5`,
  );
  return groups.map((g) => ({
    videoId: g.video_id,
    reason: g.reason,
    count: g.count,
    lastAt: g.last_at,
    videoTitle: g.video_title,
    notes: notesStmt.all(g.video_id, g.reason) as ReportGroup["notes"],
  }));
}

/** admin จัดการรายงาน: dismiss = ผลถูกแล้ว ปิดรายงาน / reset-audio = ลบผลวิเคราะห์เสียง (BPM) ให้ระบบวิเคราะห์ใหม่ แล้วปิดรายงาน */
export const resolveReports = db.transaction(
  (adminId: number, videoId: string, reason: ReportReason, action: "dismiss" | "reset-audio", adminNote = ""): number => {
    if (action === "reset-audio") clearAudioDefaults(videoId);
    return db
      .prepare(
        `UPDATE analysis_reports SET status = ?, resolved_by = ?, resolved_at = ?, admin_note = ?
         WHERE status = 'open' AND video_id = ? AND reason = ?`,
      )
      .run(action === "reset-audio" ? "reset" : "dismissed", adminId, now(), adminNote.trim().slice(0, 300) || null, videoId, reason).changes;
  },
);

// ---------- admin ใช้ผลของตัวเองเป็นผลหลัก ----------

const KIND_REASONS: Record<AnalysisKind, ReportReason[]> = {
  highlights: ["highlights-wrong", "highlights-missing"],
  formations: ["formation-wrong"],
};

/**
 * ยกผลส่วนตัวของ admin ขึ้นเป็นผลหลัก เฉพาะหัวข้อที่เลือก แล้วปิดรายงานของหัวข้อนั้นเป็น "fixed"
 * หัวข้อที่ admin ยังไม่ได้แก้เอง (ไม่มีผลส่วนตัว) จะถูกข้ามและบอกกลับใน missing
 */
export const promotePersonal = db.transaction(
  (adminId: number, videoId: string, kinds: AnalysisKind[]) => {
    const promoted: AnalysisKind[] = [];
    const missing: AnalysisKind[] = [];
    let closed = 0;
    for (const kind of [...new Set(kinds)]) {
      if (kind === "formations") {
        missing.push(kind);
        continue;
      }
      const row = db
        .prepare("SELECT data FROM user_analysis WHERE user_id = ? AND video_id = ? AND kind = ?")
        .get(adminId, videoId, kind) as { data: string } | undefined;
      if (!row) {
        missing.push(kind);
        continue;
      }
      const t = now();
      overwriteShared.run(videoId, kind, row.data, adminId, adminId, t, t);
      deletePersonal.run(adminId, videoId, kind); // ของ admin = ผลหลักแล้ว
      const reasons = KIND_REASONS[kind];
      closed += db
        .prepare(
          `UPDATE analysis_reports SET status = 'fixed', resolved_by = ?, resolved_at = ?
           WHERE status = 'open' AND video_id = ? AND reason IN (${reasons.map(() => "?").join(",")})`,
        )
        .run(adminId, t, videoId, ...reasons).changes;
      promoted.push(kind);
    }
    return { promoted, missing, closed };
  },
);
