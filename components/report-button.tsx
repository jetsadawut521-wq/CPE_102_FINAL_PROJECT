"use client";
// components/report-button.tsx — ปุ่ม "รายงาน" ข้างปุ่ม + playlist / หัวใจ
// กดแล้วเปิดกล่องให้เลือกเหตุผล + พิมพ์รายละเอียด ส่งไปที่ /api/analysis/report ให้ admin ตรวจที่ /admin/reports
import { useRef, useState } from "react";

export const REPORT_REASONS = [
  { id: "highlights-wrong", en: "Highlight is in the wrong place", th: "ไฮไลต์ผิดช่วง" },
  { id: "highlights-missing", en: "No highlight", th: "ไม่มีไฮไลต์" },
  { id: "tempo-wrong", en: "BPM / beat is wrong", th: "BPM / จังหวะผิด" },
  { id: "formation-wrong", en: "Formation is wrong", th: "ฟอร์เมชันผิด" },
  { id: "other", en: "Other", th: "อื่น ๆ" },
] as const;

export default function ReportButton({ videoId, videoTitle = "", language = "English", compact = false }: { videoId: string; videoTitle?: string; language?: string; compact?: boolean }) {
  const th = language === "ไทย";
  const tr = (en: string, thai: string) => (th ? thai : en);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [reason, setReason] = useState<string>("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);

  function open() {
    setReason("");
    setNote("");
    setMessage(null);
    dialogRef.current?.showModal();
  }

  function close() {
    dialogRef.current?.close();
  }

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (!reason) {
      setMessage({ text: tr("Choose a reason first.", "เลือกเหตุผลก่อนครับ"), ok: false });
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/analysis/report", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ videoId, reason, note, videoTitle }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(tr("Could not send the report.", data.error ?? "ส่งรายงานไม่สำเร็จ"));
      setMessage({
        text: res.status === 201 ? tr("Report sent. Thank you!", "ส่งรายงานแล้ว ขอบคุณครับ") : tr("You already reported this. An admin will check it.", "คุณรายงานเรื่องนี้ไว้แล้ว รอ admin ตรวจสอบ"),
        ok: true,
      });
      window.setTimeout(close, 1500);
    } catch (err) {
      setMessage({ text: err instanceof Error ? err.message : tr("Could not send the report.", "ส่งรายงานไม่สำเร็จ"), ok: false });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" className={compact ? "video-info-action-button" : undefined} onClick={open}
        aria-label={compact ? tr("Report", "รายงาน") : undefined} title={tr("Report a problem with this clip", "รายงานปัญหาของคลิปนี้")}>
        {compact ? <><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 21V4m0 0h12l-2 4 2 4H5Z" /></svg><span className="sr-only">{tr("Report", "รายงาน")}</span></> : <>⚑ {tr("Report", "รายงาน")}</>}
      </button>

      <dialog
        ref={dialogRef}
        onClick={(e) => e.target === dialogRef.current && close()} // คลิกนอกกล่อง = ปิด
        style={{ width: "min(400px, calc(100vw - 32px))", padding: 0, border: 0, borderRadius: 26, background: "#fff", color: "#171717", boxShadow: "0 12px 45px #1112" }}
      >
        <form onSubmit={send} style={{ display: "grid", gap: 12, padding: "24px 24px 20px" }}>
          <h2 style={{ margin: 0, fontSize: 21 }}>{tr("Report a problem", "รายงานปัญหาของคลิปนี้")}</h2>

          <div role="radiogroup" style={{ display: "grid", gap: 4 }}>
            {REPORT_REASONS.map((r) => (
              <label key={r.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "6px 4px", fontSize: 16, cursor: "pointer" }}>
                <input type="radio" name="report-reason" value={r.id} checked={reason === r.id} onChange={() => setReason(r.id)} />
                {th ? r.th : r.en}
              </label>
            ))}
          </div>

          <textarea
            value={note}
            maxLength={500}
            rows={3}
            onChange={(e) => setNote(e.target.value)}
            placeholder={tr("More details (optional)", "รายละเอียดเพิ่มเติม (ไม่บังคับ)")}
            style={{ width: "100%", padding: "10px 12px", border: "1px solid #171717", borderRadius: 12, background: "#efefeb", color: "#171717", font: "inherit", resize: "vertical" }}
          />

          {message && (
            <p role="status" style={{ margin: 0, color: message.ok ? "#2f7d32" : "#c00" }}>
              {message.text}
            </p>
          )}

          <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", alignItems: "center" }}>
            <button type="button" onClick={close}>{tr("Cancel", "ยกเลิก")}</button>
            <button type="submit" className="settings-login" disabled={busy} style={{ width: "auto", minHeight: 44, marginTop: 0, padding: "0 22px" }}>
              {busy ? tr("Sending…", "กำลังส่ง…") : tr("Send report", "ส่งรายงาน")}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}
