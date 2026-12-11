"use client";
// app/login/page.tsx — หน้าเข้าสู่ระบบ / สมัครสมาชิก ใช้ดีไซน์ (class) เดียวกับหน้า account ของ app/page.tsx
// ต่อกับ API ของเรา: POST /api/auth/login และ /api/auth/register
import Link from "next/link";
import { useEffect, useState } from "react";
import { checkLoginReturn, finishLogin } from "@/lib/use-account";

type Mode = "login" | "register";

export default function LoginPage() {
  const [mode, setMode] = useState<Mode>("login");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const isRegister = mode === "register";
  const [language, setLanguage] = useState<"en" | "th">("en");
  const tr = (english: string, thai: string) => language === "th" ? thai : english;
  const retryMessage = tr("Something went wrong. Please try again.", "ไม่สำเร็จ กรุณาลองอีกครั้ง");

  useEffect(() => {
    checkLoginReturn();
  }, []);

  useEffect(() => {
    setLanguage(window.localStorage.getItem("muverse:language") === "ไทย" ? "th" : "en");
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!username.trim() || !password) {
      setError(tr("Enter your username and password.", "กรุณากรอกชื่อผู้ใช้และรหัสผ่าน"));
      return;
    }
    if (isRegister && password !== confirm) {
      setError(tr("Passwords do not match.", "รหัสผ่านสองช่องไม่ตรงกัน"));
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`/api/auth/${mode}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept-Language": language },
        body: JSON.stringify({ username, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(typeof data?.error === "string" ? data.error : retryMessage);
        setBusy(false);
        return;
      }
      // กลับไปหน้าที่มาจาก (หรือหน้าแรกถ้าไม่ได้มาจากในเว็บ) แล้วโหลดใหม่ทั้งหน้า ให้ข้อมูลมาจากบัญชีที่เพิ่งเข้าสู่ระบบ
      finishLogin();
    } catch {
      setError(retryMessage);
      setBusy(false);
    }
  }

  return (
    <main className="muverse-app" lang={language}>
      <section className="account-page" aria-labelledby="account-title">
        <div className="account-art" aria-hidden="true">
          <img src="/account-art.png" alt="" />
        </div>
        <div className="account-panel">
          <span className="eyebrow">{tr("MUVERSE ACCOUNT", "บัญชี MUVERSE")}</span>
          <h1 id="account-title">{isRegister ? tr("Come dance with us", "มาร่วมเต้นกัน") : tr("Welcome back", "ยินดีต้อนรับกลับ")}</h1>
          <p>
            {isRegister
              ? tr("Create an account to keep your favorite clips and playlists in one place.", "สร้างบัญชีเพื่อเก็บคลิปโปรดและเพลย์ลิสต์ไว้ในที่เดียว")
              : tr("Keep your favorite clips and playlists in one place.", "เก็บคลิปโปรดและเพลย์ลิสต์ไว้ในที่เดียว")}
          </p>

          <form className="account-form" onSubmit={submit} noValidate>
            <label className="sr-only" htmlFor="account-username">{tr("Username", "ชื่อผู้ใช้")}</label>
            <input
              id="account-username"
              type="text"
              autoComplete="username"
              placeholder={isRegister ? tr("Username (3–30 characters: A–Z, 0–9, _ or .)", "ชื่อผู้ใช้ (3–30 ตัว: A–Z, 0–9, _ หรือ .)") : tr("Username", "ชื่อผู้ใช้")}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              required
            />

            <label className="sr-only" htmlFor="account-password">{tr("Password", "รหัสผ่าน")}</label>
            <input
              id="account-password"
              type="password"
              autoComplete={isRegister ? "new-password" : "current-password"}
              placeholder={isRegister ? tr("Password (at least 8 characters)", "รหัสผ่าน (อย่างน้อย 8 ตัวอักษร)") : tr("Password", "รหัสผ่าน")}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />

            {isRegister && (
              <>
                <label className="sr-only" htmlFor="account-confirm">{tr("Confirm password", "ยืนยันรหัสผ่าน")}</label>
                <input
                  id="account-confirm"
                  type="password"
                  autoComplete="new-password"
                  placeholder={tr("Confirm password", "ยืนยันรหัสผ่าน")}
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  required
                />
              </>
            )}

            <button className="account-submit" type="submit" disabled={busy}>
              {busy ? tr("Please wait…", "กำลังดำเนินการ…") : isRegister ? tr("Create account", "สร้างบัญชี") : tr("Log in", "เข้าสู่ระบบ")}
            </button>
          </form>

          <button
            className="account-create"
            type="button"
            onClick={() => {
              setMode(isRegister ? "login" : "register");
              setError(null);
            }}
          >
            {isRegister ? tr("Back to log in", "กลับไปเข้าสู่ระบบ") : tr("Create account", "สร้างบัญชี")}
          </button>

          <Link className="account-guest" href="/">
            {tr("Continue as a guest", "ไปหน้าแรกในโหมดผู้เยี่ยมชม")}
          </Link>

          {error && <p className="account-notice" role="alert">{error}</p>}
        </div>
      </section>
    </main>
  );
}
