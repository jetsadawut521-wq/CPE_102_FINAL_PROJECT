"use client";
// components/propose-original.tsx — เสนอโปรเจกต์ให้เป็น Original ของคลิป (admin: ใช้แทน Original ทันที)
// ส่งสำเนาโปรเจกต์ ณ ตอนนี้: ฟอร์เมชันทุกช่วง + ไฮไลต์ (เฉพาะถ้าโปรเจกต์มีไฮไลต์ของตัวเอง) + มุมพื้นเวที
import { useEffect, useRef, useState } from "react";
import { syncAnalysis } from "@/lib/analysis-storage";
import type { ConfirmedFormationProject } from "@/components/formation-projects";

const ERRORS: Record<string, [string, string]> = {
  "login-required": ["Log in to propose a project.", "เข้าสู่ระบบเพื่อเสนอโปรเจกต์"],
  "admin-only": ["Only admins can replace the Original.", "เฉพาะ admin ที่ใช้แทน Original ได้"],
  "nothing-to-propose": ["This project has no formation or highlights to propose.", "โปรเจกต์นี้ไม่มีฟอร์เมชันหรือไฮไลต์ให้เสนอ"],
  "too-large": ["This project is too large to send.", "โปรเจกต์นี้ใหญ่เกินกว่าจะส่งได้"],
};

export default function ProposeOriginalDialog({ project, language, isAdmin, onClose }: {
  project: ConfirmedFormationProject | null;
  language: string;
  isAdmin: boolean;
  onClose: () => void;
}) {
  const tr = (en: string, th: string) => language === "ไทย" ? th : en;
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, setPending] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!project || !dialog) return;
    setNote("");
    setResult(null);
    setPending(null);
    if (!dialog.open) dialog.showModal();
    void fetch(`/api/analysis/proposals?videoId=${project.video.id}`, { cache: "no-store" })
      .then((response) => response.ok ? response.json() : null)
      .then((data: { pending?: { projectName: string } | null } | null) => setPending(data?.pending?.projectName ?? null))
      .catch(() => {});
  }, [project]);

  if (!project) return null;
  const sections = project.plan.filter((section) => section.points.length).length;
  const ownHighlights = project.highlights?.length ?? 0;

  async function send(apply: boolean) {
    if (!project) return;
    setBusy(true);
    setResult(null);
    try {
      const response = await fetch("/api/analysis/proposals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          videoId: project.video.id, videoTitle: project.video.title, projectName: project.name,
          plan: project.plan, ...(ownHighlights ? { highlights: project.highlights } : {}),
          ...(project.stageCorners ? { stageCorners: project.stageCorners } : {}), note, apply,
        }),
      });
      const data = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) {
        const message = ERRORS[data.error ?? ""] ?? ["Could not send. Try again.", "ส่งไม่สำเร็จ ลองอีกครั้ง"];
        setResult({ ok: false, text: tr(message[0], message[1]) });
        return;
      }
      if (apply) await syncAnalysis([project.video.id], { force: true });
      setResult({ ok: true, text: apply
        ? tr("The Original now uses this project. The previous Original is kept in the history.", "Original ใช้โปรเจกต์นี้แล้ว ฉบับเดิมเก็บไว้ในประวัติ")
        : tr("Sent. An admin will review it. You can keep editing the project; the proposal keeps this version.",
          "ส่งแล้ว admin จะตรวจให้ แก้โปรเจกต์ต่อได้ ข้อเสนอใช้ฉบับ ณ ตอนนี้") });
    } catch {
      setResult({ ok: false, text: tr("Could not send. Try again.", "ส่งไม่สำเร็จ ลองอีกครั้ง") });
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog ref={dialogRef} className="propose-original" aria-labelledby="propose-original-title" onClose={onClose}>
      <h2 id="propose-original-title">{isAdmin ? tr("Use as Original", "ใช้เป็น Original") : tr("Propose as Original", "เสนอให้เป็น Original")}</h2>
      <p className="propose-original__project">{project.name}</p>
      <ul>
        <li>{tr(`Formation: ${sections} sections`, `ฟอร์เมชัน: ${sections} ช่วง`)}</li>
        <li>{ownHighlights
          ? tr(`Highlights: ${ownHighlights} from this project`, `ไฮไลต์: ${ownHighlights} ท่อนจากโปรเจกต์นี้`)
          : tr("Highlights: not included (this project uses the Original highlights)", "ไฮไลต์: ไม่รวม (โปรเจกต์นี้ใช้ไฮไลต์ Original)")}</li>
      </ul>
      <p>{isAdmin
        ? tr("Everyone will see this as the clip's Original. Projects that copied the old Original keep their copies.",
          "ทุกคนจะเห็นสิ่งนี้เป็น Original ของคลิป โปรเจกต์ที่คัดลอก Original เดิมไปแล้วยังคงเหมือนเดิม")
        : tr("An admin reviews proposals before they replace the Original. One proposal per clip; sending again replaces it.",
          "admin จะตรวจก่อนนำไปแทน Original เสนอได้ 1 รายการต่อคลิป ส่งใหม่จะแทนรายการเดิม")}</p>
      {pending && !result && <p className="propose-original__pending">{tr(`You already have a pending proposal (“${pending}”). Sending replaces it.`,
        `คุณมีข้อเสนอที่รอตรวจอยู่แล้ว (“${pending}”) ส่งใหม่จะแทนรายการนั้น`)}</p>}
      {!isAdmin && <label>{tr("Note for the admin (optional)", "ข้อความถึง admin (ไม่บังคับ)")}
        <textarea value={note} maxLength={500} rows={3} onChange={(event) => setNote(event.target.value)} />
      </label>}
      {result && <p role={result.ok ? "status" : "alert"} className={result.ok ? "propose-original__ok" : "propose-original__error"}>{result.text}</p>}
      <div className="propose-original__actions">
        <button type="button" onClick={() => dialogRef.current?.close()}>{result?.ok ? tr("Close", "ปิด") : tr("Cancel", "ยกเลิก")}</button>
        {!result?.ok && <button type="button" className="propose-original__primary" disabled={busy || (!sections && !ownHighlights)}
          onClick={() => void send(isAdmin)}>
          {busy ? tr("Sending…", "กำลังส่ง…") : isAdmin ? tr("Replace the Original", "ใช้แทน Original") : tr("Send proposal", "ส่งข้อเสนอ")}
        </button>}
      </div>
    </dialog>
  );
}
