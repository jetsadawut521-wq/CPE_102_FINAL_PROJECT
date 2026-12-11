// (admin เท่านั้น)
// GET  /api/analysis/history          → { history: [...] } Original ที่ถูกแทนล่าสุด
// POST /api/analysis/history  body: { id, action: "revert" } → ย้อน Original กลับเป็นฉบับนั้น (ฉบับปัจจุบันเก็บเข้าประวัติก่อน)
import { NextRequest, NextResponse } from "next/server";
import { listOriginalHistory, revertOriginal } from "@/lib/original-proposals";
import { currentUser, isAdmin, sameOrigin } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function admin() {
  const user = await currentUser();
  return user && isAdmin(user.id) ? user : null;
}

export async function GET() {
  if (!(await admin())) return NextResponse.json({ error: "admin-only" }, { status: 403 });
  return NextResponse.json({ history: listOriginalHistory() });
}

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "invalid-request" }, { status: 403 });
  const user = await admin();
  if (!user) return NextResponse.json({ error: "admin-only" }, { status: 403 });
  const body = await req.json().catch(() => null) as { id?: unknown; action?: unknown } | null;
  const id = Number(body?.id);
  if (body?.action !== "revert" || !Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "invalid-request" }, { status: 400 });
  const reverted = revertOriginal(user.id, id);
  return reverted ? NextResponse.json({ ok: true, reverted }) : NextResponse.json({ error: "not-found" }, { status: 404 });
}
