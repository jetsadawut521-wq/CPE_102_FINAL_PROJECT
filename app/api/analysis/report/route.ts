// POST /api/analysis/report  body: { videoId, reason, note?, videoTitle? }
// reason: highlights-wrong | highlights-missing | tempo-wrong | formation-wrong | other
// ระบบไม่ทำอะไรกับผลหลักเอง รอ admin ตรวจที่ /admin/reports
import { NextRequest, NextResponse } from "next/server";
import { createReport, isReason, VIDEO_ID_RE } from "@/lib/analysis-store";
import { currentUser, sameOrigin } from "@/lib/session";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "คำขอไม่ถูกต้อง" }, { status: 403 });
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "ต้องเข้าสู่ระบบก่อน" }, { status: 401 });
  const body = await req.json().catch(() => null);
  const videoId = typeof body?.videoId === "string" ? body.videoId : "";
  const note = typeof body?.note === "string" ? body.note : "";
  if (!VIDEO_ID_RE.test(videoId) || !isReason(body?.reason)) return NextResponse.json({ error: "ข้อมูลรายงานไม่ถูกต้อง" }, { status: 400 });

  const videoTitle = typeof body?.videoTitle === "string" ? body.videoTitle : "";
  const result = createReport(user.id, videoId, body.reason, note, videoTitle);
  if (result === "too-many") return NextResponse.json({ error: "วันนี้รายงานครบจำนวนแล้ว ลองใหม่พรุ่งนี้" }, { status: 429 });
  if (result === "duplicate") return NextResponse.json({ ok: true, message: "คุณรายงานเรื่องนี้ไว้แล้ว รอ admin ตรวจสอบ" });
  return NextResponse.json({ ok: true, message: "ส่งรายงานแล้ว ขอบคุณครับ" }, { status: 201 });
}
