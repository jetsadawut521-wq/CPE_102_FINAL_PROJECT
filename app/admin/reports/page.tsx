"use client";
// app/admin/reports/page.tsx — หน้า admin: ข้อเสนอ Original, รายงานปัญหาผลวิเคราะห์ และประวัติ Original
//   - ข้อเสนอ: ผู้ใช้เสนอโปรเจกต์ให้เป็น Original → admin เทียบกับ Original ปัจจุบันแล้วอนุมัติ/ปฏิเสธ
//   - รายงาน: เป็นแค่การแจ้ง แก้โดยเปิดคลิป ทำโปรเจกต์ที่ถูกต้อง แล้ว "ใช้เป็น Original (admin)" (รายงานที่เกี่ยวข้องปิดเอง)
//   - ประวัติ: Original ที่ถูกแทน ย้อนกลับได้ (การย้อนกลับก็ถูกเก็บในประวัติ)
// ใช้สไตล์ของหน้า account เดิม (muverse-app / account-*) ให้ดูเป็นเว็บเดียวกัน ภาษาตามที่ตั้งไว้ในหน้าหลัก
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

type Point = { x: number; y: number; color: number };
type Snapshot = { time: number; points: Point[] };
type Segment = { start: number; end: number; label?: string };

interface Proposal {
  id: number;
  videoId: string;
  videoTitle: string | null;
  projectName: string;
  note: string | null;
  username: string;
  createdAt: number;
  formations: { formations: Snapshot[] } | null;
  highlights: { segments: Segment[] } | null;
  original: { formations: { formations: Snapshot[] } | null; highlights: { segments: Segment[] } | null };
}

interface HistoryEntry {
  id: number;
  videoId: string;
  kind: "highlights" | "formations";
  replacedAt: number;
  replacedBy: string | null;
  projectName: string | null;
  videoTitle: string | null;
}

const REASONS: Record<string, [string, string]> = {
  "highlights-wrong": ["Highlights in the wrong place", "ไฮไลต์ผิดช่วง"],
  "highlights-missing": ["No highlights", "ไม่มีไฮไลต์"],
  "tempo-wrong": ["Wrong BPM / beat", "BPM / จังหวะผิด"],
  "formation-wrong": ["Wrong formation", "ฟอร์เมชันผิด"],
  other: ["Other", "อื่น ๆ"],
};
const COLORS = ["#ffe600", "#ff5b9a", "#4de1ff", "#a78bfa", "#ff9f43", "#68e39a", "#ff6b6b", "#5eead4", "#c084fc", "#facc15"];
const card = { display: "grid", gridTemplateColumns: "160px 1fr", gap: 16, padding: 16, borderRadius: 20, background: "#efefeb", color: "#171717" } as const;
const linkButton = { display: "inline-flex", alignItems: "center", padding: "10px 18px", borderRadius: 999, background: "var(--lime)", color: "#111", fontWeight: 700, textDecoration: "none" } as const;

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

function MiniStage({ snapshot }: { snapshot?: Snapshot }) {
  return (
    <svg viewBox="0 0 100 60" style={{ width: 120, height: 72, background: "#fff", borderRadius: 8, border: "1px solid #d8d8d0" }} aria-hidden="true">
      {snapshot?.points.map((point, index) => (
        <circle key={index} cx={4 + point.x * 92} cy={4 + point.y * 52} r={3.2} fill={COLORS[point.color % COLORS.length]} stroke="#222" strokeWidth={0.6} />
      ))}
    </svg>
  );
}

