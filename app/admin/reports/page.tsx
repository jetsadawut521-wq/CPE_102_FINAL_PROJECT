"use client";
// app/admin/reports/page.tsx — admin ดูรายงานปัญหาผลวิเคราะห์ (เป็นแค่การแจ้ง)
// แก้จริงโดยกด "เปิดคลิปเพื่อแก้" → ปรับในหน้าคลิป → กด "ใช้ผลของฉันเป็นผลหลัก" (รายงานที่เกี่ยวข้องจะปิดเอง)
// ใช้สไตล์ของหน้า account เดิม (muverse-app / account-*) ให้ดูเป็นเว็บเดียวกัน
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useAccount } from "@/lib/use-account";

interface ReportGroup {
  videoId: string;
  reason: string;
  count: number;
  lastAt: number;
  notes: { username: string; note: string; at: number }[];
}

const REASON_TH: Record<string, string> = {
  "highlights-wrong": "ไฮไลต์ผิดช่วง",
  "highlights-missing": "ไม่มีไฮไลต์",
  "tempo-wrong": "BPM / จังหวะผิด",
  "formation-wrong": "ฟอร์เมชันผิด",
  other: "อื่น ๆ",
};

const when = (sec: number) => new Date(sec * 1000).toLocaleString("th-TH", { dateStyle: "medium", timeStyle: "short" });

export default function AdminReportsPage() {
  const account = useAccount({ requireLogin: true });
  const admin = (account.user as { isAdmin?: boolean } | null)?.isAdmin === true;
  const [reports, setReports] = useState<ReportGroup[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    const res = await fetch("/api/admin/reports", { cache: "no-store" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(data.error ?? "โหลดรายงานไม่สำเร็จ");
      return;
    }
    setReports(data.reports);
  }, []);

  useEffect(() => {
    if (admin) void load();
  }, [admin, load]);

  async function act(r: ReportGroup, action: "dismiss" | "reset-audio") {
    if (action === "reset-audio" && !window.confirm(`ลบผลวิเคราะห์เสียง (BPM) ของคลิป ${r.videoId}?\nระบบจะวิเคราะห์ใหม่เมื่อมีคนเปิดคลิปนี้`)) return;
    setBusy(`${r.videoId}:${r.reason}`);
    const res = await fetch("/api/admin/reports", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ videoId: r.videoId, reason: r.reason, action }),
    });
    setBusy(null);
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setError(data.error ?? "ทำรายการไม่สำเร็จ");
      return;
    }
    void load();
  }

  if (!account.loaded) return null;

  return (
    <main className="muverse-app" style={{ maxWidth: 960, margin: "0 auto", padding: "32px 16px 120px" }}>
      <span className="eyebrow">MUVERSE ADMIN</span>
      <h1 style={{ margin: "8px 0 4px" }}>รายงานปัญหาผลวิเคราะห์</h1>
      <p style={{ margin: "0 0 24px" }}>
        <Link href="/">← กลับหน้าหลัก</Link>
      </p>
      <p style={{ margin: "0 0 24px", opacity: 0.75 }}>
        รายงานเป็นการแจ้งเตือนเท่านั้น วิธีแก้: กด “เปิดคลิปเพื่อแก้” → ปรับไฮไลต์/ฟอร์เมชันในหน้าคลิป → กด “ใช้ผลของฉันเป็นผลหลัก” แล้วรายงานที่เกี่ยวข้องจะปิดเอง
      </p>

      {!admin && <p className="account-notice">หน้านี้สำหรับ admin เท่านั้น</p>}
      {error && <p className="account-notice" role="alert">{error}</p>}
      {admin && reports === null && !error && <p>กำลังโหลด…</p>}
      {admin && reports?.length === 0 && <p>ไม่มีรายงานค้างอยู่</p>}

      <div style={{ display: "grid", gap: 16 }}>
        {reports?.map((r) => {
          const key = `${r.videoId}:${r.reason}`;
          return (
            <article key={key} style={{ display: "grid", gridTemplateColumns: "160px 1fr", gap: 16, padding: 16, borderRadius: 20, background: "#efefeb", color: "#171717" }}>
              <a href={`https://www.youtube.com/watch?v=${r.videoId}`} target="_blank" rel="noreferrer">
                <img src={`https://i.ytimg.com/vi/${r.videoId}/mqdefault.jpg`} alt="" style={{ width: "100%", borderRadius: 12, display: "block" }} />
              </a>
              <div style={{ display: "grid", gap: 8, alignContent: "start" }}>
                <strong style={{ fontSize: 18 }}>
                  {REASON_TH[r.reason] ?? r.reason} · {r.count} คนรายงาน
                </strong>
                <small>คลิป {r.videoId} · ล่าสุด {when(r.lastAt)}</small>
                {r.notes.length > 0 && (
                  <ul style={{ margin: 0, paddingLeft: 18 }}>
                    {r.notes.map((n, i) => (
                      <li key={i}>
                        <b>{n.username}</b>: {n.note} <small>({when(n.at)})</small>
                      </li>
                    ))}
                  </ul>
                )}
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 4 }}>
                  <a href={`/?v=${r.videoId}`} style={{ display: "inline-flex", alignItems: "center", padding: "10px 18px", borderRadius: 999, background: "var(--lime)", color: "#111", fontWeight: 700, textDecoration: "none" }}>
                    เปิดคลิปเพื่อแก้
                  </a>
                  <button type="button" disabled={busy === key} onClick={() => act(r, "dismiss")}>
                    ปิดรายงาน (ผลถูกแล้ว)
                  </button>
                  {r.reason === "tempo-wrong" && (
                    <button type="button" disabled={busy === key} onClick={() => act(r, "reset-audio")}>
                      ลบผลวิเคราะห์เสียง ให้วิเคราะห์ใหม่
                    </button>
                  )}
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </main>
  );
}
