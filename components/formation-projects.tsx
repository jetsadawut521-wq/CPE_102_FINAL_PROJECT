"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { FORMATION_COLORS, type FormationSection } from "@/lib/formation-plan";
import type { AutoSegment } from "@/lib/highlight-analysis";
import ProposeOriginalDialog from "@/components/propose-original";
import type { VideoItem } from "@/lib/youtube";

export interface FormationProject {
  video: VideoItem;
  owner: number | null;
  time: number;
  volume: number;
  updated: number;
}

export interface ConfirmedFormationProject extends FormationProject {
  id: string;
  name: string;
  plan: FormationSection[];
  /** ไฮไลต์ของโปรเจกต์ (ไม่มี = ใช้ไฮไลต์ Original ของคลิป) */
  highlights?: AutoSegment[];
  /** มุมพื้นเวที 4 จุดที่ใช้วิเคราะห์ฟอร์เมชันลงโปรเจกต์นี้ (ใช้ตั้งต้นเมื่อวิเคราะห์ซ้ำ) */
  stageCorners?: { x: number; y: number }[];
  /** โปรเจกต์ที่ผู้ใช้เลือกให้ Random Dance ใช้กับคลิปนี้ (มีได้หนึ่งโปรเจกต์ต่อคลิป) */
  randomDance?: boolean;
}

// เก็บในเบราว์เซอร์เสมอ (อ่านได้ทันทีตอน render) ผู้เยี่ยมชมใช้แค่ส่วนนี้
// ถ้าล็อกอิน จะซิงก์กับบัญชีที่ /api/me/data/projects (SQLite) ด้วย syncProjects()
// ข้อมูลในเบราว์เซอร์ไม่ถูกลบ ใช้เป็นสำเนาและเป็นแหล่งย้ายข้อมูลเก่าขึ้นบัญชีครั้งแรก
const projectKey = (owner: number | null) => `muverse:formation-projects:v2:${owner ?? "guest"}`;
const deletedKey = (owner: number) => `muverse:formation-projects-deleted:v1:${owner}`;
const PROJECTS_API = "/api/me/data/projects";
export const PROJECTS_UPDATED_EVENT = "muverse:projects-updated";
const PROJECTS_PER_PREVIEW = 6;
const SYNC_DELAY_MS = 600;
const DELETED_TTL_MS = 180 * 24 * 60 * 60 * 1000;

export function readProjects(owner: number | null): ConfirmedFormationProject[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(projectKey(owner)) ?? "[]");
    if (!Array.isArray(value)) return [];
    return value.filter((item) => item?.owner === owner && item?.video?.id && Array.isArray(item.plan))
      .map((item) => ({ ...item, id: item.id ?? item.video.id, name: item.name ?? item.video.title }));
  } catch {
    return [];
  }
}

export function storeProject(project: ConfirmedFormationProject) {
  const projects = readProjects(project.owner).filter((item) => item.id !== project.id);
  localStorage.setItem(projectKey(project.owner), JSON.stringify([project, ...projects]));
  scheduleProjectSync(project.owner);
}

/** เลือกโปรเจกต์ที่ Random Dance ใช้กับคลิปนี้ (null = ไม่เลือก ใช้ Original) */
export function setRandomDanceProject(owner: number | null, videoId: string, projectId: string | null) {
  const now = Date.now();
  const projects = readProjects(owner);
  const next = projects.map((project) => {
    if (project.video.id !== videoId) return project;
    const chosen = project.id === projectId;
    return Boolean(project.randomDance) === chosen ? project : { ...project, randomDance: chosen, updated: now };
  });
  localStorage.setItem(projectKey(owner), JSON.stringify(next));
  scheduleProjectSync(owner);
  if (typeof window !== "undefined") window.dispatchEvent(new Event(PROJECTS_UPDATED_EVENT));
}

/** โปรเจกต์ที่เลือกให้ Random Dance ใช้กับคลิปนี้ (ถ้ามีหลายอันจากการซิงก์ ใช้อันที่แก้ล่าสุด) */
export function randomDanceProject(owner: number | null, videoId: string) {
  return readProjects(owner).filter((project) => project.video.id === videoId && project.randomDance)
    .sort((a, b) => b.updated - a.updated)[0];
}

export function deleteProject(owner: number | null, id: string) {
  const remaining = readProjects(owner).filter((project) => project.id !== id);
  localStorage.setItem(projectKey(owner), JSON.stringify(remaining));
  if (owner !== null) {
    writeDeleted(owner, { ...readDeleted(owner), [id]: Date.now() });
    scheduleProjectSync(owner);
  }
}

// ---------- ซิงก์กับบัญชี ----------

