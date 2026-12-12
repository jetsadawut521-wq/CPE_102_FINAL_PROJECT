// (admin เท่านั้น)
// GET  /api/admin/reports → { reports: ReportGroup[] } รายงานที่ยังเปิดอยู่ รวมตามคลิป + เหตุผล
// POST /api/admin/reports body: { videoId, reason, action: "dismiss" | "reset-audio", note? }  note = ข้อความถึงคนที่รายงาน
//      dismiss = ผลถูกแล้ว ปิดรายงาน / reset-audio = ลบผลวิเคราะห์เสียง (BPM) ให้วิเคราะห์ใหม่ แล้วปิดรายงาน
// การแก้ไฮไลต์/ฟอร์เมชัน: admin ทำโปรเจกต์ที่ถูกต้อง แล้ว "ใช้เป็น Original (admin)" (POST /api/analysis/proposals, apply: true)
import { NextRequest, NextResponse } from "next/server";
import { isReason, listOpenReports, resolveReports, VIDEO_ID_RE } from "@/lib/analysis-store";
import { currentUser, isAdmin, sameOrigin } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function admin() {
  const user = await currentUser();
  return user && isAdmin(user.id) ? user : null;
}

export async function GET() {
  if (!(await admin())) return NextResponse.json({ error: "เฉพาะ admin" }, { status: 403 });
  return NextResponse.json({ reports: listOpenReports() });
}

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "คำขอไม่ถูกต้อง" }, { status: 403 });
  const user = await admin();
  if (!user) return NextResponse.json({ error: "เฉพาะ admin" }, { status: 403 });
  const body = await req.json().catch(() => null);
  const videoId = typeof body?.videoId === "string" ? body.videoId : "";
  if (!VIDEO_ID_RE.test(videoId) || !isReason(body?.reason) || !["dismiss", "reset-audio"].includes(body?.action)) {
    return NextResponse.json({ error: "คำขอไม่ถูกต้อง" }, { status: 400 });
  }
  const note = typeof body?.note === "string" ? body.note : "";
  const closed = resolveReports(user.id, videoId, body.reason, body.action, note);
  return NextResponse.json({ ok: true, closed });
}
