// lib/use-account.ts — รู้ว่าตอนนี้ล็อกอินอยู่ไหม + ปุ่มออกจากระบบ + อัปเดตโปรไฟล์ในหน้า
// requireLogin: true → ถ้า session ใช้ไม่ได้ (หมดอายุ/คุกกี้เก่าค้าง) จะพาไปหน้า /login
import { useEffect, useState } from "react";

export interface Account {
  id: number;
  username: string;
  displayName?: string | null;
  avatar?: string | null;
  isAdmin?: boolean;
}

// Login keeps the user's place: the app marks that it sent the user to /login, and a successful login
// goes Back to that screen (its history entry restores the view) instead of opening Home.
const LOGIN_RETURN_KEY = "muverse:login-return";
const AUTH_CHANGED_KEY = "muverse:auth-changed";

export function goToLogin() {
  try { window.sessionStorage.setItem(LOGIN_RETURN_KEY, "1"); } catch { /* storage unavailable */ }
  window.location.href = "/login";
}

/** Called by /login on load: forget a stale return mark when /login was not opened from the app. */
export function checkLoginReturn() {
  try {
    const fromApp = document.referrer && new URL(document.referrer).origin === window.location.origin;
    if (!fromApp) window.sessionStorage.removeItem(LOGIN_RETURN_KEY);
  } catch { /* storage unavailable */ }
}

/** Called by /login after a successful login or registration. */
export function finishLogin() {
  let returnToApp = false;
  try {
    returnToApp = window.sessionStorage.getItem(LOGIN_RETURN_KEY) === "1" && window.history.length > 1;
    window.sessionStorage.removeItem(LOGIN_RETURN_KEY);
    window.sessionStorage.setItem(AUTH_CHANGED_KEY, "1");
  } catch { /* storage unavailable */ }
  if (returnToApp) window.history.back();
  else window.location.href = "/";
}

/**
 * The app page calls this on load. A page restored from the browser's back/forward cache still shows
 * the previous account, so it reloads; the history entry keeps the screen to restore.
 */
export function watchAuthChange() {
  try { window.sessionStorage.removeItem(AUTH_CHANGED_KEY); } catch { /* storage unavailable */ }
  const onPageShow = (event: PageTransitionEvent) => {
    try {
      if (!event.persisted || window.sessionStorage.getItem(AUTH_CHANGED_KEY) !== "1") return;
      window.sessionStorage.removeItem(AUTH_CHANGED_KEY);
    } catch { return; }
    window.location.reload();
  };
  window.addEventListener("pageshow", onPageShow);
  return () => window.removeEventListener("pageshow", onPageShow);
}

export function useAccount(options: { requireLogin?: boolean } = {}) {
  const { requireLogin = false } = options;
  const [user, setUser] = useState<Account | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    fetch("/api/auth/me")
      .then((r) => r.json())
      .then((d) => {
        const u: Account | null = d.user ?? null;
        setUser(u);
        if (!u && requireLogin) goToLogin();
      })
      .catch(() => setUser(null)) // เซิร์ฟเวอร์ล่ม = ไม่รีไดเรกต์ กันวนลูป
      .finally(() => setLoaded(true));
  }, [requireLogin]);

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    try {
      window.localStorage.removeItem("muverse:analysis-user"); // ให้ผลวิเคราะห์ในเบราว์เซอร์ไม่ติดไปบัญชีถัดไป
      window.sessionStorage.setItem(AUTH_CHANGED_KEY, "1");
    } catch { /* ignore */ }
    goToLogin();
  }

  // อัปเดตชื่อ/รูปในหน้าทันทีหลังบันทึกสำเร็จ (ไม่ต้องรีเฟรช)
  function updateProfile(p: { displayName: string | null; avatar: string | null }) {
    setUser((u) => (u ? { ...u, ...p } : u));
  }

  return { user, loaded, logout, updateProfile };
}