type DeletedProject = { id: string; deleted: true; updated: number };
type ProjectEntry = ConfirmedFormationProject | DeletedProject;

function readDeleted(owner: number): Record<string, number> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(deletedKey(owner)) ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, number> : {};
  } catch {
    return {};
  }
}

function writeDeleted(owner: number, deleted: Record<string, number>) {
  try { localStorage.setItem(deletedKey(owner), JSON.stringify(deleted)); } catch { /* storage unavailable */ }
}

const syncTimers = new Map<number, number>();
let syncChain: Promise<boolean> = Promise.resolve(true);

function scheduleProjectSync(owner: number | null) {
  if (owner === null || typeof window === "undefined") return;
  window.clearTimeout(syncTimers.get(owner));
  syncTimers.set(owner, window.setTimeout(() => {
    syncTimers.delete(owner);
    void syncProjects(owner);
  }, SYNC_DELAY_MS));
}

const byId = (a: { id: string }, b: { id: string }) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/**
 * รวมโปรเจกต์ในเบราว์เซอร์กับของบัญชี: แต่ละ id ใช้ฉบับที่ updated ใหม่กว่า (เท่ากันใช้ฉบับเซิร์ฟเวอร์ ป้ายลบชนะ)
 * แล้วเขียนผลกลับทั้งสองฝั่ง ไม่เขียนทับของบัญชีโดยไม่อ่านก่อน จึงไม่ทำโปรเจกต์ที่สร้างจากเครื่องอื่นหาย
 */
/** คืน true เมื่อข้อมูลในเบราว์เซอร์ตรงกับบัญชีแล้ว (false = ออฟไลน์หรือบันทึกไม่สำเร็จ ใช้ข้อมูลในเบราว์เซอร์ต่อไป) */
export function syncProjects(owner: number | null): Promise<boolean> {
  if (owner === null) return Promise.resolve(true);
  syncChain = syncChain.then(() => runProjectSync(owner)).catch(() => false);
  return syncChain;
}

async function runProjectSync(owner: number): Promise<boolean> {
  const response = await fetch(PROJECTS_API, { cache: "no-store" });
  if (!response.ok) return false;
  const { value } = await response.json() as { value: unknown };
  const remote = (Array.isArray(value) ? value : []).filter((entry): entry is ProjectEntry =>
    typeof entry?.id === "string" && typeof entry?.updated === "number");
  const merged = new Map<string, ProjectEntry>();
  const consider = (entry: ProjectEntry, preferOnTie: boolean) => {
    const previous = merged.get(entry.id);
    if (!previous || entry.updated > previous.updated || (entry.updated === previous.updated && preferOnTie)) merged.set(entry.id, entry);
  };
  for (const entry of remote) consider(entry, false);
  for (const project of readProjects(owner)) consider(project, false);
  const cutoff = Date.now() - DELETED_TTL_MS;
  for (const [id, updated] of Object.entries(readDeleted(owner))) {
    if (typeof updated === "number") consider({ id, deleted: true, updated }, true);
  }
  for (const entry of remote) if ("deleted" in entry) consider(entry, true);

  const entries = [...merged.values()].filter((entry) => !("deleted" in entry) || entry.updated >= cutoff);
  const projects = entries.filter((entry): entry is ConfirmedFormationProject => !("deleted" in entry))
    .map((project) => ({ ...project, owner }))
    .sort((a, b) => b.updated - a.updated);
  const deleted = Object.fromEntries(entries.filter((entry) => "deleted" in entry).map((entry) => [entry.id, entry.updated]));

  const localBefore = localStorage.getItem(projectKey(owner));
  const localAfter = JSON.stringify(projects);
  if (localBefore !== localAfter) {
    localStorage.setItem(projectKey(owner), localAfter);
    window.dispatchEvent(new Event(PROJECTS_UPDATED_EVENT));
  }
  writeDeleted(owner, deleted);

  const payload = [...entries].sort(byId);
  if (JSON.stringify([...remote].sort(byId)) === JSON.stringify(payload)) return true;
  const saved = await fetch(PROJECTS_API, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ value: payload }),
  });
  if (!saved.ok) throw new Error("Could not save projects to the account");
  return true;
}

/** อ่านโปรเจกต์ใหม่เมื่อซิงก์แล้วมีการเปลี่ยนแปลง */
export function useProjectsRevision() {
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const refresh = () => setRevision((value) => value + 1);
    window.addEventListener(PROJECTS_UPDATED_EVENT, refresh);
    return () => window.removeEventListener(PROJECTS_UPDATED_EVENT, refresh);
  }, []);
  return revision;
}

