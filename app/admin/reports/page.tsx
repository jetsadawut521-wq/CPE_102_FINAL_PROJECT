"use client";
// app/admin/reports/page.tsx — หน้า admin สำหรับเปิดจากลิงก์ตรง (ในแอปหลักเปิดจากเมนูโปรไฟล์ได้โดยไม่โหลดหน้าใหม่)
// เนื้อหาอยู่ที่ components/admin-panel.tsx; หน้านี้ใส่แค่ภาษา ธีม และปุ่มกลับให้ตรงกับหน้าหลัก
import Link from "next/link";
import { useEffect, useState } from "react";
import AdminPanel from "@/components/admin-panel";
import { useAccount } from "@/lib/use-account";

export default function AdminReportsPage() {
  const account = useAccount({ requireLogin: true });
  const [th, setTh] = useState(false);

  useEffect(() => {
    try {
      setTh(window.localStorage.getItem("muverse:language") === "ไทย");
      // ใช้ธีมเดียวกับหน้าหลัก (หน้าหลักเป็นคนบันทึกค่านี้)
      document.documentElement.dataset.theme = window.localStorage.getItem("muverse:theme") === "dark" ? "dark" : "light";
    } catch { /* storage unavailable */ }
  }, []);

  if (!account.loaded) return null;
  const tr = (en: string, thai: string) => th ? thai : en;

  return (
    <main className="muverse-app admin-page" lang={th ? "th" : "en"}>
      <p className="admin-page__back">
        <Link href="/">{tr("← Back to MUVERSE", "← กลับ MUVERSE")}</Link>
      </p>
      <AdminPanel th={th} />
    </main>
  );
}
