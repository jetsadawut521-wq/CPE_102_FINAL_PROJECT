// GET  /api/analysis/proposals?videoId=ID   → { pending: { id, projectName, createdAt } | null }  ข้อเสนอที่ค้างอยู่ของตัวเอง
// GET  /api/analysis/proposals?status=pending → (admin) { proposals: [...] } พร้อม Original ปัจจุบันไว้เทียบ
// POST /api/analysis/proposals  body: { videoId, videoTitle, projectName, plan, highlights?, stageCorners?, note?, apply? }
//      เสนอโปรเจกต์ให้เป็น Original / admin ส่ง apply: true = ใช้แทน Original ทันที
import { NextRequest, NextResponse } from "next/server";
import { approveProposal, cleanProposal, listPendingProposals, myPendingProposal, submitProposal } from "@/lib/original-proposals";
import { VIDEO_ID_RE } from "@/lib/analysis-store";
import { currentUser, isAdmin, sameOrigin } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_CHARS = 1_500_000;

export async function GET(req: NextRequest) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "login-required" }, { status: 401 });
  if (req.nextUrl.searchParams.get("status") === "pending") {
    if (!isAdmin(user.id)) return NextResponse.json({ error: "admin-only" }, { status: 403 });
    return NextResponse.json({ proposals: listPendingProposals() });
  }
  const videoId = req.nextUrl.searchParams.get("videoId") ?? "";
  if (!VIDEO_ID_RE.test(videoId)) return NextResponse.json({ error: "invalid-request" }, { status: 400 });
  return NextResponse.json({ pending: myPendingProposal(user.id, videoId) });
}

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "invalid-request" }, { status: 403 });
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "login-required" }, { status: 401 });
  const text = await req.text();
  if (text.length > MAX_CHARS) return NextResponse.json({ error: "too-large" }, { status: 413 });
  let body: Record<string, unknown>;
  try { body = JSON.parse(text); } catch { return NextResponse.json({ error: "invalid-request" }, { status: 400 }); }
  const proposal = cleanProposal(body);
  if (!proposal) return NextResponse.json({ error: "nothing-to-propose" }, { status: 400 });
  const id = submitProposal(user.id, proposal);
  if (body.apply === true) {
    if (!isAdmin(user.id)) return NextResponse.json({ error: "admin-only" }, { status: 403 });
    return NextResponse.json({ id, applied: approveProposal(user.id, id) });
  }
  return NextResponse.json({ id });
}
