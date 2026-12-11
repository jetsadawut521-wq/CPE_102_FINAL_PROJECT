// PUT    /api/analysis/VIDEO_ID  body: { kind: "highlights"|"formations", mode: "auto"|"auto-final"|"manual"|"shared", data }
//        → { outcome } ดูความหมายใน lib/analysis-store.ts (SaveOutcome)
// POST   /api/analysis/VIDEO_ID  body: { action: "promote", kinds: ["highlights", "formations"] }
//        → (admin) ใช้ผลส่วนตัวของ admin เป็นผลหลัก เฉพาะหัวข้อที่เลือก และปิดรายงานที่เกี่ยวข้อง
// DELETE /api/analysis/VIDEO_ID?kind=formations            → รีเซ็ต: ลบที่ตัวเองแก้ กลับไปใช้ผลหลัก
// DELETE /api/analysis/VIDEO_ID?kind=formations&scope=shared → (admin) ลบผลหลัก ให้วิเคราะห์/บันทึกใหม่
import { NextRequest, NextResponse } from "next/server";
import { cleanData, deleteShared, isKind, isMode, MAX_DATA_CHARS, promotePersonal, resetPersonal, saveAnalysis, VIDEO_ID_RE } from "@/lib/analysis-store";
import { currentUser, isAdmin, sameOrigin } from "@/lib/session";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ videoId: string }> };

export async function PUT(req: NextRequest, { params }: Ctx) {
  const { videoId } = await params;
  if (!VIDEO_ID_RE.test(videoId)) return NextResponse.json({ error: "id คลิปไม่ถูกต้อง" }, { status: 400 });
  if (!sameOrigin(req)) return NextResponse.json({ error: "คำขอไม่ถูกต้อง" }, { status: 403 });
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "ต้องเข้าสู่ระบบก่อน" }, { status: 401 });

  const text = await req.text();
  if (text.length > MAX_DATA_CHARS) return NextResponse.json({ error: "ข้อมูลใหญ่เกินไป" }, { status: 413 });
  let body: { kind?: unknown; mode?: unknown; data?: unknown };
  try {
    body = JSON.parse(text);
  } catch {
    return NextResponse.json({ error: "รูปแบบข้อมูลไม่ถูกต้อง" }, { status: 400 });
  }
  if (!isKind(body?.kind) || !isMode(body?.mode)) return NextResponse.json({ error: "kind หรือ mode ไม่ถูกต้อง" }, { status: 400 });
  const data = cleanData(body.kind, body.data);
  if (!data) return NextResponse.json({ error: "ข้อมูลผลวิเคราะห์ไม่ถูกต้อง" }, { status: 400 });

  const outcome = saveAnalysis({ id: user.id, admin: isAdmin(user.id) }, videoId, body.kind, data, body.mode);
  if (outcome === "forbidden") return NextResponse.json({
    error: body.kind === "formations" ? "ผลฟอร์เมชันกลางบันทึกได้จากการวิเคราะห์อัตโนมัติเท่านั้น" : "แก้ผลหลักได้เฉพาะ admin",
    outcome,
  }, { status: 403 });
  return NextResponse.json({ outcome });
}

export async function POST(req: NextRequest, { params }: Ctx) {
  const { videoId } = await params;
  if (!VIDEO_ID_RE.test(videoId)) return NextResponse.json({ error: "id คลิปไม่ถูกต้อง" }, { status: 400 });
  if (!sameOrigin(req)) return NextResponse.json({ error: "คำขอไม่ถูกต้อง" }, { status: 403 });
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "ต้องเข้าสู่ระบบก่อน" }, { status: 401 });
  if (!isAdmin(user.id)) return NextResponse.json({ error: "เฉพาะ admin" }, { status: 403 });
  const body = await req.json().catch(() => null);
  const kinds: unknown[] = Array.isArray(body?.kinds) ? body.kinds : [];
  if (body?.action !== "promote" || !kinds.length || !kinds.every(isKind)) {
    return NextResponse.json({ error: "เลือกหัวข้อที่จะบันทึกก่อน" }, { status: 400 });
  }
  return NextResponse.json(promotePersonal(user.id, videoId, kinds));
}

export async function DELETE(req: NextRequest, { params }: Ctx) {
  const { videoId } = await params;
  const kind = req.nextUrl.searchParams.get("kind");
  const scope = req.nextUrl.searchParams.get("scope") ?? "mine";
  if (!VIDEO_ID_RE.test(videoId) || !isKind(kind) || !["mine", "shared"].includes(scope)) {
    return NextResponse.json({ error: "คำขอไม่ถูกต้อง" }, { status: 400 });
  }
  if (!sameOrigin(req)) return NextResponse.json({ error: "คำขอไม่ถูกต้อง" }, { status: 403 });
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "ต้องเข้าสู่ระบบก่อน" }, { status: 401 });

  if (scope === "shared") {
    if (!isAdmin(user.id)) return NextResponse.json({ error: "ลบผลหลักได้เฉพาะ admin" }, { status: 403 });
    if (kind === "formations") return NextResponse.json({ error: "ผลฟอร์เมชันอัตโนมัติชุดแรกถูกล็อกไว้" }, { status: 403 });
    deleteShared(videoId, kind);
  } else {
    resetPersonal(user.id, videoId, kind);
  }
  return NextResponse.json({ ok: true });
}
