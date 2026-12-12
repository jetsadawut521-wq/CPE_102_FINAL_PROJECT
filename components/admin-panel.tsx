"use client";
// components/admin-panel.tsx — เนื้อหาหน้า admin: ข้อเสนอ Original, รายงานปัญหา และประวัติ Original / BPM กลาง
//   - ข้อเสนอ: ผู้ใช้เสนอโปรเจกต์ให้เป็น Original → admin เทียบกับ Original ปัจจุบันแล้วอนุมัติ/ปฏิเสธ (เขียนข้อความถึงผู้เสนอได้)
//   - รายงาน: เป็นแค่การแจ้ง แก้โดยเปิดคลิป ทำโปรเจกต์ที่ถูกต้อง แล้ว "ใช้เป็น Original (admin)" หรือแก้ BPM กลางในเมโทรนอม
//   - ประวัติ: Original / BPM กลางที่ถูกแทน ย้อนกลับได้ (การย้อนกลับก็ถูกเก็บในประวัติ)
// ใช้ได้ 2 ที่: เป็นหน้าหนึ่งในแอปหลัก (embedded, มีเมนูล่าง) และหน้า /admin/reports สำหรับเปิดจากลิงก์ตรง
import { useCallback, useEffect, useState } from "react";
import { useAccount } from "@/lib/use-account";

interface ReportGroup {
  videoId: string;
  videoTitle: string | null;
  reason: string;
  count: number;
  lastAt: number;
  notes: { username: string; note: string; at: number }[];
}

type Point = { x: number; y: number; color: number; absent?: boolean };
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

type HistoryRow = {
  key: string;
  id: number;
  kind: "highlights" | "formations" | "metronome";
  videoId: string;
  videoTitle: string | null;
  replacedAt: number;
  replacedBy: string | null;
  projectName: string | null;
  bpm?: number;
  firstBeatSec?: number;
};

const REASONS: Record<string, [string, string]> = {
  "highlights-wrong": ["Highlights in the wrong place", "ไฮไลต์ผิดช่วง"],
  "highlights-missing": ["No highlights", "ไม่มีไฮไลต์"],
  "tempo-wrong": ["Wrong BPM / beat", "BPM / จังหวะผิด"],
  "formation-wrong": ["Wrong formation", "ฟอร์เมชันผิด"],
  other: ["Other", "อื่น ๆ"],
};
const COLORS = ["#ffe600", "#ff5b9a", "#4de1ff", "#a78bfa", "#ff9f43", "#68e39a", "#ff6b6b", "#5eead4", "#c084fc", "#facc15"];

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

function MiniStage({ snapshot }: { snapshot?: Snapshot }) {
  return (
    <svg className="admin-stage" viewBox="0 0 100 60" aria-hidden="true">
      {snapshot?.points.map((point, index) => (
        <circle key={index} cx={4 + point.x * 92} cy={4 + point.y * 52} r={3.2} fill={point.absent ? "#9a9a94" : COLORS[point.color % COLORS.length]} stroke="#222" strokeWidth={0.6} />
      ))}
    </svg>
  );
}

