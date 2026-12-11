// lib/project-data.ts — ตรวจข้อมูล My Projects ก่อนเก็บใน user_data (key "projects") ใช้เฉพาะฝั่งเซิร์ฟเวอร์
//
// แต่ละรายการคือโปรเจกต์ Formation Studio หนึ่งชิ้น หรือ "ป้ายลบ" { id, deleted: true, updated }
// ป้ายลบทำให้เครื่องอื่นที่ยังมีสำเนาเก่าในเบราว์เซอร์รู้ว่าโปรเจกต์ถูกลบแล้ว ไม่ส่งกลับขึ้นมาใหม่
import { cleanData, VIDEO_ID_RE } from "@/lib/analysis-store";

export const MAX_PROJECT_ENTRIES = 1000;

const num = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : undefined);
const MAX_TIME_MS = 8_640_000_000_000_000;

function cleanVideo(v: unknown) {
  const video = v as Record<string, unknown> | null;
  if (!video || typeof video.id !== "string" || !VIDEO_ID_RE.test(video.id) || typeof video.title !== "string") return null;
  return {
    id: video.id,
    title: video.title.slice(0, 300),
    channel: str(video.channel, 200) ?? "",
    thumbnail: str(video.thumbnail, 2000) ?? "",
    durationSec: num(video.durationSec, 0, 86_400) ? video.durationSec : 0,
    ...(typeof video.category === "string" ? { category: video.category.slice(0, 20) } : {}),
    ...(typeof video.practiceType === "string" ? { practiceType: video.practiceType.slice(0, 20) } : {}),
  };
}

/** คืนรายการที่ผ่านการตรวจ (owner ถูกตั้งเป็นผู้ใช้จาก session เสมอ) และจำนวนรายการที่ถูกตัดทิ้ง */
export function cleanProjects(value: unknown[], userId: number) {
  const out: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  let rejected = 0;
  for (const raw of value.slice(0, MAX_PROJECT_ENTRIES)) {
    const entry = raw as Record<string, unknown> | null;
    const id = str(entry?.id, 100);
    if (!entry || !id || seen.has(id) || !num(entry.updated, 0, MAX_TIME_MS)) { rejected++; continue; }
    if (entry.deleted === true) {
      out.push({ id, deleted: true, updated: entry.updated });
      seen.add(id);
      continue;
    }
    const video = cleanVideo(entry.video);
    const cleaned = cleanData("formations", { formations: [], plan: entry.plan }) as { plan?: unknown[] } | null;
    if (!video || !cleaned?.plan) { rejected++; continue; }
    // ไฮไลต์ของโปรเจกต์ (ถ้ามี) ตรวจแบบเดียวกับไฮไลต์ของคลิป รูปแบบผิดจะไม่เก็บไฮไลต์ แต่ยังเก็บโปรเจกต์
    const corners = Array.isArray(entry.stageCorners) && entry.stageCorners.length === 4 &&
      entry.stageCorners.every((point: { x?: unknown; y?: unknown }) => num(point?.x, 0, 1) && num(point?.y, 0, 1))
      ? (entry.stageCorners as { x: number; y: number }[]).map(({ x, y }) => ({ x, y })) : null;
    const highlights = entry.highlights === undefined ? null
      : (cleanData("highlights", { segments: entry.highlights }) as { segments?: unknown[] } | null)?.segments ?? null;
    out.push({
      id,
      name: str(entry.name, 200) ?? video.title,
      video,
      owner: userId,
      time: num(entry.time, 0, 86_400) ? entry.time : 0,
      volume: num(entry.volume, 0, 100) ? entry.volume : 80,
      updated: entry.updated,
      plan: cleaned.plan,
      ...(highlights ? { highlights } : {}),
      ...(corners ? { stageCorners: corners } : {}),
      ...(entry.randomDance === true ? { randomDance: true } : {}),
    });
    seen.add(id);
  }
  return { projects: out, rejected: rejected + Math.max(0, value.length - MAX_PROJECT_ENTRIES) };
}
