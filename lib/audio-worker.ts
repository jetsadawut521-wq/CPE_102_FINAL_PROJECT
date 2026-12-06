// lib/audio-worker.ts — คุยกับ worker วิเคราะห์เสียง + เก็บผลส่วนกลาง (ใช้ได้เฉพาะฝั่งเซิร์ฟเวอร์)
// โค้ดส่วนเรียก worker ย้ายมาจาก app/api/youtube/audio-highlights/route.ts (ทำงานเหมือนเดิม)
// แล้วเพิ่ม: เก็บผลที่วิเคราะห์ครบลง worker_cache และคิววิเคราะห์ล่วงหน้า
import { audioChoruses } from "@/lib/audio-highlights";
import { readWorkerCache, writeWorkerCache } from "@/lib/analysis-store";

const workerReasons = new Set(["timeout", "download-timeout", "download-failed", "download-rejected",
  "decode-timeout", "decode-failed", "dependency-missing", "tool-missing", "analysis-failed"]);

export interface AudioResult {
  status: string;
  engine?: string;
  stage?: string;
  reason?: string;
  tempo?: { bpm: number; firstBeatSec: number; songStartSec: number };
  segments: unknown[];
  cached?: boolean;
}

function workerUrl(path: string): { url: URL; headers: Record<string, string> } | null {
  const service = process.env.AUDIO_ANALYSIS_URL;
  if (!service) return null;
  const url = new URL(service);
  if (!["http:", "https:"].includes(url.protocol)) throw Error("Invalid service URL");
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (!local && (url.protocol !== "https:" || !process.env.AUDIO_ANALYSIS_TOKEN)) throw Error("Remote service requires HTTPS and token");
  url.pathname = path;
  url.search = "";
  return { url, headers: process.env.AUDIO_ANALYSIS_TOKEN ? { Authorization: `Bearer ${process.env.AUDIO_ANALYSIS_TOKEN}` } : {} };
}

// ---------- เวอร์ชันตัววิเคราะห์ (ถามจาก /health ของ worker จำไว้ 1 นาที) ----------
let versionMemo: { value: string | null; at: number } = { value: null, at: 0 };
async function workerVersion(): Promise<string | null> {
  if (Date.now() - versionMemo.at < 60_000) return versionMemo.value;
  let value: string | null = null;
  try {
    const target = workerUrl("/health");
    if (target) {
      const r = await fetch(target.url, { cache: "no-store", signal: AbortSignal.timeout(1500), redirect: "error", headers: target.headers });
      const d = await r.json();
      if (d?.status === "ok") value = `${d.engine ?? "?"}:${d.version ?? "?"}`;
    }
  } catch {
    /* worker ปิดอยู่ → ไม่รู้เวอร์ชัน ใช้ผลที่เก็บไว้ไปก่อน */
  }
  versionMemo = { value, at: Date.now() };
  return value;
}

/** ผลที่เก็บไว้ ถ้ายังตรงกับเวอร์ชันของ worker ตอนนี้ (หรือ worker ปิดอยู่) */
export async function cachedAudio(videoId: string): Promise<AudioResult | null> {
  const hit = readWorkerCache(videoId);
  if (!hit) return null;
  const version = await workerVersion();
  if (version && version !== hit.engine) return null; // ตัววิเคราะห์เปลี่ยนเวอร์ชัน → วิเคราะห์ใหม่
  return { ...(hit.result as AudioResult), cached: true };
}

