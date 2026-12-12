// (admin เท่านั้น)
// GET  /api/analysis/history          → { history: [...] } Original ที่ถูกแทนล่าสุด
// POST /api/analysis/history  body: { id, action: "revert", kind? } → ย้อน Original กลับเป็นฉบับนั้น (ฉบับปัจจุบันเก็บเข้าประวัติก่อน)
//      kind: "metronome" = id มาจาก metronome (BPM กลาง) ไม่ใส่ = ฟอร์เมชัน/ไฮไลต์
import { NextRequest, NextResponse } from "next/server";
import { listOriginalHistory, revertOriginal } from "@/lib/original-proposals";
import { listMetronomeHistory, revertMetronome } from "@/lib/analysis-store";
import { currentUser, isAdmin, sameOrigin } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function admin() {
  const user = await currentUser();
  return user && isAdmin(user.id) ? user : null;
}

export async function GET() {
  if (!(await admin())) return NextResponse.json({ error: "admin-only" }, { status: 403 });
  return NextResponse.json({ history: listOriginalHistory(), metronome: listMetronomeHistory() });
}

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "invalid-request" }, { status: 403 });
  const user = await admin();
  if (!user) return NextResponse.json({ error: "admin-only" }, { status: 403 });
  const body = await req.json().catch(() => null) as { id?: unknown; action?: unknown; kind?: unknown } | null;
  const id = Number(body?.id);
  if (body?.action !== "revert" || !Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "invalid-request" }, { status: 400 });
  const reverted = body?.kind === "metronome" ? revertMetronome(user.id, id) : revertOriginal(user.id, id);
  return reverted ? NextResponse.json({ ok: true, reverted }) : NextResponse.json({ error: "not-found" }, { status: 404 });
}
