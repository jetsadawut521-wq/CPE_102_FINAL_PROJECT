// lib/schema.ts — โครงสร้างตารางทั้งหมด (SQLite)
export const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT    NOT NULL,
  created_at    INTEGER NOT NULL
);

-- เก็บ "แฮชของ token" ไม่ใช่ token จริง ต่อให้ไฟล์ DB หลุดก็เอาไปสวมรอยไม่ได้
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT    PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

-- ข้อมูลของผู้ใช้แต่ละคน แยกตาม key: "playlists", "history" (เก็บเป็น JSON ตรงกับที่ frontend ใช้อยู่)
CREATE TABLE IF NOT EXISTS user_data (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key        TEXT    NOT NULL,
  value      TEXT    NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, key)
);

-- โปรไฟล์ของผู้ใช้: ชื่อที่แสดง + รูป (เก็บเป็น data URL ขนาดเล็ก ย่อเหลือ 256x256 ที่ฝั่งเบราว์เซอร์ก่อนส่ง)
CREATE TABLE IF NOT EXISTS profiles (
  user_id      INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  display_name TEXT,
  avatar       TEXT,
  updated_at   INTEGER NOT NULL
);

-- ผู้ใช้ที่มีสิทธิ์พิเศษ (ตอนนี้มีแค่ admin) ตั้งได้เฉพาะผ่าน terminal: node scripts/set-admin.mjs <username>
CREATE TABLE IF NOT EXISTS user_roles (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       TEXT    NOT NULL CHECK (role IN ('admin')),
  granted_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, role)
);

-- ผลดิบจาก worker วิเคราะห์เสียง (ท่อนฮุค + BPM) เก็บไว้ให้คนต่อไปไม่ต้องรอ worker
-- engine = เวอร์ชันตัววิเคราะห์ ถ้าไม่ตรงกับที่ worker ใช้อยู่ จะวิเคราะห์ใหม่
CREATE TABLE IF NOT EXISTS worker_cache (
  video_id   TEXT    NOT NULL,
  kind       TEXT    NOT NULL CHECK (kind IN ('audio')),
  engine     TEXT    NOT NULL,
  result     TEXT    NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (video_id, kind)
);

CREATE TABLE IF NOT EXISTS shared_metronome (
  video_id TEXT PRIMARY KEY,
  bpm INTEGER NOT NULL,
  first_beat_sec REAL NOT NULL
);

-- ผลหลักของแต่ละคลิปที่ทุกคนใช้ร่วมกัน
--   highlights : ผลวิเคราะห์อัตโนมัติ อัปเดตได้จนกว่า final = 1 (วิเคราะห์ครบ)
--   formations : บันทึกแรกของคลิป final = 1 ตั้งแต่บันทึก
-- หลัง final แก้ได้เฉพาะ admin
CREATE TABLE IF NOT EXISTS shared_analysis (
  video_id   TEXT    NOT NULL,
  kind       TEXT    NOT NULL CHECK (kind IN ('highlights', 'formations')),
  data       TEXT    NOT NULL,
  final      INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (video_id, kind)
);

-- ส่วนที่ผู้ใช้แต่ละคนแก้เอง (ทับผลหลักเฉพาะของคนนั้น) ลบแถว = รีเซ็ตกลับไปใช้ผลหลัก
CREATE TABLE IF NOT EXISTS user_analysis (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  video_id   TEXT    NOT NULL,
  kind       TEXT    NOT NULL CHECK (kind IN ('highlights', 'formations')),
  data       TEXT    NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, video_id, kind)
);

-- เมโทรนอมส่วนตัวต่อคลิป: bpm = NULL ใช้ BPM กลาง (shared_metronome) ส่วนตำแหน่งจังหวะ (offset_sec) เป็นของคนนั้นเท่านั้น
CREATE TABLE IF NOT EXISTS user_metronome (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  video_id   TEXT    NOT NULL,
  bpm        REAL,
  offset_sec REAL    NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, video_id)
);

