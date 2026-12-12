import { NextRequest, NextResponse } from "next/server";

import { currentUser, sameOrigin } from "@/lib/session";
import { readOriginalFormation, saveFirstAutomaticFormation } from "@/lib/analysis-store";

export const runtime = "nodejs";
// Name of the worker's formation tracker (services/audio-analysis/analyze_formations.py).
const FORMATION_ENGINE = "formation-v19";
export const dynamic = "force-dynamic";
const reasons = new Set(["timeout", "download-timeout", "download-failed", "download-rejected", "decode-failed",
  "dependency-missing", "tool-missing", "analysis-failed", "invalid-result", "invalid-stage-corners"]);

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "คำขอไม่ถูกต้อง" }, { status: 403 });
  const videoId = req.nextUrl.searchParams.get("v") ?? "";
  if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) return NextResponse.json({ error: "id คลิปไม่ถูกต้อง" }, { status: 400 });
  // into=project: วิเคราะห์ใหม่ลงโปรเจกต์ของผู้ใช้ (ไม่แตะ Original) ไม่ระบุ = การวิเคราะห์ที่จะเป็น Original ของคลิป
  const intoProject = req.nextUrl.searchParams.get("into") === "project";
  const original = intoProject ? null : readOriginalFormation(videoId);
  if (original) return NextResponse.json({ status: "ready", saved: true, ...original });
  // ทั้งการสร้าง Original ครั้งแรกและการวิเคราะห์ลงโปรเจกต์ต้องล็อกอิน (มุมเวทีที่มาร์กกำหนดคุณภาพของผลที่ทุกคนใช้)
  const user = await currentUser();
  if (!user) return NextResponse.json({ status: "failed", reason: "login-required", formations: [] }, { status: 401 });
  let body: { stageCorners?: Array<{ x: number; y: number }>; cornersTime?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "ต้องกำหนดมุมพื้นเวที 4 จุดก่อนวิเคราะห์" }, { status: 400 });
  }
  const corners = body?.stageCorners;
  if (!Array.isArray(corners) || corners.length !== 4 || !corners.every((point) =>
    point && Number.isFinite(point.x) && Number.isFinite(point.y) &&
    point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1)) {
    return NextResponse.json({ error: "ตำแหน่งมุมพื้นเวทีไม่ถูกต้อง" }, { status: 400 });
  }
  // Video time of the frame the corners were marked on (the worker follows camera zoom/pan from there).
  const cornersTime = typeof body.cornersTime === "number" && Number.isFinite(body.cornersTime) && body.cornersTime >= 0 && body.cornersTime <= 86_400
    ? Math.round(body.cornersTime * 10) / 10 : 0;
  const service = process.env.AUDIO_ANALYSIS_URL;
  if (!service) return NextResponse.json({ status: "failed", reason: "worker-unavailable", formations: [] });
  try {
    const url = new URL(service);
    const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
    if (!["http:", "https:"].includes(url.protocol) || (!local && (url.protocol !== "https:" || !process.env.AUDIO_ANALYSIS_TOKEN))) {
      throw new Error("Invalid service configuration");
    }
    url.pathname = `/formations/${videoId}`;
    url.search = "";
    const response = await fetch(url, { method: "POST", cache: "no-store", signal: AbortSignal.any([req.signal, AbortSignal.timeout(5000)]), redirect: "error",
      headers: { "Content-Type": "application/json", ...(process.env.AUDIO_ANALYSIS_TOKEN ? { Authorization: `Bearer ${process.env.AUDIO_ANALYSIS_TOKEN}` } : {}) },
      body: JSON.stringify({ stageCorners: corners, cornersTime }) });
    if (response.status === 429) return NextResponse.json({ status: "busy", engine: FORMATION_ENGINE, formations: [] });
    if (!response.ok) throw new Error("Formation service unavailable");
    const data = await response.json();
    if (!["queued", "processing", "ready", "failed"].includes(data.status)) throw new Error("Invalid formation job response");
    const formations = data.status === "ready" && Array.isArray(data.formations) ? data.formations : [];
    if (intoProject) {
      // The client stores the result in the user's project.
      return NextResponse.json({ status: data.status, saved: false, engine: FORMATION_ENGINE,
        ...(data.stage ? { stage: data.stage } : {}),
        ...(data.status === "failed" && reasons.has(data.reason) ? { reason: data.reason } : {}), formations });
    }
    let saved: ReturnType<typeof saveFirstAutomaticFormation> = null;
    if (formations.length && !req.signal.aborted) {
      try {
        saved = saveFirstAutomaticFormation.immediate(videoId, { formations, stageCorners: corners }, user.id);
      } catch (error) {
        console.error("Could not save automatic formation", error);
      }
    }
    if (data.status === "ready" && !saved) return NextResponse.json({ status: "failed", reason: "invalid-result", formations: [] });
    return NextResponse.json({ status: data.status, saved: Boolean(saved), engine: FORMATION_ENGINE,
      ...(data.stage ? { stage: data.stage } : {}),
      ...(data.status === "failed" && reasons.has(data.reason) ? { reason: data.reason } : {}), formations: saved?.formations ?? [] });
  } catch {
    return NextResponse.json({ status: "failed", reason: "worker-unavailable", formations: [] });
  }
}
