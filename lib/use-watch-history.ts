// ประวัติการดูคลิป ("Jump back in" / คลิปที่เปิดบ่อย)
//   - ล็อกอินอยู่  → โหลด/บันทึกกับบัญชีบนเซิร์ฟเวอร์ (/api/me/data/history) แต่ละบัญชีเห็นของตัวเอง
//   - ไม่ได้ล็อกอิน → เก็บในเบราว์เซอร์เหมือนเดิม
//   ประวัติเก่าในเบราว์เซอร์ไม่ถูกย้ายเข้าบัญชีไหน (ไม่รู้ว่าเป็นของใคร) บัญชีใหม่เริ่มจากว่าง
import { useCallback, useEffect, useRef, useState } from "react";
import type { VideoItem } from "./youtube";
import { HISTORY_KEY, readWatchHistory, recordVisit, type WatchHistoryEntry } from "./watch-history";

const API_URL = "/api/me/data/history";
const SAVE_DELAY_MS = 1000; // รอให้หยุดเปลี่ยนครู่หนึ่งค่อยส่ง ไม่ยิงเซิร์ฟเวอร์ทุกครั้งที่เปิดคลิป

export function useWatchHistory() {
  const [entries, setEntries] = useState<WatchHistoryEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string>();
  const canPersist = useRef(true);
  const remote = useRef(false); // true = ล็อกอินอยู่ ใช้เซิร์ฟเวอร์เป็นที่เก็บ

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
        /* เซิร์ฟเวอร์ใช้ไม่ได้ → ใช้ของในเบราว์เซอร์ */
      }
      if (!fromServer) {
        try {
          saved = readWatchHistory(localStorage.getItem(HISTORY_KEY));
        } catch {
          canPersist.current = false;
          setError("เบราว์เซอร์ไม่อนุญาตให้บันทึกประวัติ ประวัติจะอยู่เฉพาะการเปิดหน้านี้");
        }
      }
      if (cancelled) return;
      remote.current = fromServer;
      // คลิปที่เปิดระหว่างรอโหลด (ถ้ามี) รวมเข้ากับประวัติที่โหลดมา
      setEntries((old) => old.length ? readWatchHistory(JSON.stringify([...old, ...saved])) : saved);
      setLoaded(true);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!loaded) return;
    if (remote.current) {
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
    }
    if (!canPersist.current) return;
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(entries)); setError(undefined); }
    catch { setError("บันทึกประวัติในเบราว์เซอร์ไม่ได้ ประวัติใหม่จะอยู่เฉพาะการเปิดหน้านี้"); }
  }, [entries, loaded]);

  const record = useCallback((video: VideoItem) => setEntries((old) => recordVisit(old, video)), []);
  return {
    entries, loaded, error, record,
    remove: (id: string) => setEntries((old) => old.filter((entry) => entry.video.id !== id)),
    clear: () => setEntries([]),
  };
}