export default function AdminReportsPage() {
  const account = useAccount({ requireLogin: true });
  const admin = (account.user as { isAdmin?: boolean } | null)?.isAdmin === true;
  const [th, setTh] = useState(false);
  const tr = (en: string, thai: string) => th ? thai : en;
  const when = (sec: number) => new Date(sec * 1000).toLocaleString(th ? "th-TH" : "en-GB", { dateStyle: "medium", timeStyle: "short" });
  const [reports, setReports] = useState<ReportGroup[] | null>(null);
  const [proposals, setProposals] = useState<Proposal[] | null>(null);
  const [history, setHistory] = useState<HistoryEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);

  useEffect(() => {
    try { setTh(window.localStorage.getItem("muverse:language") === "ไทย"); } catch { /* storage unavailable */ }
  }, []);

  const load = useCallback(async () => {
    setError(null);
    const [reportsRes, proposalsRes, historyRes] = await Promise.all([
      fetch("/api/admin/reports", { cache: "no-store" }),
      fetch("/api/analysis/proposals?status=pending", { cache: "no-store" }),
      fetch("/api/analysis/history", { cache: "no-store" }),
    ]);
    if (!reportsRes.ok || !proposalsRes.ok || !historyRes.ok) {
      setError("load");
      return;
    }
    setReports((await reportsRes.json()).reports);
    setProposals((await proposalsRes.json()).proposals);
    setHistory((await historyRes.json()).history);
  }, []);

  useEffect(() => {
    if (admin) void load();
  }, [admin, load]);

  async function post(key: string, url: string, body: unknown, done: string) {
    setBusy(key);
    setConfirming(null);
    setNotice(null);
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
    setBusy(null);
    if (!res?.ok) {
      setError("action");
      return;
    }
    setNotice(done);
    void load();
  }

  if (!account.loaded) return null;

  const errorText = error === "load" ? tr("Could not load the admin data.", "โหลดข้อมูลสำหรับ admin ไม่สำเร็จ")
    : error ? tr("The action failed. Try again.", "ทำรายการไม่สำเร็จ ลองอีกครั้ง") : null;

  return (
    <main className="muverse-app" lang={th ? "th" : "en"} style={{ maxWidth: 960, margin: "0 auto", padding: "32px 16px 120px" }}>
      <span className="eyebrow">MUVERSE ADMIN</span>
      <h1 style={{ margin: "8px 0 4px" }}>{tr("Originals & reports", "Original และรายงานปัญหา")}</h1>
      <p style={{ margin: "0 0 24px" }}>
        <Link href="/">{tr("← Back to home", "← กลับหน้าหลัก")}</Link>
      </p>

      {!admin && <p className="account-notice">{tr("This page is for admins only.", "หน้านี้สำหรับ admin เท่านั้น")}</p>}
      {errorText && <p className="account-notice" role="alert">{errorText}</p>}
      {notice && <p className="account-notice" role="status">{notice}</p>}

      {admin && <>
        <h2>{tr("Proposals for the Original", "ข้อเสนอให้เป็น Original")}</h2>
        <p style={{ margin: "0 0 16px", opacity: 0.75 }}>{tr(
          "Approving replaces the clip's Original for everyone. The previous Original is kept in the history below.",
          "อนุมัติแล้ว Original ของคลิปจะเปลี่ยนสำหรับทุกคน ฉบับเดิมเก็บไว้ในประวัติด้านล่าง")}</p>
        {proposals === null && !error && <p>{tr("Loading…", "กำลังโหลด…")}</p>}
        {proposals?.length === 0 && <p>{tr("No proposals waiting.", "ไม่มีข้อเสนอรอตรวจ")}</p>}
        <div style={{ display: "grid", gap: 16, marginBottom: 32 }}>
          {proposals?.map((p) => {
            const key = `proposal:${p.id}`;
            const proposed = p.formations?.formations ?? [];
            const current = p.original.formations?.formations ?? [];
            return (
              <article key={p.id} style={card}>
                <a href={`/?v=${p.videoId}`}>
                  <img src={`https://i.ytimg.com/vi/${p.videoId}/mqdefault.jpg`} alt="" style={{ width: "100%", borderRadius: 12, display: "block" }} />
                </a>
                <div style={{ display: "grid", gap: 8, alignContent: "start" }}>
                  <strong style={{ fontSize: 18 }}>{p.projectName}</strong>
                  <small>{p.videoTitle ?? p.videoId} · {tr("by", "โดย")} {p.username} · {when(p.createdAt)}</small>
                  {p.note && <p style={{ margin: 0 }}>“{p.note}”</p>}
                  {p.formations && <div style={{ display: "grid", gap: 4 }}>
                    <small>{tr(`Formation: ${proposed.length} snapshots (Original now: ${current.length})`, `ฟอร์เมชัน: ${proposed.length} ช่วง (Original ตอนนี้: ${current.length})`)}</small>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                      <small style={{ width: 70 }}>{tr("Proposed", "ที่เสนอ")}</small>
                      {proposed.slice(0, 4).map((snapshot, index) => <MiniStage key={index} snapshot={snapshot} />)}
                    </div>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                      <small style={{ width: 70 }}>Original</small>
                      {current.length ? current.slice(0, 4).map((snapshot, index) => <MiniStage key={index} snapshot={snapshot} />) : <small>{tr("none", "ไม่มี")}</small>}
                    </div>
                  </div>}
                  {p.highlights && <small>
                    {tr("Highlights", "ไฮไลต์")}: {p.highlights.segments.map((s) => `${clock(s.start)}–${clock(s.end)}`).join(", ")}
                    {" · "}Original: {p.original.highlights?.segments.map((s) => `${clock(s.start)}–${clock(s.end)}`).join(", ") || tr("none", "ไม่มี")}
                  </small>}
                  {!p.highlights && <small>{tr("Highlights: not included", "ไฮไลต์: ไม่ได้เสนอ")}</small>}
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 4 }}>
                    <a href={`/?v=${p.videoId}`} style={linkButton}>{tr("Open clip", "เปิดคลิป")}</a>
                    {confirming === key
                      ? <button type="button" disabled={busy === key} onClick={() => post(key, `/api/analysis/proposals/${p.id}`, { action: "approve" },
                        tr("Approved. The Original was replaced.", "อนุมัติแล้ว Original ถูกแทนที่แล้ว"))}>
                        {tr("Confirm: replace the Original", "ยืนยัน: ใช้แทน Original")}</button>
                      : <button type="button" disabled={busy === key} onClick={() => setConfirming(key)}>{tr("Approve", "อนุมัติ")}</button>}
                    <button type="button" disabled={busy === key} onClick={() => post(key, `/api/analysis/proposals/${p.id}`, { action: "reject" },
                      tr("Proposal rejected.", "ปฏิเสธข้อเสนอแล้ว"))}>{tr("Reject", "ปฏิเสธ")}</button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>

        <h2>{tr("Reports", "รายงานปัญหา")}</h2>
        <p style={{ margin: "0 0 16px", opacity: 0.75 }}>{tr(
          "Reports are notifications only. To fix one, open the clip, make a correct project, then choose “Use as Original (admin)”. Related reports close automatically.",
          "รายงานเป็นการแจ้งเตือนเท่านั้น วิธีแก้: เปิดคลิป ทำโปรเจกต์ที่ถูกต้อง แล้วเลือก “ใช้เป็น Original (admin)” รายงานที่เกี่ยวข้องจะปิดเอง")}</p>
        {reports === null && !error && <p>{tr("Loading…", "กำลังโหลด…")}</p>}
        {reports?.length === 0 && <p>{tr("No open reports.", "ไม่มีรายงานค้างอยู่")}</p>}
        <div style={{ display: "grid", gap: 16, marginBottom: 32 }}>
          {reports?.map((r) => {
            const key = `${r.videoId}:${r.reason}`;
            const reason = REASONS[r.reason];
            return (
              <article key={key} style={card}>
                <a href={`https://www.youtube.com/watch?v=${r.videoId}`} target="_blank" rel="noreferrer">
                  <img src={`https://i.ytimg.com/vi/${r.videoId}/mqdefault.jpg`} alt="" style={{ width: "100%", borderRadius: 12, display: "block" }} />
                </a>
                <div style={{ display: "grid", gap: 8, alignContent: "start" }}>
                  <strong style={{ fontSize: 18 }}>
                    {reason ? tr(reason[0], reason[1]) : r.reason} · {tr(`${r.count} reports`, `${r.count} คนรายงาน`)}
                  </strong>
                  <small>{tr("Clip", "คลิป")} {r.videoId} · {tr("latest", "ล่าสุด")} {when(r.lastAt)}</small>
                  {r.notes.length > 0 && (
                    <ul style={{ margin: 0, paddingLeft: 18 }}>
                      {r.notes.map((n, i) => (
                        <li key={i}><b>{n.username}</b>: {n.note} <small>({when(n.at)})</small></li>
                      ))}
                    </ul>
                  )}
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 4 }}>
                    <a href={`/?v=${r.videoId}`} style={linkButton}>{tr("Open clip to fix", "เปิดคลิปเพื่อแก้")}</a>
                    <button type="button" disabled={busy === key} onClick={() => post(key, "/api/admin/reports", { videoId: r.videoId, reason: r.reason, action: "dismiss" },
                      tr("Report closed.", "ปิดรายงานแล้ว"))}>
                      {tr("Close report (result is correct)", "ปิดรายงาน (ผลถูกแล้ว)")}
                    </button>
                    {r.reason === "tempo-wrong" && (confirming === key
                      ? <button type="button" disabled={busy === key} onClick={() => post(key, "/api/admin/reports", { videoId: r.videoId, reason: r.reason, action: "reset-audio" },
                        tr("Audio analysis removed. It runs again when someone opens the clip.", "ลบผลวิเคราะห์เสียงแล้ว ระบบจะวิเคราะห์ใหม่เมื่อมีคนเปิดคลิป"))}>
                        {tr("Confirm: delete the audio analysis", "ยืนยัน: ลบผลวิเคราะห์เสียง")}</button>
                      : <button type="button" disabled={busy === key} onClick={() => setConfirming(key)}>
                        {tr("Delete the audio analysis to re-analyze", "ลบผลวิเคราะห์เสียง ให้วิเคราะห์ใหม่")}</button>)}
                  </div>
                </div>
              </article>
            );
          })}
        </div>

        <h2>{tr("Original history", "ประวัติ Original")}</h2>
        <p style={{ margin: "0 0 16px", opacity: 0.75 }}>{tr(
          "Each row is an Original that was replaced. Reverting puts that version back and keeps the current one in this list.",
          "แต่ละแถวคือ Original ที่เคยถูกแทน ย้อนกลับจะนำฉบับนั้นกลับมาใช้ และเก็บฉบับปัจจุบันไว้ในรายการนี้")}</p>
        {history?.length === 0 && <p>{tr("No changes yet.", "ยังไม่มีการเปลี่ยน Original")}</p>}
        <div style={{ display: "grid", gap: 8 }}>
          {history?.map((h) => {
            const key = `history:${h.id}`;
            return (
              <div key={h.id} style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", padding: "10px 14px", borderRadius: 14, background: "#efefeb", color: "#171717" }}>
                <span style={{ flex: "1 1 280px" }}>
                  <b>{h.kind === "formations" ? tr("Formation", "ฟอร์เมชัน") : tr("Highlights", "ไฮไลต์")}</b> · {h.videoTitle ?? h.videoId}
                  <br /><small>{tr("Replaced", "ถูกแทนเมื่อ")} {when(h.replacedAt)}{h.replacedBy ? ` · ${h.replacedBy}` : ""}{h.projectName ? ` · ${tr("by project", "ด้วยโปรเจกต์")} “${h.projectName}”` : ` · ${tr("direct edit or revert", "แก้โดยตรงหรือย้อนกลับ")}`}</small>
                </span>
                {confirming === key
                  ? <button type="button" disabled={busy === key} onClick={() => post(key, "/api/analysis/history", { id: h.id, action: "revert" },
                    tr("Reverted. The previous version is back.", "ย้อนกลับแล้ว ใช้ฉบับนั้นเป็น Original")) }>{tr("Confirm revert", "ยืนยันย้อนกลับ")}</button>
                  : <button type="button" disabled={busy === key} onClick={() => setConfirming(key)}>{tr("Revert to this version", "ย้อนกลับเป็นฉบับนี้")}</button>}
              </div>
            );
          })}
        </div>
      </>}
    </main>
  );
}
