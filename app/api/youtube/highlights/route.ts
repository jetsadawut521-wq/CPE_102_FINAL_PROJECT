import { NextRequest, NextResponse } from "next/server";
import { finishAutomaticHighlights, getFinalHighlights, recordHighlightMetadata } from "@/lib/analysis-store";
import { analyzeHighlightMetadata } from "@/lib/highlight-metadata";
import { sameOrigin } from "@/lib/session";

export function POST(req: NextRequest) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "คำขอไม่ถูกต้อง" }, { status: 403 });
  const videoId = req.nextUrl.searchParams.get("v") ?? "";
  if (!/^[\w-]{11}$/.test(videoId)) return NextResponse.json({ error: "id คลิปไม่ถูกต้อง" }, { status: 400 });
  if (!req.signal.aborted) finishAutomaticHighlights(videoId, true);
  return NextResponse.json({ segments: getFinalHighlights(videoId) });
}

export async function GET(req: NextRequest) {
  const videoId = req.nextUrl.searchParams.get("v") ?? "";
  if (!/^[\w-]{11}$/.test(videoId)) return NextResponse.json({ error: "id คลิปไม่ถูกต้อง" }, { status: 400 });

  if (req.nextUrl.searchParams.has("offset")) {
    return NextResponse.json({ error: "ไฮไลท์รองรับการตรวจจับอัตโนมัติเท่านั้น" }, { status: 400 });
  }
  const final = getFinalHighlights(videoId);
  if (final) return NextResponse.json({ eligible: true, segments: final });

  const { body, status } = await analyzeHighlightMetadata(videoId, req.signal);
  if ("eligible" in body && body.eligible && !req.signal.aborted) recordHighlightMetadata(videoId, body);
  return NextResponse.json(body, { status });
}
