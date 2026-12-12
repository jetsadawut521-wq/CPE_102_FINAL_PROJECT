// GET /api/me/updates → { updates: MyUpdate[] } ข้อเสนอ Original และรายงานปัญหาของตัวเอง ที่ยังรออยู่หรือมีผลภายใน 60 วัน
// ฝั่งเว็บจำว่าเห็นผลไหนแล้วเอง (localStorage) จึงไม่ต้องเขียนอะไรกลับมาที่เซิร์ฟเวอร์
import { NextResponse } from "next/server";
import { listMyUpdates } from "@/lib/original-proposals";
import { currentUser } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "login-required" }, { status: 401 });
  return NextResponse.json({ updates: listMyUpdates(user.id) });
}