/** ส่งงานให้ worker (หรือถามสถานะงานเดิม) แล้วแปลงผลแบบเดียวกับ route เดิม เก็บลงส่วนกลางเมื่อเสร็จ */
export async function requestAudio(videoId: string): Promise<AudioResult> {
  let failureReason = "worker-configuration";
  try {
    const target = workerUrl(`/jobs/${videoId}`);
    if (!target) return { status: "disabled", segments: [] };
    failureReason = "worker-unreachable";
    const response = await fetch(target.url, { method: "POST", cache: "no-store",
      signal: AbortSignal.timeout(5000), redirect: "error", headers: target.headers });
    if (response.status === 429) {
      const busy = await response.json().catch(() => ({}));
      return { status: "busy", ...(busy.engine === "fast" ? { engine: "fast" } : {}), segments: [] };
    }
    if (!response.ok) {
      failureReason = response.status === 401 || response.status === 403 ? "worker-auth" : "worker-unavailable";
      throw Error("Service unavailable");
    }
    failureReason = "worker-response";
    const data = await response.json();
    if (!["queued", "processing", "ready", "failed"].includes(data.status)) throw Error("Invalid job status");
    const engine = data.engine === "fast" ? "fast" : "full";
    const tempo =
      data.status === "ready" &&
      data.tempo &&
      typeof data.tempo.bpm === "number" &&
      Number.isFinite(data.tempo.bpm) &&
      typeof data.tempo.firstBeatSec === "number" &&
      Number.isFinite(data.tempo.firstBeatSec)
        ? {
            bpm: Math.min(240, Math.max(40, Math.round(data.tempo.bpm))),
            firstBeatSec: Math.max(0, Number(data.tempo.firstBeatSec.toFixed(3))),
            songStartSec:
              typeof data.tempo.songStartSec === "number" && Number.isFinite(data.tempo.songStartSec)
                ? Math.max(0, Number(data.tempo.songStartSec.toFixed(3)))
                : Math.max(0, Number(data.tempo.firstBeatSec.toFixed(3))),
          }
        : undefined;
    const result: AudioResult = { status: data.status, engine,
      ...(["processing", "failed"].includes(data.status) && ["downloading", "decoding", "separating", "features", "loading-model", "analyzing"].includes(data.stage) ? { stage: data.stage } : {}),
      ...(data.status === "failed" && workerReasons.has(data.reason) ? { reason: data.reason } : {}),
      ...(tempo ? { tempo } : {}),
      segments: data.status === "ready" ? audioChoruses(data.segments, engine) : [] };
    if (result.status === "ready") {
      const version = (await workerVersion()) ?? `${engine}:?`;
      try {
        writeWorkerCache(videoId, version, result);
      } catch {
        /* บันทึกไม่ได้ก็ยังส่งผลให้ผู้ใช้ได้ */
      }
    }
    return result;
  } catch {
    // Optional audio worker errors must not break existing metadata highlights.
    return { status: "failed", reason: failureReason, segments: [] };
  }
}

// ---------- คิววิเคราะห์ล่วงหน้า (ทีละคลิป เบื้องหลัง) ----------
const g = globalThis as unknown as { muversePrefetch?: { queue: string[]; running: boolean } };
const state = (g.muversePrefetch ??= { queue: [], running: false });
const MAX_QUEUE = 100;
const POLL_MS = 3000;
const MAX_WAIT_MS = 4 * 60_000;

async function runQueue() {
  if (state.running) return;
  state.running = true;
  try {
    while (state.queue.length) {
      const videoId = state.queue[0];
      const started = Date.now();
      if (!(await cachedAudio(videoId))) {
        while (Date.now() - started < MAX_WAIT_MS) {
          const r = await requestAudio(videoId);
          if (!["queued", "processing", "busy"].includes(r.status)) break; // ready / failed / disabled
          await new Promise((res) => setTimeout(res, POLL_MS));
        }
      }
      state.queue.shift();
    }
  } finally {
    state.running = false;
  }
}

/** ใส่คลิปเข้าคิววิเคราะห์ล่วงหน้า คืนสถานะสั้น ๆ */
export async function prefetchAudio(videoId: string): Promise<"cached" | "queued" | "already-queued" | "queue-full" | "disabled"> {
  if (!process.env.AUDIO_ANALYSIS_URL) return "disabled";
  if (await cachedAudio(videoId)) return "cached";
  if (state.queue.includes(videoId)) return "already-queued";
  if (state.queue.length >= MAX_QUEUE) return "queue-full";
  state.queue.push(videoId);
  void runQueue();
  return "queued";
}
