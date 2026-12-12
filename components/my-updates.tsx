"use client";
// components/my-updates.tsx — ข้อเสนอ Original และรายงานปัญหาของผู้ใช้ พร้อมผลจาก admin
// ดึงจาก /api/me/updates; ผลที่ "เห็นแล้ว" จำไว้ใน localStorage ต่อบัญชี (ไม่ต้องเขียนกลับเซิร์ฟเวอร์)
import { useCallback, useEffect, useRef, useState } from "react";
import { REPORT_REASONS } from "@/components/report-button";

export type MyUpdate = {
  key: string;
  kind: "proposal" | "report";
  videoId: string;
  videoTitle: string | null;
  subject: string;
  status: "pending" | "approved" | "rejected" | "open" | "fixed" | "dismissed" | "reset";
  createdAt: number;
  resolvedAt: number | null;
  adminNote: string | null;
};

const seenKey = (userId: number) => `muverse:updates-seen:v1:u${userId}`;
const isResolved = (u: MyUpdate) => u.status !== "pending" && u.status !== "open";

function readSeen(userId: number): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(seenKey(userId)) ?? "[]") as string[]); } catch { return new Set(); }
}

/** โหลดรายการของผู้ใช้ และบอกว่ามีผลใหม่ที่ยังไม่เห็นกี่รายการ */
export function useMyUpdates(userId: number | null) {
  const [updates, setUpdates] = useState<MyUpdate[]>([]);
  const [seen, setSeen] = useState<Set<string>>(new Set());
  const refresh = useCallback(() => {
    if (!userId) { setUpdates([]); return; }
    setSeen(readSeen(userId));
    fetch("/api/me/updates", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { updates?: MyUpdate[] } | null) => { if (data?.updates) setUpdates(data.updates); })
      .catch(() => undefined);
  }, [userId]);
  useEffect(() => {
    refresh();
    // เช็กใหม่เมื่อกลับมาที่แท็บ (admin อาจตัดสินระหว่างนั้น)
    const onVisible = () => { if (document.visibilityState === "visible") refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [refresh]);
  const unseen = updates.filter((u) => isResolved(u) && !seen.has(u.key));
  const markSeen = useCallback(() => {
    if (!userId) return;
    // เก็บเฉพาะคีย์ที่ยังอยู่ในรายการ กันข้อมูลโตไปเรื่อย ๆ
    const keys = updates.filter(isResolved).map((u) => u.key);
    try { localStorage.setItem(seenKey(userId), JSON.stringify(keys)); } catch { /* ignore */ }
    setSeen(new Set(keys));
  }, [updates, userId]);
  return { updates, unseen, markSeen, refresh };
}

type Tr = (en: string, th: string) => string;

export function statusLabel(u: MyUpdate, tr: Tr): string {
  switch (u.status) {
    case "pending": return tr("Waiting for review", "รอ admin ตรวจ");
    case "open": return tr("Waiting for review", "รอ admin ตรวจ");
    case "approved": return tr("Approved — now the Original", "อนุมัติแล้ว — เป็น Original แล้ว");
    case "rejected": return tr("Not approved", "ไม่ผ่านการอนุมัติ");
    case "fixed": return tr("Fixed", "แก้แล้ว");
    case "dismissed": return tr("Checked — no change needed", "ตรวจแล้ว — ผลเดิมถูกต้อง");
    case "reset": return tr("Re-analyzing the audio", "กำลังวิเคราะห์เสียงใหม่");
  }
}

function reasonLabel(id: string, th: boolean) {
  const r = REPORT_REASONS.find((x) => x.id === id);
  return r ? (th ? r.th : r.en) : id;
}

/** ข้อความสรุปสั้น ๆ สำหรับแจ้งเตือนตอนเปิดเว็บ */
export function summarizeUnseen(unseen: MyUpdate[], tr: Tr, th: boolean): string {
  if (unseen.length !== 1) return tr(`${unseen.length} of your proposals and reports have an answer.`, `ข้อเสนอและรายงานของคุณมีผลแล้ว ${unseen.length} รายการ`);
  const [u] = unseen;
  const title = u.videoTitle ? ` (${u.videoTitle})` : "";
  return u.kind === "proposal"
    ? tr(`Your proposal “${u.subject}”${title}: ${statusLabel(u, tr)}.`, `ข้อเสนอ “${u.subject}”${title}: ${statusLabel(u, tr)}`)
    : tr(`Your report “${reasonLabel(u.subject, th)}”${title}: ${statusLabel(u, tr)}.`, `รายงาน “${reasonLabel(u.subject, th)}”${title}: ${statusLabel(u, tr)}`);
}

export function MyUpdatesDialog({ open, updates, unseenKeys, tr, th, onClose, onOpenClip }: {
  open: boolean;
  updates: MyUpdate[];
  unseenKeys: Set<string>;
  tr: Tr;
  th: boolean;
  onClose: () => void;
  onOpenClip: (videoId: string, title: string) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  const date = (s: number) => new Date(s * 1000).toLocaleDateString(th ? "th-TH" : "en-GB", { day: "numeric", month: "short" });
  return <dialog ref={ref} className="my-updates" aria-labelledby="my-updates-title" onClose={onClose}>
    <h2 id="my-updates-title">{tr("My proposals & reports", "ข้อเสนอและรายงานของฉัน")}</h2>
    <p className="my-updates__hint">{tr("What you sent to the admin in the last 60 days, and the answers.", "สิ่งที่คุณส่งถึง admin ใน 60 วันที่ผ่านมา และผลการตรวจ")}</p>
    {updates.length === 0
      ? <p className="my-updates__empty">{tr("Nothing yet. Propose a project as the Original or report a problem from a clip page.", "ยังไม่มี เสนอโปรเจกต์เป็น Original หรือรายงานปัญหาได้จากหน้าคลิป")}</p>
      : <ul>
        {updates.map((u) => <li key={u.key} className={unseenKeys.has(u.key) ? "is-new" : undefined}>
          <div className="my-updates__top">
            <span className="my-updates__kind">{u.kind === "proposal" ? tr("Proposal", "ข้อเสนอ") : tr("Report", "รายงาน")}</span>
            <span className={`my-updates__status is-${u.status}`}>{statusLabel(u, tr)}</span>
          </div>
          <strong>{u.kind === "proposal" ? u.subject : reasonLabel(u.subject, th)}</strong>
          <button type="button" className="my-updates__clip" onClick={() => onOpenClip(u.videoId, u.videoTitle ?? u.videoId)}>
            {u.videoTitle ?? tr("Open clip", "เปิดคลิป")} ›
          </button>
          {u.adminNote && <p className="my-updates__note"><span>{tr("Admin:", "admin:")}</span> {u.adminNote}</p>}
          <small>{tr("Sent", "ส่งเมื่อ")} {date(u.createdAt)}{u.resolvedAt ? ` · ${tr("answered", "ตอบเมื่อ")} ${date(u.resolvedAt)}` : ""}</small>
        </li>)}
      </ul>}
    <button type="button" className="my-updates__close" onClick={onClose}>{tr("Close", "ปิด")}</button>
  </dialog>;
}
