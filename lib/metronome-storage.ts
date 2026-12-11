// lib/metronome-storage.ts — ค่าเมโทรนอมส่วนตัวต่อคลิป (ฝั่งเบราว์เซอร์)
//
// ค่ากลาง: BPM จากผลวิเคราะห์ครั้งแรกของคลิป (readMainMetronome) ใช้ร่วมกันทุกคน
// ค่าส่วนตัว: BPM ที่ปรับเอง (null = ใช้ BPM กลาง) + ตำแหน่งจังหวะที่ 1 ของผู้ใช้คนนั้น
//   - ล็อกอิน: เก็บกับบัญชี (/api/me/metronome) และสำเนาในเบราว์เซอร์แยกตามบัญชี ใช้ทั้งโหมด Original และ My Projects
//   - ผู้เยี่ยมชม: เก็บในเบราว์เซอร์แบบเดิม
//   - ค่าที่เคยเก็บในเบราว์เซอร์ก่อนแยกบัญชี จะถูกย้ายขึ้นบัญชีแรกที่ล็อกอินในเบราว์เซอร์นี้ (ไม่ลบของเดิม)
import { analysisUserId, canReadLegacy } from "@/lib/analysis-storage";

export interface PersonalTempo {
  bpm: number | null;
  offsetSec: number;
}

const legacyKey = (videoId: string) => `muverse:metronome:${videoId}`;
const userKey = (userId: number, videoId: string) => `muverse:metronome:u${userId}:${videoId}`;
const SAVE_DELAY_MS = 500;
const timers = new Map<string, number>();

function parse(raw: string | null): PersonalTempo | null {
  try {
    const value = raw ? JSON.parse(raw) : null;
    if (!value || !Number.isFinite(value.offsetSec)) return null;
    // Old browser entries stored the effective BPM with custom: true.
    if (value.custom === false) return null;
    return { bpm: Number.isFinite(value.bpm) ? value.bpm : null, offsetSec: value.offsetSec };
  } catch {
    return null;
  }
}

function readLegacy(videoId: string) {
  try { return parse(window.localStorage.getItem(legacyKey(videoId))); } catch { return null; }
}

/** ค่าส่วนตัวที่อยู่ในเบราว์เซอร์ (อ่านได้ทันที) */
export function readPersonalTempo(videoId: string): PersonalTempo | null {
  const userId = analysisUserId();
  try {
    if (userId === null) return readLegacy(videoId);
    // An account entry, even a cleared one ("null"), wins over the old shared browser value.
    const own = window.localStorage.getItem(userKey(userId, videoId));
    if (own !== null) return parse(own);
    return canReadLegacy() ? readLegacy(videoId) : null;
  } catch {
    return null;
  }
}

/** ค่าส่วนตัวจากบัญชี (undefined = ไม่ได้ล็อกอินหรือดึงไม่สำเร็จ) ถ้าบัญชียังไม่มีแต่มีค่าเก่าในเบราว์เซอร์ จะย้ายขึ้นบัญชีให้ */
export async function fetchPersonalTempo(videoId: string): Promise<PersonalTempo | null | undefined> {
  const userId = analysisUserId();
  if (userId === null) return undefined;
  try {
    const response = await fetch(`/api/me/metronome/${videoId}`, { cache: "no-store" });
    if (!response.ok || analysisUserId() !== userId) return undefined;
    const { value } = await response.json() as { value: PersonalTempo | null };
    if (value) {
      try { window.localStorage.setItem(userKey(userId, videoId), JSON.stringify(value)); } catch { /* storage unavailable */ }
      return value;
    }
    let hasOwn = false;
    try { hasOwn = window.localStorage.getItem(userKey(userId, videoId)) !== null; } catch { /* storage unavailable */ }
    const legacy = !hasOwn && canReadLegacy() ? readLegacy(videoId) : null;
    if (legacy) savePersonalTempo(videoId, legacy);
    else try { window.localStorage.setItem(userKey(userId, videoId), "null"); } catch { /* storage unavailable */ }
    return legacy;
  } catch {
    return undefined;
  }
}

export function savePersonalTempo(videoId: string, tempo: PersonalTempo) {
  const userId = analysisUserId();
  try {
    if (userId === null) window.localStorage.setItem(legacyKey(videoId), JSON.stringify({ ...tempo, custom: true }));
    else window.localStorage.setItem(userKey(userId, videoId), JSON.stringify(tempo));
  } catch { /* storage unavailable */ }
  if (userId === null) return;
  const key = `${userId}:${videoId}`;
  window.clearTimeout(timers.get(key));
  timers.set(key, window.setTimeout(() => {
    timers.delete(key);
    if (analysisUserId() !== userId) return;
    void fetch(`/api/me/metronome/${videoId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(tempo),
      keepalive: true,
    }).catch(() => { /* kept in this browser; the next change tries again */ });
  }, SAVE_DELAY_MS));
}

/** กลับไปใช้ค่ากลาง (เช่น หลังกดวิเคราะห์จังหวะใหม่) */
export function clearPersonalTempo(videoId: string) {
  const userId = analysisUserId();
  try {
    if (userId === null) window.localStorage.removeItem(legacyKey(videoId));
    else window.localStorage.setItem(userKey(userId, videoId), "null");
  } catch { /* storage unavailable */ }
  if (userId === null) return;
  window.clearTimeout(timers.get(`${userId}:${videoId}`));
  void fetch(`/api/me/metronome/${videoId}`, { method: "DELETE" }).catch(() => {});
}
