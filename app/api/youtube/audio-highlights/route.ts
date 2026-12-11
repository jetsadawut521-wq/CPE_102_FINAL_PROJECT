import { NextRequest, NextResponse } from "next/server";
import { getMainMetronome } from "@/lib/analysis-store";
import { cachedAudio, requestAudio } from "@/lib/audio-worker";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// ผลวิเคราะห์เสียง (ท่อนฮุค + BPM): ใช้ผลส่วนกลางถ้ามี ไม่มีค่อยส่งให้ worker (ผลที่ครบจะถูกเก็บให้คนต่อไป)
// การเรียก worker ย้ายไปอยู่ที่ lib/audio-worker.ts รูปแบบคำตอบเหมือนเดิมทุกอย่าง
export async function GET(req: NextRequest) {
  const videoId = req.nextUrl.searchParams.get("v") ?? "";
  if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) return NextResponse.json({ error: "id คลิปไม่ถูกต้อง" }, { status: 400 });
  if (req.nextUrl.searchParams.get("tempo") === "1") {
    const main = getMainMetronome([videoId])[videoId];
    if (main) return NextResponse.json({ status: "ready", tempo: { bpm: main.bpm, firstBeatSec: main.offsetSec } });
  }
  let cached = null;
  try {
    cached = await cachedAudio(videoId);
  } catch {
    /* ฐานข้อมูลมีปัญหา → ไปถาม worker ตามปกติ */
  }
  return NextResponse.json(cached ?? (await requestAudio(videoId, req.signal)));
}