export default function AdminPanel({ th, onOpenClip }: {
  th: boolean;
  /** แอปหลักส่งมาเพื่อเปิดคลิปในหน้าเดิม ถ้าไม่มี (หน้า /admin/reports) ใช้ลิงก์ /?v= */
  onOpenClip?: (videoId: string, title: string) => void;
}) {
  const account = useAccount();
  const admin = (account.user as { isAdmin?: boolean } | null)?.isAdmin === true;
  const tr = (en: string, thai: string) => th ? thai : en;
  const when = (sec: number) => new Date(sec * 1000).toLocaleString(th ? "th-TH" : "en-GB", { dateStyle: "medium", timeStyle: "short" });
  const [reports, setReports] = useState<ReportGroup[] | null>(null);
  const [proposals, setProposals] = useState<Proposal[] | null>(null);
  const [history, setHistory] = useState<HistoryRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setError(null);
    const [reportsRes, proposalsRes, historyRes] = await Promise.all([
      fetch("/api/admin/reports", { cache: "no-store" }),
      fetch("/api/analysis/proposals?status=pending", { cache: "no-store" }),
      fetch("/api/analysis/history", { cache: "no-store" }),
    ]).catch(() => [null, null, null]);
    if (!reportsRes?.ok || !proposalsRes?.ok || !historyRes?.ok) {
      setError("load");
      return;
    }
    setReports((await reportsRes.json()).reports);
    setProposals((await proposalsRes.json()).proposals);
    const data = await historyRes.json() as {
      history: Omit<HistoryRow, "key">[];
      metronome?: { id: number; videoId: string; videoTitle: string | null; bpm: number; firstBeatSec: number; replacedAt: number; replacedBy: string | null }[];
    };
    setHistory([
      ...data.history.map((h) => ({ ...h, key: `h${h.id}` })),
      ...(data.metronome ?? []).map((m): HistoryRow => ({ ...m, key: `m${m.id}`, kind: "metronome", projectName: null })),
    ].sort((a, b) => b.replacedAt - a.replacedAt));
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
    setNotes((all) => { const next = { ...all }; delete next[key]; return next; });
    setNotice(done);
    void load();
  }

  const openClip = (videoId: string, title: string | null, label: string, primary = true) => onOpenClip
    ? <button type="button" className={primary ? "admin-link-button" : undefined} onClick={() => onOpenClip(videoId, title ?? videoId)}>{label}</button>
    : <a className="admin-link-button" href={`/?v=${videoId}`}>{label}</a>;

  const noteField = (key: string, placeholder: string) => (
    <label className="admin-note">
      <span>{tr("Message to the user (optional)", "ข้อความถึงผู้ใช้ (ไม่บังคับ)")}</span>
      <textarea rows={2} maxLength={300} value={notes[key] ?? ""} placeholder={placeholder}
        onChange={(event) => setNotes((all) => ({ ...all, [key]: event.target.value }))} />
    </label>
  );

  if (!account.loaded) return null;

  const errorText = error === "load" ? tr("Could not load the admin data.", "โหลดข้อมูลสำหรับ admin ไม่สำเร็จ")
    : error ? tr("The action failed. Try again.", "ทำรายการไม่สำเร็จ ลองอีกครั้ง") : null;

  return (
    <section className="admin-panel content-section" lang={th ? "th" : "en"} aria-labelledby="admin-panel-title">
      <span className="eyebrow">MUVERSE ADMIN</span>
      <h1 id="admin-panel-title">{tr("Originals & reports", "Original และรายงานปัญหา")}</h1>

      {!admin && <p className="account-notice">{tr("This page is for admins only.", "หน้านี้สำหรับ admin เท่านั้น")}</p>}
      {errorText && <p className="account-notice" role="alert">{errorText}</p>}
      {notice && <p className="account-notice" role="status">{notice}</p>}

      {admin && <>
        <h2>{tr("Proposals for the Original", "ข้อเสนอให้เป็น Original")}</h2>
        <p className="admin-hint">{tr(
          "Approving replaces the clip's Original for everyone. The previous Original is kept in the history below. The person who proposed sees your answer and message.",
          "อนุมัติแล้ว Original ของคลิปจะเปลี่ยนสำหรับทุกคน ฉบับเดิมเก็บไว้ในประวัติด้านล่าง ผู้เสนอจะเห็นผลและข้อความของคุณ")}</p>
        {proposals === null && !error && <p>{tr("Loading…", "กำลังโหลด…")}</p>}
        {proposals?.length === 0 && <p>{tr("No proposals waiting.", "ไม่มีข้อเสนอรอตรวจ")}</p>}
        <div className="admin-list">
          {proposals?.map((p) => {
            const key = `proposal:${p.id}`;
            const proposed = p.formations?.formations ?? [];
            const current = p.original.formations?.formations ?? [];
            return (
              <article key={p.id} className="admin-card">
                <img src={`https://i.ytimg.com/vi/${p.videoId}/mqdefault.jpg`} alt="" />
                <div className="admin-card__body">
                  <strong className="admin-card__title">{p.projectName}</strong>
                  <small>{p.videoTitle ?? p.videoId} · {tr("by", "โดย")} {p.username} · {when(p.createdAt)}</small>
                  {p.note && <p className="admin-quote">“{p.note}”</p>}
                  {p.formations && <div className="admin-compare">
                    <small>{tr(`Formation: ${proposed.length} snapshots (Original now: ${current.length})`, `ฟอร์เมชัน: ${proposed.length} ช่วง (Original ตอนนี้: ${current.length})`)}</small>
                    <div className="admin-compare__row">
                      <small>{tr("Proposed", "ที่เสนอ")}</small>
                      {proposed.slice(0, 4).map((snapshot, index) => <MiniStage key={index} snapshot={snapshot} />)}
                    </div>
                    <div className="admin-compare__row">
                      <small>Original</small>
                      {current.length ? current.slice(0, 4).map((snapshot, index) => <MiniStage key={index} snapshot={snapshot} />) : <small>{tr("none", "ไม่มี")}</small>}
                    </div>
                  </div>}
                  {p.highlights && <small>
                    {tr("Highlights", "ไฮไลต์")}: {p.highlights.segments.map((s) => `${clock(s.start)}–${clock(s.end)}`).join(", ")}
                    {" · "}Original: {p.original.highlights?.segments.map((s) => `${clock(s.start)}–${clock(s.end)}`).join(", ") || tr("none", "ไม่มี")}
                  </small>}
                  {!p.highlights && <small>{tr("Highlights: not included (the Original highlights stay)", "ไฮไลต์: ไม่ได้เสนอ (ใช้ไฮไลต์ Original เดิม)")}</small>}
                  {noteField(key, tr("e.g. Thanks! / The bridge section is off by one count", "เช่น ขอบคุณครับ / ช่วง bridge ยังคลาดไป 1 จังหวะ"))}
                  <div className="admin-actions">
                    {openClip(p.videoId, p.videoTitle, tr("Open clip", "เปิดคลิป"))}
                    {confirming === key
                      ? <button type="button" disabled={busy === key} onClick={() => post(key, `/api/analysis/proposals/${p.id}`, { action: "approve", note: notes[key] ?? "" },
                        tr("Approved. The Original was replaced.", "อนุมัติแล้ว Original ถูกแทนที่แล้ว"))}>
                        {tr("Confirm: replace the Original", "ยืนยัน: ใช้แทน Original")}</button>
                      : <button type="button" disabled={busy === key} onClick={() => setConfirming(key)}>{tr("Approve", "อนุมัติ")}</button>}
                    <button type="button" disabled={busy === key} onClick={() => post(key, `/api/analysis/proposals/${p.id}`, { action: "reject", note: notes[key] ?? "" },
                      tr("Proposal rejected.", "ปฏิเสธข้อเสนอแล้ว"))}>{tr("Reject", "ปฏิเสธ")}</button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>

        <h2>{tr("Reports", "รายงานปัญหา")}</h2>
        <p className="admin-hint">{tr(
          "Reports are notifications only. To fix highlights or formation, open the clip, make a correct project, then choose “Use as Original (admin)”. To fix BPM, open the clip and use “Set as Original BPM” in the metronome. Related reports close automatically and the people who reported see that it was fixed.",
          "รายงานเป็นการแจ้งเตือนเท่านั้น แก้ไฮไลต์/ฟอร์เมชัน: เปิดคลิป ทำโปรเจกต์ที่ถูกต้อง แล้วเลือก “ใช้เป็น Original (admin)” แก้ BPM: เปิดคลิปแล้วกด “ตั้งเป็น BPM กลาง” ในเมโทรนอม รายงานที่เกี่ยวข้องจะปิดเอง และคนที่รายงานจะเห็นว่าแก้แล้ว")}</p>
        {reports === null && !error && <p>{tr("Loading…", "กำลังโหลด…")}</p>}
        {reports?.length === 0 && <p>{tr("No open reports.", "ไม่มีรายงานค้างอยู่")}</p>}
        <div className="admin-list">
          {reports?.map((r) => {
            const key = `${r.videoId}:${r.reason}`;
            const reason = REASONS[r.reason];
            return (
              <article key={key} className="admin-card">
                <img src={`https://i.ytimg.com/vi/${r.videoId}/mqdefault.jpg`} alt="" />
                <div className="admin-card__body">
                  <strong className="admin-card__title">
                    {reason ? tr(reason[0], reason[1]) : r.reason} · {tr(r.count === 1 ? "1 report" : `${r.count} reports`, `${r.count} คนรายงาน`)}
                  </strong>
                  <small>{r.videoTitle ?? `${tr("Clip", "คลิป")} ${r.videoId}`} · {tr("latest", "ล่าสุด")} {when(r.lastAt)}</small>
                  {r.notes.length > 0 && (
                    <ul className="admin-notes">
                      {r.notes.map((n, i) => (
                        <li key={i}><b>{n.username}</b>: {n.note} <small>({when(n.at)})</small></li>
                      ))}
                    </ul>
                  )}
                  {noteField(key, tr("e.g. Checked — the beat is correct for the dance count", "เช่น ตรวจแล้ว จังหวะตรงกับนับเต้น"))}
                  <div className="admin-actions">
                    {openClip(r.videoId, r.videoTitle, tr("Open clip to fix", "เปิดคลิปเพื่อแก้"))}
                    <button type="button" disabled={busy === key} onClick={() => post(key, "/api/admin/reports", { videoId: r.videoId, reason: r.reason, action: "dismiss", note: notes[key] ?? "" },
                      tr("Report closed.", "ปิดรายงานแล้ว"))}>
                      {tr("Close report (result is correct)", "ปิดรายงาน (ผลถูกแล้ว)")}
                    </button>
                    {r.reason === "tempo-wrong" && (confirming === key
                      ? <button type="button" disabled={busy === key} onClick={() => post(key, "/api/admin/reports", { videoId: r.videoId, reason: r.reason, action: "reset-audio", note: notes[key] ?? "" },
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
        <p className="admin-hint">{tr(
          "Each row is an Original (formation, highlights or BPM) that was replaced. Reverting puts that version back and keeps the current one in this list.",
          "แต่ละแถวคือ Original (ฟอร์เมชัน ไฮไลต์ หรือ BPM) ที่เคยถูกแทน ย้อนกลับจะนำฉบับนั้นกลับมาใช้ และเก็บฉบับปัจจุบันไว้ในรายการนี้")}</p>
        {history?.length === 0 && <p>{tr("No changes yet.", "ยังไม่มีการเปลี่ยน Original")}</p>}
        <div className="admin-history">
          {history?.map((h) => {
            const key = `history:${h.key}`;
            const kind = h.kind === "formations" ? tr("Formation", "ฟอร์เมชัน")
              : h.kind === "highlights" ? tr("Highlights", "ไฮไลต์")
              : `BPM ${Math.round((h.bpm ?? 0) * 10) / 10}`;
            const how = h.kind === "metronome" ? tr("BPM change", "แก้ BPM")
              : h.projectName ? `${tr("by project", "ด้วยโปรเจกต์")} “${h.projectName}”` : tr("direct edit or revert", "แก้โดยตรงหรือย้อนกลับ");
            return (
              <div key={h.key} className="admin-history__row">
                <span>
                  <b>{kind}</b> · {h.videoTitle ?? h.videoId}
                  <br /><small>{tr("Replaced", "ถูกแทนเมื่อ")} {when(h.replacedAt)}{h.replacedBy ? ` · ${h.replacedBy}` : ""} · {how}</small>
                </span>
                {confirming === key
                  ? <button type="button" disabled={busy === key} onClick={() => post(key, "/api/analysis/history", { id: h.id, action: "revert", ...(h.kind === "metronome" ? { kind: "metronome" } : {}) },
                    tr("Reverted. The previous version is back.", "ย้อนกลับแล้ว ใช้ฉบับนั้นเป็น Original")) }>{tr("Confirm revert", "ยืนยันย้อนกลับ")}</button>
                  : <button type="button" disabled={busy === key} onClick={() => setConfirming(key)}>{tr("Revert to this version", "ย้อนกลับเป็นฉบับนี้")}</button>}
              </div>
            );
          })}
        </div>
      </>}
    </section>
  );
}
