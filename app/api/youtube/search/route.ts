// app/api/youtube/search/route.ts
// ค้นหาวิดีโอจาก YouTube Data API v3 ฝั่งเซิร์ฟเวอร์ เพื่อไม่ให้ API key รั่วไปที่เบราว์เซอร์t
import { NextRequest, NextResponse } from "next/server";
import type { VideoItem } from "@/lib/youtube";
import { rankSearchResults } from "@/lib/search/search-ranker";
import { classifyVideo, practiceVideoType } from "@/lib/search/search-category";
import type { VideoMetadata } from "@/lib/search/types";

export const runtime = "nodejs";

const API = "https://www.googleapis.com/youtube/v3";

function decodeEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function parseDuration(iso: string): number {
  const m = /PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(iso ?? "");
  if (!m) return 0;
  return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
}

export async function GET(req: NextRequest) {
  const key = process.env.YOUTUBE_API_KEY;
  if (!key) {
    return NextResponse.json(
      { error: "ยังไม่ได้ตั้งค่า YOUTUBE_API_KEY ในไฟล์ .env.local" },
      { status: 500 }
    );
  }

  const q = req.nextUrl.searchParams.get("q")?.trim();
  const mode = req.nextUrl.searchParams.get("mode") ?? "all";
  if (!["all", "follow", "tutorial", "practice", "performance", "music"].includes(mode)) {
    return NextResponse.json({ error: "ประเภทการค้นหาไม่ถูกต้อง" }, { status: 400 });
  }
  if (!q) return NextResponse.json({ items: [] });

  try {
    // Query Expansion: เติมคำว่า dance ถ้าในคำค้นหายังไม่มี
    const expandedQuery = mode === "practice"
      ? (/practice|tutorial|ซ้อมเต้น|ฝึกเต้น|สอนเต้น|안무\s*연습/i.test(q) ? q : `${q} dance practice | ${q} ซ้อมเต้น`)
      : mode === "performance" ? `${q} dance performance | ${q} live stage`
      : mode === "music" ? `${q} official music video`
      : /dance|เต้น|안무/i.test(q) ? q : `${q} dance`;

    // 1) ค้นหา (กินโควตา 100 หน่วยต่อครั้ง)
    const searchUrl = new URL(`${API}/search`);
    searchUrl.search = new URLSearchParams({
      part: "id",
      type: "video",
      maxResults: "50",
      videoEmbeddable: "true", // เอาเฉพาะคลิปที่ฝังเล่นได้
      safeSearch: "moderate",
      q: expandedQuery,
      key,
    }).toString();

    const searchRes = await fetch(searchUrl, { next: { revalidate: 3600 } });
    const searchJson = await searchRes.json();
    if (!searchRes.ok) {
      return NextResponse.json(
        { error: searchJson?.error?.message ?? "ค้นหาไม่สำเร็จ" },
        { status: searchRes.status }
      );
    }

    const ids: string[] = (searchJson.items ?? [])
      .map((it: { id?: { videoId?: string } }) => it.id?.videoId)
      .filter((id: string | undefined): id is string => Boolean(id));

    if (ids.length === 0) return NextResponse.json({ items: [] });

    // 2) ดึง snippet (เอา tags + description เต็ม), ความยาวคลิป และสถานะ embeddable (กินโควตา 1 หน่วย)
    const detailUrl = new URL(`${API}/videos`);
    detailUrl.search = new URLSearchParams({
      part: "snippet,contentDetails,status",
      id: ids.join(","),
      key,
    }).toString();

    const detailRes = await fetch(detailUrl, { next: { revalidate: 3600 } });
    const detailJson = await detailRes.json();

    if (!detailRes.ok) {
      return NextResponse.json(
        { error: detailJson?.error?.message ?? "ดึงข้อมูลคลิปไม่สำเร็จ" },
        { status: detailRes.status }
      );
    }

    const detailById = new Map<string, any>();
    const practiceTypes = new Map<string, VideoItem["practiceType"]>();
    const candidates: VideoMetadata[] = [];

    for (const v of detailJson.items ?? []) {
      // กรองเฉพาะคลิปที่ฝังเล่นได้จริง
      if (!v.status?.embeddable) continue;

      detailById.set(v.id, v);
      const metadata = {
        id: v.id,
        title: decodeEntities(v.snippet?.title ?? ""),
        description: decodeEntities(v.snippet?.description ?? ""),
        tags: v.snippet?.tags ?? [],
      };
      practiceTypes.set(v.id, practiceVideoType(metadata.title, v.id));
      candidates.push(metadata);
    }

    // Keep YouTube's order for explicit music and stage searches.
    const category = (video: VideoMetadata) => classifyVideo(video.title, video.tags, video.description);
    const ranked = mode === "performance" || mode === "music"
      ? candidates.filter((video) => practiceTypes.get(video.id) === mode).map((video) => ({ ...video, category: category(video) }))
      : (await rankSearchResults(
          mode === "practice" ? candidates.filter((video) => practiceTypes.get(video.id) === mode) : candidates,
          { useModel: mode === "all" },
        )).map((video) => ({ ...video, category: video.classification.category }));
    if (mode === "all" || mode === "practice") {
      const rankedIds = new Set(ranked.map((video) => video.id));
      ranked.push(...candidates.filter((video) => {
        const type = practiceTypes.get(video.id);
        return !rankedIds.has(video.id) && (mode === "practice" ? type === "practice" : !!type);
      }).map((video) => ({ ...video, category: category(video) })));
    }

    // 4) กรองตาม mode (all / follow / tutorial) และแปลงกลับเป็นรูปแบบ VideoItem ของหน้าเว็บ
    const items: VideoItem[] = ranked
      .filter((video) => {
        if (mode !== "follow" && mode !== "tutorial") return true;
        return video.category === mode;
      })
      .map((video) => {
        const raw = detailById.get(video.id);
        const snippet = raw?.snippet ?? {};
        const thumbs = snippet.thumbnails ?? {};

        return {
          id: video.id,
          title: video.title,
          channel: decodeEntities(snippet.channelTitle ?? ""),
          thumbnail:
            thumbs.high?.url ??
            thumbs.medium?.url ??
            thumbs.default?.url ??
            "",
          publishedAt: snippet.publishedAt ?? "",
          durationSec: parseDuration(raw?.contentDetails?.duration ?? ""),
          category: video.category,
          practiceType: practiceTypes.get(video.id),
        } as VideoItem;
      });

    return NextResponse.json({ items });
  } catch (err) {
    console.error("YouTube search error:", err);
    return NextResponse.json(
      { error: "เกิดข้อผิดพลาดในการค้นหาวิดีโอ" },
      { status: 500 }
    );
  }
}
