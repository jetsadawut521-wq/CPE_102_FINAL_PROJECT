// GET    /api/me/metronome/VIDEO_ID  → { value: { bpm: number | null, offsetSec: number } | null }
// PUT    /api/me/metronome/VIDEO_ID  body: { bpm: number | null, offsetSec: number }
// DELETE /api/me/metronome/VIDEO_ID  → ลบค่าส่วนตัว กลับไปใช้ค่ากลาง
// ค่ากลางมีแค่ BPM (shared_metronome) ตำแหน่งจังหวะและ BPM ที่ผู้ใช้ปรับเองเป็นของบัญชีนั้นเท่านั้น
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { VIDEO_ID_RE } from "@/lib/analysis-store";
import { currentUser, sameOrigin } from "@/lib/session";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ videoId: string }> };
const isNum = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { videoId } = await params;
  if (!VIDEO_ID_RE.test(videoId)) return NextResponse.json({ error: "id คลิปไม่ถูกต้อง" }, { status: 400 });
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "ต้องเข้าสู่ระบบก่อน" }, { status: 401 });
  const row = db.prepare("SELECT bpm, offset_sec FROM user_metronome WHERE user_id = ? AND video_id = ?")
    .get(user.id, videoId) as { bpm: number | null; offset_sec: number } | undefined;
  return NextResponse.json({ value: row ? { bpm: row.bpm, offsetSec: row.offset_sec } : null });
}

export async function PUT(req: NextRequest, { params }: Ctx) {
  const { videoId } = await params;
  if (!VIDEO_ID_RE.test(videoId)) return NextResponse.json({ error: "id คลิปไม่ถูกต้อง" }, { status: 400 });
  if (!sameOrigin(req)) return NextResponse.json({ error: "คำขอไม่ถูกต้อง" }, { status: 403 });
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "ต้องเข้าสู่ระบบก่อน" }, { status: 401 });
  const body = await req.json().catch(() => null) as { bpm?: unknown; offsetSec?: unknown } | null;
  const bpm = body?.bpm === null || body?.bpm === undefined ? null : body.bpm;
  if ((bpm !== null && !isNum(bpm, 20, 400)) || !isNum(body?.offsetSec, -600, 86_400)) {
    return NextResponse.json({ error: "ค่าเมโทรนอมไม่ถูกต้อง" }, { status: 400 });
  }
  db.prepare(
    `INSERT INTO user_metronome (user_id, video_id, bpm, offset_sec, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id, video_id) DO UPDATE SET bpm = excluded.bpm, offset_sec = excluded.offset_sec, updated_at = excluded.updated_at`,
  ).run(user.id, videoId, bpm, body!.offsetSec, Math.floor(Date.now() / 1000));
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: NextRequest, { params }: Ctx) {
  const { videoId } = await params;
  if (!VIDEO_ID_RE.test(videoId)) return NextResponse.json({ error: "id คลิปไม่ถูกต้อง" }, { status: 400 });
  if (!sameOrigin(req)) return NextResponse.json({ error: "คำขอไม่ถูกต้อง" }, { status: 403 });
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "ต้องเข้าสู่ระบบก่อน" }, { status: 401 });
  db.prepare("DELETE FROM user_metronome WHERE user_id = ? AND video_id = ?").run(user.id, videoId);
  return NextResponse.json({ ok: true });
}
