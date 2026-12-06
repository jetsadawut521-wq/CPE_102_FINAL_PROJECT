// POST /api/analysis/prefetch  body: { videoId }
// สั่งวิเคราะห์เสียงล่วงหน้าแบบเบื้องหลัง (เรียกตอนเพิ่มคลิปเข้าเพลย์ลิสต์/กดหัวใจ) ทีละคลิป ไม่ต้องรอผล
import { NextRequest, NextResponse } from "next/server";
import { VIDEO_ID_RE } from "@/lib/analysis-store";
import { prefetchAudio } from "@/lib/audio-worker";
import { currentUser, sameOrigin } from "@/lib/session";

export const runtime = "nodejs";

// จำกัดคนละไม่เกิน 30 คลิปต่อชั่วโมง (เก็บในหน่วยความจำ รีสตาร์ตแล้วรีเซ็ต)
const LIMIT = 30;
const WINDOW_MS = 60 * 60 * 1000;
const usage = new Map<number, number[]>();

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "คำขอไม่ถูกต้อง" }, { status: 403 });
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "ต้องเข้าสู่ระบบก่อน" }, { status: 401 });
  const body = await req.json().catch(() => null);
  const videoId = typeof body?.videoId === "string" ? body.videoId : "";
  if (!VIDEO_ID_RE.test(videoId)) return NextResponse.json({ error: "id คลิปไม่ถูกต้อง" }, { status: 400 });

  const recent = (usage.get(user.id) ?? []).filter((t) => Date.now() - t < WINDOW_MS);
  if (recent.length >= LIMIT) return NextResponse.json({ status: "rate-limited" }, { status: 429 });
  recent.push(Date.now());
  usage.set(user.id, recent);

  return NextResponse.json({ status: await prefetchAudio(videoId) });
}
