// GET /api/analysis?ids=VIDEO1,VIDEO2,...  (สูงสุด 50 คลิป)
// → { isAdmin, results: { [videoId]: { highlights: {shared, final, mine}, formations: {shared, final, mine} } } }
// shared = ผลหลักที่ทุกคนใช้ร่วมกัน, mine = ที่ผู้ใช้คนนี้แก้เอง (null = ใช้ผลหลัก)
import { NextRequest, NextResponse } from "next/server";
import { getAnalysis, getMainMetronome, VIDEO_ID_RE } from "@/lib/analysis-store";
import { currentUser, isAdmin } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const user = await currentUser();
  const ids = (req.nextUrl.searchParams.get("ids") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!ids.length || ids.length > 50 || !ids.every((id) => VIDEO_ID_RE.test(id))) {
    return NextResponse.json({ error: "รายการคลิปไม่ถูกต้อง (1-50 คลิป)" }, { status: 400 });
  }
  return NextResponse.json({
    isAdmin: user !== null && isAdmin(user.id),
    results: getAnalysis(ids, user?.id ?? null),
    metronome: getMainMetronome(ids),
  }, { headers: { "Cache-Control": "private, no-store" } });
}
