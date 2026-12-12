// (admin เท่านั้น)
// PUT /api/analysis/metronome/VIDEO_ID  body: { bpm, firstBeatSec, videoTitle? } → แก้ BPM กลางของคลิป
//     ค่าเดิมเก็บใน metronome_history (ย้อนได้ที่ /admin/reports) และรายงาน "tempo-wrong" ของคลิปนี้ปิดเป็น fixed
//     ค่าส่วนตัวของผู้ใช้ (user_metronome) ไม่ถูกแตะ คนที่ไม่ได้ตั้ง BPM เองจะเห็นค่ากลางใหม่
import { NextRequest, NextResponse } from "next/server";
import { setOriginalMetronome, VIDEO_ID_RE } from "@/lib/analysis-store";
import { currentUser, isAdmin, sameOrigin } from "@/lib/session";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ videoId: string }> };
const isNum = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;

export async function PUT(req: NextRequest, { params }: Ctx) {
  const { videoId } = await params;
  if (!VIDEO_ID_RE.test(videoId) || !sameOrigin(req)) return NextResponse.json({ error: "invalid-request" }, { status: 400 });
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "login-required" }, { status: 401 });
  if (!isAdmin(user.id)) return NextResponse.json({ error: "admin-only" }, { status: 403 });
  const body = await req.json().catch(() => null) as { bpm?: unknown; firstBeatSec?: unknown; videoTitle?: unknown } | null;
  if (!isNum(body?.bpm, 40, 240) || !isNum(body?.firstBeatSec, 0, 86_400)) return NextResponse.json({ error: "invalid-request" }, { status: 400 });
  const title = typeof body?.videoTitle === "string" ? body.videoTitle : "";
  return NextResponse.json({ ok: true, changed: setOriginalMetronome(user.id, videoId, body!.bpm as number, body!.firstBeatSec as number, title) });
}
