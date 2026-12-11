"use client";
// components/analysis-actions.tsx — ปุ่มข้าง ⚑ รายงาน
//   "↺ ใช้ผลหลัก"            : เห็นเมื่อผู้ใช้เคยแก้ไฮไลต์/ฟอร์เมชันของคลิปนี้เอง เลือกหัวข้อที่จะรีเซ็ต
//   "ใช้ผลของฉันเป็นผลหลัก"  : เห็นเฉพาะ admin เลือกหัวข้อที่จะเอาผลของตัวเองไปทับผลหลัก
import { useEffect, useRef, useState } from "react";
import {
  getServerAnalysisState,
  hasAnalysisUser,
  isAnalysisAdmin,
  promoteToShared,
  resetToShared,
  syncAnalysis,
  type AnalysisKind,
  type ServerAnalysisState,
} from "@/lib/analysis-storage";

type Mode = "reset" | "promote";

const KINDS: { id: AnalysisKind; en: string; th: string }[] = [
  { id: "highlights", en: "Highlights", th: "ไฮไลต์" },
  { id: "formations", en: "Formation + floor corners", th: "ฟอร์เมชัน + มุมเวที" },
];

export default function AnalysisActions({ videoId, language = "English", compact = false }: { videoId: string; language?: string; compact?: boolean }) {
  const th = language === "ไทย";
  const tr = (en: string, thai: string) => (th ? thai : en);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [state, setState] = useState<ServerAnalysisState | null>(() => getServerAnalysisState(videoId));
  const [admin, setAdmin] = useState(isAnalysisAdmin);
  const [mode, setMode] = useState<Mode>("reset");
  const [picked, setPicked] = useState<AnalysisKind[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);

  // อัปเดตเมื่อซิงก์/บันทึกกับเซิร์ฟเวอร์เสร็จ
  useEffect(() => {
    const update = () => {
      setState(getServerAnalysisState(videoId));
      setAdmin(isAnalysisAdmin());
    };
    // ยังไม่รู้สถานะของคลิปนี้ (เช่น หลังกด F5 แล้วเว็บกู้คลิปเดิมกลับมา) → ดึงจากเซิร์ฟเวอร์
    // ลองซ้ำเมื่อรู้แล้วว่าใครล็อกอิน (event analysis-updated) แต่ไม่เกินครั้งละ 30 วินาที
    let lastTry = 0;
    const ensure = () => {
      if (!hasAnalysisUser() || getServerAnalysisState(videoId) || Date.now() - lastTry < 30_000) return;
      lastTry = Date.now();
      void syncAnalysis([videoId]);
    };
    update();
    ensure();
    window.addEventListener("muverse:analysis-server", update);
    window.addEventListener("muverse:analysis-updated", ensure);
    return () => {
      window.removeEventListener("muverse:analysis-server", update);
      window.removeEventListener("muverse:analysis-updated", ensure);
    };
  }, [videoId]);

  const hasMine = (kind: AnalysisKind) => state?.hasMine[kind] === true;
  const anyMine = KINDS.some((k) => hasMine(k.id));

  function open(next: Mode) {
    setMode(next);
    setPicked([]);
    setMessage(null);
    dialogRef.current?.showModal();
  }

  async function confirm() {
    if (!picked.length) {
      setMessage({ text: tr("Choose at least one item.", "เลือกอย่างน้อย 1 หัวข้อ"), ok: false });
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      if (mode === "reset") {
        await resetToShared(videoId, picked);
        // โหลดหน้าใหม่ ให้เครื่องมือไฮไลต์/ฟอร์เมชันอ่านผลหลักใหม่ทั้งหมด
        window.location.reload();
        return;
      }
      const result = await promoteToShared(videoId, picked);
      const names = (kinds: AnalysisKind[]) => kinds.map((k) => (th ? KINDS.find((x) => x.id === k)?.th : KINDS.find((x) => x.id === k)?.en)).join(", ");
      setMessage({
        ok: result.promoted.length > 0,
        text: [
          result.promoted.length ? tr(`Saved as the main result: ${names(result.promoted)}`, `บันทึกเป็นผลหลักแล้ว: ${names(result.promoted)}`) : "",
          result.closed ? tr(`Closed ${result.closed} related report(s).`, `ปิดรายงานที่เกี่ยวข้อง ${result.closed} รายการ`) : "",
          result.missing.length ? tr(`Not saved (you have not edited): ${names(result.missing)}`, `ไม่ได้บันทึก (คุณยังไม่ได้แก้): ${names(result.missing)}`) : "",
        ].filter(Boolean).join(" · "),
      });
    } catch (err) {
      setMessage({ text: err instanceof Error ? err.message : tr("Something went wrong.", "ทำรายการไม่สำเร็จ"), ok: false });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {/* แสดงตลอด แต่กดได้เฉพาะเมื่อเคยแก้ไฮไลต์/ฟอร์เมชันของคลิปนี้เอง (ปุ่มที่กดไม่ได้จะจางลงตาม CSS ของเว็บ) */}
      <button
        type="button"
        className={compact ? "video-info-action-button" : undefined}
        disabled={!anyMine}
        onClick={() => open("reset")}
        aria-label={compact ? tr("Use main result", "ใช้ผลหลัก") : undefined}
        title={anyMine
          ? tr("Discard your own edits and use the main result", "ทิ้งส่วนที่คุณแก้เอง แล้วใช้ผลหลัก")
          : tr("You are already using the main result", "ตอนนี้ใช้ผลหลักอยู่แล้ว")}
      >
        {compact ? <><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 11a9 9 0 1 1 2.64 6.36M3 4v7h7" /></svg><span className="sr-only">{tr("Use main result", "ใช้ผลหลัก")}</span></> : <>↺ {tr("Use main result", "ใช้ผลหลัก")}</>}
      </button>
      {admin && hasMine("highlights") && (
        <button type="button" className={compact ? "video-info-action-button" : undefined} onClick={() => open("promote")}
          aria-label={compact ? tr("Set mine as main", "ใช้ผลของฉันเป็นผลหลัก") : undefined} title={tr("Replace the main result with yours (admin)", "เอาผลของคุณไปทับผลหลัก (admin)")}>
          {compact ? <><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9L12 3Z" /></svg><span className="sr-only">{tr("Set mine as main", "ใช้ผลของฉันเป็นผลหลัก")}</span></> : <>★ {tr("Set mine as main", "ใช้ผลของฉันเป็นผลหลัก")}</>}
        </button>
      )}

      <dialog
        ref={dialogRef}
        onClick={(e) => e.target === dialogRef.current && !busy && dialogRef.current?.close()}
        style={{ width: "min(420px, calc(100vw - 32px))", padding: 0, border: 0, borderRadius: 26, background: "#fff", color: "#171717", boxShadow: "0 12px 45px #1112" }}
      >
        <div style={{ display: "grid", gap: 12, padding: "24px 24px 20px" }}>
          <h2 style={{ margin: 0, fontSize: 21 }}>
            {mode === "reset" ? tr("Use the main result", "กลับไปใช้ผลหลัก") : tr("Set my result as main (admin)", "ใช้ผลของฉันเป็นผลหลัก (admin)")}
          </h2>
          <small style={{ opacity: 0.7 }}>
            {mode === "reset"
              ? tr("Your own edits for the chosen items will be deleted.", "ส่วนที่คุณแก้เองของหัวข้อที่เลือกจะถูกลบ")
              : tr("Everyone who has not edited this clip will see your result.", "ทุกคนที่ไม่ได้แก้คลิปนี้เองจะเห็นผลของคุณ")}
          </small>

          {KINDS.filter((k) => mode === "reset" || k.id === "highlights").map((k) => {
            const enabled = hasMine(k.id);
            return (
              <label key={k.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "6px 4px", fontSize: 16, opacity: enabled ? 1 : 0.45, cursor: enabled ? "pointer" : "not-allowed" }}>
                <input
                  type="checkbox"
                  disabled={!enabled}
                  checked={picked.includes(k.id)}
                  onChange={(e) => setPicked((old) => (e.target.checked ? [...old, k.id] : old.filter((x) => x !== k.id)))}
                />
                <span>
                  {th ? k.th : k.en}
                  {!enabled && <small style={{ display: "block" }}>{tr("You have not edited this", "คุณยังไม่ได้แก้หัวข้อนี้")}</small>}
                </span>
              </label>
            );
          })}

          {message && <p role="status" style={{ margin: 0, color: message.ok ? "#2f7d32" : "#c00" }}>{message.text}</p>}

          <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", alignItems: "center" }}>
            <button type="button" disabled={busy} onClick={() => dialogRef.current?.close()}>{tr("Close", "ปิด")}</button>
            <button type="button" className="settings-login" disabled={busy} onClick={confirm} style={{ width: "auto", minHeight: 44, marginTop: 0, padding: "0 22px" }}>
              {busy ? tr("Saving…", "กำลังบันทึก…") : mode === "reset" ? tr("Reset", "รีเซ็ต") : tr("Save as main", "บันทึกเป็นผลหลัก")}
            </button>
          </div>
        </div>
      </dialog>
    </>
  );
}
