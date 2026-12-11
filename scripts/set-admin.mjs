// scripts/set-admin.mjs — ตั้ง/ถอด admin (รันจากรากโปรเจกต์ ตอนไหนก็ได้ แม้ npm run dev เปิดอยู่)
//   node scripts/set-admin.mjs <username>          ตั้งเป็น admin
//   node scripts/set-admin.mjs <username> --remove ถอด admin
//   node scripts/set-admin.mjs --list              ดูรายชื่อ admin
// ตั้งใจให้ทำผ่าน terminal ของเครื่องเซิร์ฟเวอร์เท่านั้น ไม่มีปุ่มบนเว็บ กันคนตั้งตัวเองเป็น admin
import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";

const file = path.join(process.cwd(), "data", "muverse.db");
if (!fs.existsSync(file)) {
  console.error(`ไม่พบฐานข้อมูลที่ ${file}\nรันคำสั่งนี้จากรากโปรเจกต์ และเปิด npm run dev อย่างน้อยหนึ่งครั้งก่อน`);
  process.exit(1);
}
const db = new Database(file);
db.pragma("foreign_keys = ON");
const hasRoles = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'user_roles'").get();
if (!hasRoles) {
  console.error("ยังไม่มีตาราง user_roles — รีสตาร์ต npm run dev แล้วเปิดเว็บหนึ่งครั้งก่อน");
  process.exit(1);
}

const [arg, flag] = process.argv.slice(2);
if (!arg || arg === "--help") {
  console.log("ใช้: node scripts/set-admin.mjs <username> [--remove]  |  node scripts/set-admin.mjs --list");
  process.exit(arg ? 0 : 1);
}

if (arg === "--list") {
  const rows = db.prepare("SELECT u.username FROM user_roles r JOIN users u ON u.id = r.user_id WHERE r.role = 'admin' ORDER BY u.username").all();
  console.log(rows.length ? rows.map((r) => `- ${r.username}`).join("\n") : "(ยังไม่มี admin)");
  process.exit(0);
}

const user = db.prepare("SELECT id, username FROM users WHERE username = ?").get(arg);
if (!user) {
  console.error(`ไม่พบผู้ใช้ชื่อ "${arg}"`);
  process.exit(1);
}

if (flag === "--remove") {
  const r = db.prepare("DELETE FROM user_roles WHERE user_id = ? AND role = 'admin'").run(user.id);
  console.log(r.changes ? `ถอด admin ของ ${user.username} แล้ว` : `${user.username} ไม่ได้เป็น admin อยู่แล้ว`);
} else {
  const r = db
    .prepare("INSERT INTO user_roles (user_id, role, granted_at) VALUES (?, 'admin', ?) ON CONFLICT DO NOTHING")
    .run(user.id, Math.floor(Date.now() / 1000));
  console.log(r.changes ? `ตั้ง ${user.username} เป็น admin แล้ว` : `${user.username} เป็น admin อยู่แล้ว`);
}
db.close();
