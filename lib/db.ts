// lib/db.ts — เปิดฐานข้อมูล SQLite (ไฟล์ data/muverse.db) ใช้ได้เฉพาะฝั่งเซิร์ฟเวอร์ (Node runtime)
import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { migrate, SCHEMA } from "./schema";

const g = globalThis as unknown as { muverseDb?: Database.Database };
let initialized: Database.Database | undefined;

function open(): Database.Database {
  const dir = path.join(process.cwd(), "data");
  fs.mkdirSync(dir, { recursive: true });
  // หลาย API route ถูก Next.js โหลดพร้อมกันระหว่าง build/dev; ให้ SQLite รอ lock สั้น ๆ แทนการล้มทันที
  const conn = new Database(path.join(dir, "muverse.db"), { timeout: 30_000 });
  conn.pragma("busy_timeout = 30000");
  conn.pragma("journal_mode = WAL");
  conn.pragma("foreign_keys = ON");
  return conn;
}

function connection(): Database.Database {
  // สร้างฐานข้อมูลเมื่อมีคำขอจริงเท่านั้น ป้องกัน Next.js build เปิดหลาย connection พร้อมกันตอน import route
  const conn = (g.muverseDb ??= open());
  // Next dev may reuse an open connection after the schema module reloads.
  if (initialized !== conn) {
    conn.exec(SCHEMA);
    migrate(conn);
    initialized = conn;
  }
  return conn;
}

// เปิดฐานข้อมูลแบบ lazy และเก็บไว้ที่ globalThis กัน next dev เปิดซ้ำทุกครั้งที่ hot reload
export const db = new Proxy({} as Database.Database, {
  get(_target, property) {
    const conn = connection();
    const value = Reflect.get(conn, property, conn) as unknown;
    return typeof value === "function" ? value.bind(conn) : value;
  },
});