export default function FormationProjects({ language, owner, onNewProject, onOpen, accountMenu, onLogin, isAdmin = false }: {
  language: string;
  owner: number | null;
  onNewProject: () => void;
  /** Guests: projects need an account. */
  onLogin?: () => void;
  isAdmin?: boolean;
  accountMenu: ReactNode;
  onOpen: (video: VideoItem, time?: number, volume?: number, projectId?: string) => void;
}) {
  const tr = (en: string, th: string) => language === "ไทย" ? th : en;
  const [query, setQuery] = useState("");
  const [order, setOrder] = useState<"recent" | "title">("recent");
  const [showAll, setShowAll] = useState(false);
  const [actionId, setActionId] = useState<string | null>(null);
  const [mode, setMode] = useState<"menu" | "rename" | "delete">("menu");
  const [name, setName] = useState("");
  const [storageError, setStorageError] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [proposing, setProposing] = useState<ConfirmedFormationProject | null>(null);
  useProjectsRevision();
  const listed = readProjects(owner).sort((a, b) => b.updated - a.updated);
  const selected = listed.find((project) => project.id === actionId);
  const results = listed.filter(({ video, name }) =>
    `${name} ${video.title} ${video.channel}`.toLowerCase().includes(query.trim().toLowerCase())
  );
  if (order === "title") results.sort((a, b) => a.name.localeCompare(b.name));
  const displayed = showAll ? results : results.slice(0, PROJECTS_PER_PREVIEW);

  // Depend on the id: `selected` is a fresh object every render, and re-running
  // this right after close() reopened an empty dialog over the next one.
  const selectedId = selected?.id;
  useEffect(() => {
    const dialog = dialogRef.current;
    if (selectedId && dialog && !dialog.open) dialog.showModal();
  }, [selectedId]);

  function showActions(project: ConfirmedFormationProject) {
    setName(project.name);
    setMode("menu");
    setStorageError(false);
    setActionId(project.id);
  }

  function applyAction(action: () => void) {
    try {
      action();
      dialogRef.current?.close();
      setActionId(null);
    } catch {
      setStorageError(true);
    }
  }

  return <section className="formation-projects" aria-labelledby="formation-projects-title">
    <div className="formation-projects__heading">
      <h1 id="formation-projects-title">{tr("My Projects", "โปรเจกต์ของฉัน")}</h1>
      {accountMenu}
    </div>
    {owner === null && onLogin ? <>
      <p className="formation-projects__guest">{tr("Log in to create, edit and save projects. You can still watch and practice without an account.",
        "เข้าสู่ระบบเพื่อสร้าง แก้ไข และบันทึกโปรเจกต์ ยังดูและฝึกเต้นได้โดยไม่ต้องมีบัญชี")}</p>
      <button className="formation-projects__new" type="button" onClick={onLogin}>{tr("Log in", "เข้าสู่ระบบ")}</button>
    </> : <>
    <button className="formation-projects__new" type="button" onClick={onNewProject}>
      {tr("+ New Project", "+ โปรเจกต์ใหม่")}
    </button>
    <div className="formation-projects__filters">
      <input type="search" value={query} onChange={(event) => {
        setQuery(event.target.value);
        setShowAll(false);
      }}
        placeholder={tr("Search projects", "ค้นหาโปรเจกต์")} aria-label={tr("Search projects", "ค้นหาโปรเจกต์")} />
      <details className="formation-projects__menu">
        <summary>{tr("Sort", "เรียงลำดับ")}</summary>
        <div className="formation-projects__popover">
          <label>{tr("Sort by", "เรียงตาม")}
            <select value={order} onChange={(event) => {
              setOrder(event.target.value === "title" ? "title" : "recent");
              setShowAll(false);
            }}>
              <option value="recent">{tr("Recently updated", "อัปเดตล่าสุด")}</option>
              <option value="title">{tr("Project name", "ชื่อโปรเจกต์")}</option>
            </select>
          </label>
        </div>
      </details>
    </div>
    <div className="formation-projects__grid" id="formation-projects-grid">
      {displayed.map((project) => {
        const { video, time, volume, plan, name, id } = project;
        const points = plan.find((section) => section.points.length)?.points ?? [];
        return <article className="formation-projects__item" key={id}>
          <button className="formation-projects__card" type="button" onClick={() => onOpen(video, time, volume, id)}>
          <span className="formation-projects__stage" aria-hidden="true">
            {points.map((point, index) => <i key={index} style={{
              left: `${8 + point.x * 84}%`, top: `${12 + point.y * 76}%`,
              backgroundColor: FORMATION_COLORS[point.color % FORMATION_COLORS.length],
            }} />)}
          </span>
          <strong>{name}</strong>
          {project.randomDance && <span className="formation-projects__random" title={tr("Used in Random Dance (My Projects mode)", "ใช้ใน Random Dance (โหมด My Projects)")}>★ Random Dance</span>}
          {video.channel && <span>{video.channel}</span>}
          <span>{tr(`${plan.length} formations`, `${plan.length} ฟอร์เมชัน`)} · {project.highlights?.length
            ? tr(`${project.highlights.length} own highlights`, `ไฮไลท์ของโปรเจกต์ ${project.highlights.length}`)
            : <em className="formation-projects__from-original">{tr("highlights from the Original", "ไฮไลท์จาก Original")}</em>}</span>
          </button>
          <button className="formation-projects__item-actions" type="button" aria-haspopup="dialog"
            aria-label={tr(`Project actions for ${name}`, `จัดการโปรเจกต์ ${name}`)}
            onClick={() => showActions(project)}>{tr("Project actions", "จัดการโปรเจกต์")}</button>
        </article>;
      })}
    </div>
    {!results.length && <p>{query.trim() ? tr("No matching projects.", "ไม่พบโปรเจกต์ที่ตรงกับคำค้น") :
      tr("Find a clip in Practice to start your first project.", "ค้นหาคลิปใน Practice เพื่อเริ่มโปรเจกต์แรก")}</p>}
    {results.length > PROJECTS_PER_PREVIEW && <button className="formation-projects__actions" type="button"
      aria-controls="formation-projects-grid" aria-expanded={showAll} onClick={() => setShowAll((value) => !value)}>
      {showAll ? tr("Show fewer", "แสดงน้อยลง") : tr("Show more", "เพิ่มเติม")}
    </button>}
    </>}
    <ProposeOriginalDialog project={proposing} language={language} isAdmin={isAdmin} onClose={() => setProposing(null)} />
    <dialog ref={dialogRef} className="formation-projects__dialog" aria-labelledby="project-action-title"
      onClose={() => setActionId(null)}>
      {selected && <>
        <h2 id="project-action-title">{selected.name}</h2>
        {mode === "menu" && <>
          <p>{tr("Manage the project without changing the original reference video.", "จัดการโปรเจกต์โดยไม่เปลี่ยนคลิปอ้างอิงต้นฉบับ")}</p>
          <button className="project-action-primary" type="button" onClick={() => {
            dialogRef.current?.close();
            onOpen(selected.video, selected.time, selected.volume, selected.id);
          }}>{tr("Open Project", "เปิดโปรเจกต์")}</button>
          <button type="button" onClick={() => { setStorageError(false); setMode("rename"); }}>{tr("Rename", "เปลี่ยนชื่อ")}</button>
          <button type="button" onClick={() => { dialogRef.current?.close(); setActionId(null); setProposing(selected); }}>
            {isAdmin ? tr("Use as Original (admin)", "ใช้เป็น Original (admin)") : tr("Propose as Original", "เสนอให้เป็น Original")}
          </button>
          <button type="button" onClick={() => applyAction(() => storeProject({
            ...selected, id: crypto.randomUUID(), name: tr(`${selected.name} (Copy)`, `${selected.name} (สำเนา)`), updated: Date.now(), randomDance: false,
          }))}>{tr("Duplicate", "ทำสำเนา")}</button>
          <button className="project-action-danger" type="button" onClick={() => { setStorageError(false); setMode("delete"); }}>{tr("Delete Project", "ลบโปรเจกต์")}</button>
        </>}
        {mode === "rename" && <form onSubmit={(event) => {
          event.preventDefault();
          if (name.trim()) applyAction(() => storeProject({ ...selected, name: name.trim(), updated: Date.now() }));
        }}>
          <label>{tr("Project name", "ชื่อโปรเจกต์")}<input autoFocus value={name} maxLength={180} onChange={(event) => setName(event.target.value)} /></label>
          <button className="project-action-primary" disabled={!name.trim()} type="submit">{tr("Save name", "บันทึกชื่อ")}</button>
        </form>}
        {mode === "delete" && <>
          <p>{tr("Permanently delete this project? The reference clip and its saved formation stay available.", "ลบโปรเจกต์นี้ถาวรหรือไม่? คลิปอ้างอิงและฟอร์เมชันที่บันทึกกับคลิปจะยังอยู่")}</p>
          <button className="project-action-danger" type="button" onClick={() => applyAction(() => deleteProject(owner, selected.id))}>
            {tr("Delete Project", "ลบโปรเจกต์")}
          </button>
        </>}
        {storageError && <p role="alert">{tr("Could not update the project in this browser.", "อัปเดตโปรเจกต์ในเบราว์เซอร์นี้ไม่สำเร็จ")}</p>}
        <button type="button" onClick={() => dialogRef.current?.close()}>{tr("Cancel", "ยกเลิก")}</button>
      </>}
    </dialog>
  </section>;
}
