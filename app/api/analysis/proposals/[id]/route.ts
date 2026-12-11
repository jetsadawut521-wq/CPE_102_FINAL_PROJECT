// POST /api/analysis/proposals/ID  body: { action: "approve" | "reject" | "withdraw" }
//      approve / reject = admin, withdraw = เจ้าของข้อเสนอ
import { NextRequest, NextResponse } from "next/server";
import { approveProposal, resolveProposal } from "@/lib/original-proposals";
import { currentUser, isAdmin, sameOrigin } from "@/lib/session";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, { params }: Ctx) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "invalid-request" }, { status: 403 });
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "login-required" }, { status: 401 });
  const id = Number((await params).id);
  const body = await req.json().catch(() => null) as { action?: unknown } | null;
  const action = body?.action;
  if (!Number.isInteger(id) || id <= 0 || !["approve", "reject", "withdraw"].includes(String(action))) {
    return NextResponse.json({ error: "invalid-request" }, { status: 400 });
  }
  const admin = isAdmin(user.id);
  if (action === "approve") {
    if (!admin) return NextResponse.json({ error: "admin-only" }, { status: 403 });
    const applied = approveProposal(user.id, id);
    return applied ? NextResponse.json({ ok: true, applied }) : NextResponse.json({ error: "not-pending" }, { status: 409 });
  }
  const ok = resolveProposal(user.id, id, action as "reject" | "withdraw", admin);
  return ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "not-allowed" }, { status: 403 });
}
