// lib/original-proposals.ts — เสนอโปรเจกต์ของผู้ใช้ให้เป็น Original ของคลิป (ใช้เฉพาะฝั่งเซิร์ฟเวอร์)
//
// กติกา
//   - ผู้ใช้ที่ล็อกอินเสนอโปรเจกต์ได้ (ฟอร์เมชัน และไฮไลต์ถ้าโปรเจกต์มีของตัวเอง) ค้างรอได้ 1 รายการต่อคลิป
//     เสนอซ้ำ = แทนข้อเสนอที่ค้างอยู่ ข้อเสนอเก็บสำเนา ณ ตอนที่เสนอ แก้โปรเจกต์ต่อไม่กระทบ
//   - admin อนุมัติ → แทน Original ของคลิป, admin ใช้โปรเจกต์ตัวเอง = เสนอแล้วอนุมัติทันที
//   - ทุกครั้งที่ Original ถูกแทน เก็บฉบับเดิมไว้ใน original_history ให้ admin ย้อนกลับได้ (การย้อนกลับก็เก็บประวัติด้วย)
//   - ฟอร์เมชันในโปรเจกต์เป็นช่วง (section) ส่วน Original เป็นจุดตามเวลา → แปลงเป็นจุดที่เวลาเริ่มของแต่ละช่วง
import { db } from "./db";
import { cleanData, readBundledOriginal, VIDEO_ID_RE, type AnalysisKind } from "./analysis-store";

const now = () => Math.floor(Date.now() / 1000);
const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

const KIND_REASONS: Record<AnalysisKind, string[]> = {
  highlights: ["highlights-wrong", "highlights-missing"],
  formations: ["formation-wrong"],
};

type Plan = { start: number; points: unknown[] }[];

export interface ProposalInput {
  videoId?: unknown;
  videoTitle?: unknown;
  projectName?: unknown;
  plan?: unknown;
  highlights?: unknown;
  stageCorners?: unknown;
  note?: unknown;
}

/** ตรวจและแปลงข้อมูลที่เสนอ คืน null ถ้าไม่มีอะไรใช้ได้ */
export function cleanProposal(input: ProposalInput) {
  const videoId = typeof input.videoId === "string" && VIDEO_ID_RE.test(input.videoId) ? input.videoId : null;
  if (!videoId) return null;
  let formations: string | null = null;
  if (Array.isArray(input.plan) && input.plan.length) {
    const checked = cleanData("formations", { formations: [], plan: input.plan }) as { plan?: Plan } | null;
    const snapshots = (checked?.plan ?? []).filter((section) => section.points.length)
      .map((section) => ({ time: section.start, points: section.points }));
    const original = snapshots.length ? cleanData("formations", {
      formations: snapshots,
      ...(Array.isArray(input.stageCorners) ? { stageCorners: input.stageCorners } : {}),
    }) : null;
    if (original) formations = JSON.stringify(original);
  }
  let highlights: string | null = null;
  if (Array.isArray(input.highlights) && input.highlights.length) {
    const checked = cleanData("highlights", { segments: input.highlights });
    if (checked) highlights = JSON.stringify(checked);
  }
  if (!formations && !highlights) return null;
  return {
    videoId,
    videoTitle: str(input.videoTitle, 300) || null,
    projectName: str(input.projectName, 200) || videoId,
    note: str(input.note, 500) || null,
    formations,
    highlights,
  };
}

