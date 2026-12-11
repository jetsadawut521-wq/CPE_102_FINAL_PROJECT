// ประวัติการดูคลิป ("Jump back in" / คลิปที่เปิดบ่อย)
//   - ล็อกอินอยู่  → โหลด/บันทึกกับบัญชีบนเซิร์ฟเวอร์ (/api/me/data/history) แต่ละบัญชีเห็นของตัวเอง
// ผู้เยี่ยมชมไม่อ่านหรือบันทึกประวัติส่วนตัว
import { useCallback, useEffect, useRef, useState } from "react";
import type { VideoItem } from "./youtube";
import { readWatchHistory, recordVisit, type WatchHistoryEntry } from "./watch-history";

const API_URL = "/api/me/data/history";
const SAVE_DELAY_MS = 1000; // รอให้หยุดเปลี่ยนครู่หนึ่งค่อยส่ง ไม่ยิงเซิร์ฟเวอร์ทุกครั้งที่เปิดคลิป

export function useWatchHistory() {
  const [entries, setEntries] = useState<WatchHistoryEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string>();
  const remote = useRef<boolean | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      let saved: WatchHistoryEntry[] = [];
      let fromServer = false;
      try {
        const me = await fetch("/api/auth/me").then((r) => r.json());
        if (me?.user) {
          const res = await fetch(API_URL, { cache: "no-store" });
          if (res.ok) {
            const { value } = await res.json();
            saved = readWatchHistory(JSON.stringify(value ?? []));
            fromServer = true;
          }
        }
      } catch {
        /* คงรายการว่างเมื่อโหลดข้อมูลบัญชีไม่ได้ */
      }
      if (cancelled) return;
      remote.current = fromServer;
      // คลิปที่เปิดระหว่างรอโหลด (ถ้ามี) รวมเข้ากับประวัติที่โหลดมา
      setEntries((old) => fromServer && old.length ? readWatchHistory(JSON.stringify([...old, ...saved])) : saved);
      setLoaded(true);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!loaded || !remote.current) return;
    const timer = window.setTimeout(() => {
      fetch(API_URL, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: entries }),
      })
        .then((r) => setError(r.ok ? undefined : "บันทึกประวัติไปที่บัญชีไม่สำเร็จ จะลองใหม่เมื่อเปิดคลิปถัดไป"))
        .catch(() => setError("บันทึกประวัติไปที่บัญชีไม่สำเร็จ จะลองใหม่เมื่อเปิดคลิปถัดไป"));
    }, SAVE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [entries, loaded]);

  const record = useCallback((video: VideoItem) => {
    if (remote.current !== false) setEntries((old) => recordVisit(old, video));
  }, []);
  return {
    entries, loaded, error, record,
    remove: (id: string) => setEntries((old) => old.filter((entry) => entry.video.id !== id)),
    clear: () => setEntries([]),
  };
}
