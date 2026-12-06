// lib/analysis-store.ts — ผลวิเคราะห์ไฮไลต์/ฟอร์เมชันที่เก็บส่วนกลาง (ใช้ได้เฉพาะฝั่งเซิร์ฟเวอร์)
//
// กติกา
//   highlights : ผลหลัก = ผลวิเคราะห์อัตโนมัติ ระบบอัปเดตได้จนวิเคราะห์ครบ (final) แล้วล็อก
//   formations : ผลหลัก = บันทึกแรก (ที่ไม่ว่าง) ของคลิป ล็อกทันที
//   ที่ผู้ใช้แก้เองเก็บแยกเป็นของคนนั้น (user_analysis) ลบทิ้ง = รีเซ็ตกลับผลหลัก
//   หลังล็อก แก้/ลบผลหลักได้เฉพาะ admin
import { db } from "./db";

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
  };
}

function cleanFormations(data: unknown): { formations: unknown[]; stageCorners?: unknown[] } | null {
  const d = data as { formations?: unknown; stageCorners?: unknown };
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
  return { formations, ...(stageCorners ? { stageCorners } : {}) };
}

export function cleanData(kind: AnalysisKind, data: unknown) {
  return kind === "highlights" ? cleanHighlights(data) : cleanFormations(data);
}

function isEmpty(kind: AnalysisKind, data: { segments?: unknown[]; formations?: unknown[] }) {
  return kind === "highlights" ? !data.segments?.length : !data.formations?.length;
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
    .prepare(`SELECT video_id, kind, data, final FROM shared_analysis WHERE video_id IN (${marks})`)
    .all(...ids) as { video_id: string; kind: AnalysisKind; data: string; final: number }[];
  for (const row of shared) {
    result[row.video_id][row.kind].shared = parse(row.data);
    result[row.video_id][row.kind].final = row.final === 1;
  }

  if (userId !== null) {
    const mine = db
      .prepare(`SELECT video_id, kind, data FROM user_analysis WHERE user_id = ? AND video_id IN (${marks})`)
      .all(userId, ...ids) as { video_id: string; kind: AnalysisKind; data: string }[];
    for (const row of mine) result[row.video_id][row.kind].mine = parse(row.data);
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
export const saveAnalysis = db.transaction(
  (
    user: { id: number; admin: boolean },
    videoId: string,
    kind: AnalysisKind,
    data: { segments?: unknown[]; formations?: unknown[] },
    mode: SaveMode,
  ): SaveOutcome => {
    const text = JSON.stringify(data);
    const t = now();

    if (mode === "shared") {
      if (!user.admin) return "forbidden";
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

    // formations: บันทึกแรกที่ไม่ว่าง = ผลหลัก ที่เหลือเป็นของส่วนตัว
    if (isEmpty(kind, data)) {
      // ฟอร์เมชันว่าง + มุมเวทีใหม่ = กำลังตั้งมุมเวที ยังไม่วิเคราะห์ → เก็บเป็นของส่วนตัว (ไม่นับเป็นผลหลักเด็ดขาด)
      if ((data as { stageCorners?: unknown[] }).stageCorners?.length === 4) {
        upsertPersonal.run(user.id, videoId, kind, text, t);
        return "personal";
      }
      deletePersonal.run(user.id, videoId, kind);
      return "personal-cleared";
    }
    if (insertShared.run(videoId, kind, text, 1, user.id, user.id, t, t).changes) {
      deletePersonal.run(user.id, videoId, kind); // ของผู้ใช้คนนี้ = ผลหลักแล้ว ไม่ต้องเก็บซ้ำ
      return "shared-created";
    }
    upsertPersonal.run(user.id, videoId, kind, text, t);
    return "personal";
  },
);

/** รีเซ็ต: ลบส่วนที่ผู้ใช้แก้เอง กลับไปใช้ผลหลัก */
export function resetPersonal(userId: number, videoId: string, kind: AnalysisKind) {
  deletePersonal.run(userId, videoId, kind);
}

/** admin ลบผลหลัก เพื่อให้วิเคราะห์/บันทึกใหม่ (ลบผลดิบจาก worker ของคลิปนี้ด้วย ถ้าเป็นไฮไลต์) */
export const deleteShared = db.transaction((videoId: string, kind: AnalysisKind) => {
  deleteSharedRow.run(videoId, kind);
  if (kind === "highlights") db.prepare("DELETE FROM worker_cache WHERE video_id = ?").run(videoId);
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

export function createReport(userId: number, videoId: string, reason: ReportReason, note: string): "created" | "duplicate" | "too-many" {
  const recent = db
    .prepare("SELECT COUNT(*) AS n FROM analysis_reports WHERE user_id = ? AND created_at > ?")
    .get(userId, now() - 86_400) as { n: number };
  if (recent.n >= REPORTS_PER_DAY) return "too-many";
  const r = db
    .prepare(
      `INSERT INTO analysis_reports (video_id, reason, note, user_id, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT DO NOTHING`,
    )
    .run(videoId, reason, note.trim().slice(0, 500) || null, userId, now());
  return r.changes ? "created" : "duplicate";
}

export interface ReportGroup {
  videoId: string;
  reason: ReportReason;
  count: number; // จำนวนคนที่รายงาน
  lastAt: number;
  notes: { username: string; note: string; at: number }[]; // รายละเอียดล่าสุดไม่เกิน 5 รายการ
}

/** รายงานที่ยังเปิดอยู่ รวมตามคลิป + เหตุผล เรียงจากคนรายงานมากสุด */
export function listOpenReports(): ReportGroup[] {
  const groups = db
    .prepare(
      `SELECT video_id, reason, COUNT(*) AS count, MAX(created_at) AS last_at
       FROM analysis_reports WHERE status = 'open'
       GROUP BY video_id, reason ORDER BY count DESC, last_at DESC LIMIT 200`,
    )
    .all() as { video_id: string; reason: ReportReason; count: number; last_at: number }[];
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
    notes: notesStmt.all(g.video_id, g.reason) as ReportGroup["notes"],
  }));
}

/** admin จัดการรายงาน: dismiss = ผลถูกแล้ว ปิดรายงาน / reset-audio = ลบผลวิเคราะห์เสียง (BPM) ให้ระบบวิเคราะห์ใหม่ แล้วปิดรายงาน */
export const resolveReports = db.transaction(
  (adminId: number, videoId: string, reason: ReportReason, action: "dismiss" | "reset-audio"): number => {
    if (action === "reset-audio") db.prepare("DELETE FROM worker_cache WHERE video_id = ?").run(videoId);
    return db
      .prepare(
        `UPDATE analysis_reports SET status = ?, resolved_by = ?, resolved_at = ?
         WHERE status = 'open' AND video_id = ? AND reason = ?`,
      )
      .run(action === "reset-audio" ? "reset" : "dismissed", adminId, now(), videoId, reason).changes;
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