/** เสนอ (หรือแทนข้อเสนอที่ค้างอยู่ของคนเดิมในคลิปเดิม) คืน id ข้อเสนอ */
export const submitProposal = db.transaction((userId: number, proposal: NonNullable<ReturnType<typeof cleanProposal>>) => {
  db.prepare("UPDATE original_proposals SET status = 'withdrawn', resolved_by = ?, resolved_at = ? WHERE user_id = ? AND video_id = ? AND status = 'pending'")
    .run(userId, now(), userId, proposal.videoId);
  return Number(db.prepare(
    `INSERT INTO original_proposals (video_id, user_id, project_name, video_title, formations, highlights, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(proposal.videoId, userId, proposal.projectName, proposal.videoTitle, proposal.formations, proposal.highlights, proposal.note, now())
    .lastInsertRowid);
});

function replaceOriginal(adminId: number, videoId: string, kind: AnalysisKind, data: string, proposalId: number | null) {
  const t = now();
  const row = db.prepare("SELECT data FROM shared_analysis WHERE video_id = ? AND kind = ?").get(videoId, kind) as { data: string } | undefined;
  // Starter clips keep their Original in data/recommended-playlists.json until it is first replaced.
  const bundled = row ? null : readBundledOriginal(videoId, kind);
  const current = row ?? (bundled ? { data: JSON.stringify(bundled) } : undefined);
  if (current) {
    db.prepare("INSERT INTO original_history (video_id, kind, data, replaced_at, replaced_by, proposal_id) VALUES (?, ?, ?, ?, ?, ?)")
      .run(videoId, kind, current.data, t, adminId, proposalId);
  }
  let next = data;
  if (kind === "formations" && current) {
    // Keep the existing floor corners when the proposal has none.
    try {
      const incoming = JSON.parse(data);
      const previous = JSON.parse(current.data);
      if (!incoming.stageCorners && previous?.stageCorners) next = JSON.stringify({ ...incoming, stageCorners: previous.stageCorners });
    } catch { /* keep incoming */ }
  }
  db.prepare(
    `INSERT INTO shared_analysis (video_id, kind, data, final, created_by, updated_by, created_at, updated_at)
     VALUES (?, ?, ?, 1, ?, ?, ?, ?)
     ON CONFLICT(video_id, kind) DO UPDATE SET data = excluded.data, final = 1, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
  ).run(videoId, kind, next, adminId, adminId, t, t);
  const reasons = KIND_REASONS[kind];
  db.prepare(`UPDATE analysis_reports SET status = 'fixed', resolved_by = ?, resolved_at = ?
    WHERE status = 'open' AND video_id = ? AND reason IN (${reasons.map(() => "?").join(",")})`).run(adminId, t, videoId, ...reasons);
}

type ProposalRow = {
  id: number; video_id: string; user_id: number; project_name: string; video_title: string | null;
  formations: string | null; highlights: string | null; note: string | null; status: string; created_at: number;
};

/** admin อนุมัติ: แทน Original ด้วยข้อเสนอ คืนหัวข้อที่ถูกแทน */
export const approveProposal = db.transaction((adminId: number, proposalId: number, adminNote = "") => {
  const row = db.prepare("SELECT * FROM original_proposals WHERE id = ?").get(proposalId) as ProposalRow | undefined;
  if (!row || row.status !== "pending") return null;
  const replaced: AnalysisKind[] = [];
  if (row.formations) { replaceOriginal(adminId, row.video_id, "formations", row.formations, row.id); replaced.push("formations"); }
  if (row.highlights) { replaceOriginal(adminId, row.video_id, "highlights", row.highlights, row.id); replaced.push("highlights"); }
  db.prepare("UPDATE original_proposals SET status = 'approved', resolved_by = ?, resolved_at = ?, admin_note = ? WHERE id = ?")
    .run(adminId, now(), str(adminNote, 300) || null, row.id);
  return { videoId: row.video_id, replaced };
});

export function resolveProposal(userId: number, proposalId: number, action: "reject" | "withdraw", admin: boolean, adminNote = "") {
  const row = db.prepare("SELECT user_id, status FROM original_proposals WHERE id = ?").get(proposalId) as { user_id: number; status: string } | undefined;
  if (!row || row.status !== "pending") return false;
  if (action === "reject" && !admin) return false;
  if (action === "withdraw" && row.user_id !== userId) return false;
  db.prepare("UPDATE original_proposals SET status = ?, resolved_by = ?, resolved_at = ?, admin_note = ? WHERE id = ?")
    .run(action === "reject" ? "rejected" : "withdrawn", userId, now(), action === "reject" ? str(adminNote, 300) || null : null, proposalId);
  return true;
}

const parse = (text: string | null) => { try { return text ? JSON.parse(text) : null; } catch { return null; } };

/** admin: ข้อเสนอที่รออยู่ พร้อม Original ปัจจุบันไว้เทียบ */
export function listPendingProposals() {
  const rows = db.prepare(
    `SELECT p.*, u.username FROM original_proposals p JOIN users u ON u.id = p.user_id
     WHERE p.status = 'pending' ORDER BY p.created_at`,
  ).all() as (ProposalRow & { username: string })[];
  const current = db.prepare("SELECT kind, data FROM shared_analysis WHERE video_id = ?");
  return rows.map((row) => {
    const original: Record<string, unknown> = Object.fromEntries((current.all(row.video_id) as { kind: string; data: string }[]).map((item) => [item.kind, parse(item.data)]));
    for (const kind of ["formations", "highlights"] as const) original[kind] ??= readBundledOriginal(row.video_id, kind);
    return {
      id: row.id, videoId: row.video_id, videoTitle: row.video_title, projectName: row.project_name, note: row.note,
      username: row.username, createdAt: row.created_at,
      formations: parse(row.formations), highlights: parse(row.highlights),
      original: { formations: original.formations ?? null, highlights: original.highlights ?? null },
    };
  });
}

/** ผู้ใช้: ข้อเสนอที่ค้างอยู่ของตัวเองในคลิปนี้ */
export function myPendingProposal(userId: number, videoId: string) {
  const row = db.prepare("SELECT id, project_name AS projectName, created_at AS createdAt FROM original_proposals WHERE user_id = ? AND video_id = ? AND status = 'pending'")
    .get(userId, videoId) as { id: number; projectName: string; createdAt: number } | undefined;
  return row ?? null;
}

/** admin: Original ที่ถูกแทนล่าสุด (ทุกคลิป) */
export function listOriginalHistory(limit = 50) {
  return (db.prepare(
    `SELECT h.id, h.video_id AS videoId, h.kind, h.replaced_at AS replacedAt, u.username AS replacedBy,
            p.project_name AS projectName,
            COALESCE(p.video_title, (SELECT o.video_title FROM original_proposals o
              WHERE o.video_id = h.video_id AND o.video_title IS NOT NULL ORDER BY o.id DESC LIMIT 1)) AS videoTitle
     FROM original_history h LEFT JOIN users u ON u.id = h.replaced_by LEFT JOIN original_proposals p ON p.id = h.proposal_id
     ORDER BY h.replaced_at DESC, h.id DESC LIMIT ?`,
  ).all(limit)) as { id: number; videoId: string; kind: AnalysisKind; replacedAt: number; replacedBy: string | null; projectName: string | null; videoTitle: string | null }[];
}

/** admin: ย้อน Original กลับเป็นฉบับในประวัติ (ฉบับปัจจุบันถูกเก็บเข้าประวัติก่อน จึงย้อนซ้ำได้) */
export const revertOriginal = db.transaction((adminId: number, historyId: number) => {
  const row = db.prepare("SELECT video_id, kind, data FROM original_history WHERE id = ?").get(historyId) as { video_id: string; kind: AnalysisKind; data: string } | undefined;
  if (!row) return null;
  replaceOriginal(adminId, row.video_id, row.kind, row.data, null);
  return { videoId: row.video_id, kind: row.kind };
});

export type MyUpdate = {
  key: string; // "p<id>" ข้อเสนอ / "r<id>" รายงาน ใช้จำว่าผู้ใช้เห็นผลแล้ว
  kind: "proposal" | "report";
  videoId: string;
  videoTitle: string | null;
  subject: string; // ชื่อโปรเจกต์ (ข้อเสนอ) หรือเหตุผลที่รายงาน
  status: "pending" | "approved" | "rejected" | "open" | "fixed" | "dismissed" | "reset";
  createdAt: number;
  resolvedAt: number | null;
  adminNote: string | null;
};

const UPDATE_DAYS = 60;

/** ผู้ใช้: ข้อเสนอและรายงานของตัวเอง ที่ยังรออยู่ หรือมีผลภายใน 60 วัน (ไม่รวมข้อเสนอที่ถอนเอง และที่ admin ใช้ของตัวเองทันที) */
export function listMyUpdates(userId: number): MyUpdate[] {
  const since = now() - UPDATE_DAYS * 86_400;
  const proposals = db.prepare(
    `SELECT id, video_id, video_title, project_name, status, created_at, resolved_at, admin_note FROM original_proposals
     WHERE user_id = ? AND status != 'withdrawn' AND NOT (status = 'approved' AND resolved_by = user_id)
       AND (status = 'pending' OR resolved_at > ?)`,
  ).all(userId, since) as { id: number; video_id: string; video_title: string | null; project_name: string; status: MyUpdate["status"]; created_at: number; resolved_at: number | null; admin_note: string | null }[];
  const reports = db.prepare(
    `SELECT r.id, r.video_id, COALESCE(r.video_title, (SELECT o.video_title FROM original_proposals o
              WHERE o.video_id = r.video_id AND o.video_title IS NOT NULL ORDER BY o.id DESC LIMIT 1)) AS video_title,
            r.reason, r.status, r.created_at, r.resolved_at, r.admin_note
     FROM analysis_reports r WHERE r.user_id = ? AND (r.status = 'open' OR r.resolved_at > ?)`,
  ).all(userId, since) as { id: number; video_id: string; video_title: string | null; reason: string; status: MyUpdate["status"]; created_at: number; resolved_at: number | null; admin_note: string | null }[];
  return [
    ...proposals.map((p): MyUpdate => ({ key: `p${p.id}`, kind: "proposal", videoId: p.video_id, videoTitle: p.video_title, subject: p.project_name,
      status: p.status, createdAt: p.created_at, resolvedAt: p.resolved_at, adminNote: p.admin_note })),
    ...reports.map((r): MyUpdate => ({ key: `r${r.id}`, kind: "report", videoId: r.video_id, videoTitle: r.video_title, subject: r.reason,
      status: r.status, createdAt: r.created_at, resolvedAt: r.resolved_at, adminNote: r.admin_note })),
  ].sort((a, b) => (b.resolvedAt ?? b.createdAt) - (a.resolvedAt ?? a.createdAt));
}