-- ข้อเสนอให้ใช้โปรเจกต์ของผู้ใช้เป็น Original (admin อนุมัติ/ปฏิเสธ) เก็บสำเนา ณ ตอนที่เสนอ
CREATE TABLE IF NOT EXISTS original_proposals (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  video_id     TEXT    NOT NULL,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_name TEXT    NOT NULL,
  video_title  TEXT,
  formations   TEXT,
  highlights   TEXT,
  note         TEXT,
  admin_note   TEXT,
  status       TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'withdrawn')),
  created_at   INTEGER NOT NULL,
  resolved_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  resolved_at  INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_proposals_pending_once ON original_proposals(user_id, video_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_proposals_status ON original_proposals(status, created_at);

-- Original ฉบับก่อนหน้า (ทุกครั้งที่ถูกแทนที่) ให้ admin ย้อนกลับได้
CREATE TABLE IF NOT EXISTS original_history (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  video_id    TEXT    NOT NULL,
  kind        TEXT    NOT NULL CHECK (kind IN ('highlights', 'formations')),
  data        TEXT    NOT NULL,
  replaced_at INTEGER NOT NULL,
  replaced_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  proposal_id INTEGER
);
CREATE INDEX IF NOT EXISTS idx_original_history_video ON original_history(video_id, replaced_at);

-- BPM กลางฉบับก่อนหน้า (ทุกครั้งที่ admin แก้) ให้ย้อนกลับได้ first_beat_sec = จังหวะแรกของ BPM กลาง
CREATE TABLE IF NOT EXISTS metronome_history (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  video_id       TEXT    NOT NULL,
  bpm            REAL    NOT NULL,
  first_beat_sec REAL    NOT NULL,
  video_title    TEXT,
  replaced_at    INTEGER NOT NULL,
  replaced_by    INTEGER REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_metronome_history_video ON metronome_history(video_id, replaced_at);

-- รายงานปัญหาผลหลักจากผู้ใช้ เป็นแค่การแจ้ง admin (ดูที่ /admin/reports) ระบบไม่เปลี่ยนผลหลักเอง
-- status: open = รอดู, dismissed = ผลถูกแล้ว, reset = ลบผลวิเคราะห์เสียงให้วิเคราะห์ใหม่, fixed = admin ใช้ผลของตัวเองทับผลหลักแล้ว
CREATE TABLE IF NOT EXISTS analysis_reports (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  video_id    TEXT    NOT NULL,
  reason      TEXT    NOT NULL CHECK (reason IN ('highlights-wrong', 'highlights-missing', 'tempo-wrong', 'formation-wrong', 'other')),
  note        TEXT,
  video_title TEXT,
  admin_note  TEXT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status      TEXT    NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'dismissed', 'reset', 'fixed')),
  created_at  INTEGER NOT NULL,
  resolved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  resolved_at INTEGER
);
-- คนเดียวรายงานคลิปเดียวกันเรื่องเดียวกันได้ครั้งเดียว จนกว่า admin จะจัดการ
CREATE UNIQUE INDEX IF NOT EXISTS idx_reports_open_once ON analysis_reports(user_id, video_id, reason) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS idx_reports_status ON analysis_reports(status, video_id);
`;

// ---------- ปรับตารางที่สร้างไปแล้วในเครื่องเดิม (CREATE TABLE IF NOT EXISTS ไม่แก้ตารางเก่าให้) ----------
type Conn = Pick<import("better-sqlite3").Database, "prepare" | "exec">;

export function migrate(conn: Conn) {
  // analysis_reports รุ่นแรกยังไม่มีสถานะ 'fixed' → สร้างตารางใหม่แล้วย้ายข้อมูล (SQLite แก้ CHECK ตรง ๆ ไม่ได้)
  const reports = conn.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'analysis_reports'").get() as
    | { sql: string }
    | undefined;
  if (reports && !reports.sql.includes("'fixed'")) {
    conn.exec(`
      BEGIN;
      ALTER TABLE analysis_reports RENAME TO analysis_reports_old;
      DROP INDEX IF EXISTS idx_reports_open_once;
      DROP INDEX IF EXISTS idx_reports_status;
      ${SCHEMA.slice(SCHEMA.indexOf("CREATE TABLE IF NOT EXISTS analysis_reports"))}
      INSERT INTO analysis_reports (id, video_id, reason, note, user_id, status, created_at, resolved_by, resolved_at)
        SELECT id, video_id, reason, note, user_id, status, created_at, resolved_by, resolved_at FROM analysis_reports_old;
      DROP TABLE analysis_reports_old;
      COMMIT;
    `);
  }

  // คอลัมน์ที่เพิ่มทีหลัง: เพิ่มอย่างเดียว ไม่แตะข้อมูลเดิม (ค่าในแถวเก่าเป็น NULL)
  const addColumn = (table: string, column: string, type: string) => {
    const columns = conn.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (columns.length && !columns.some(({ name }) => name === column)) conn.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  };
  addColumn("original_proposals", "admin_note", "TEXT");
  addColumn("analysis_reports", "video_title", "TEXT");
  addColumn("analysis_reports", "admin_note", "TEXT");
  addColumn("metronome_history", "video_title", "TEXT");
}
