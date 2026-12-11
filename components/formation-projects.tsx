"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { FORMATION_COLORS, type FormationSection } from "@/lib/formation-plan";
import type { VideoItem } from "@/lib/youtube";

export interface FormationProject {
  video: VideoItem;
  owner: number | null;
  time: number;
  volume: number;
  updated: number;
}

interface ConfirmedFormationProject extends FormationProject {
  id: string;
  name: string;
  plan: FormationSection[];
}

const projectKey = (owner: number | null) => `muverse:formation-projects:v2:${owner ?? "guest"}`;
const PROJECTS_PER_PREVIEW = 6;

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
}

export function deleteProject(owner: number | null, id: string) {
  const remaining = readProjects(owner).filter((project) => project.id !== id);
  localStorage.setItem(projectKey(owner), JSON.stringify(remaining));
}

export default function FormationProjects({ language, owner, onNewProject, onOpen, accountMenu }: {
  language: string;
  owner: number | null;
  onNewProject: () => void;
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
  const listed = readProjects(owner).sort((a, b) => b.updated - a.updated);
  const selected = listed.find((project) => project.id === actionId);
  const results = listed.filter(({ video, name }) =>
    `${name} ${video.title} ${video.channel}`.toLowerCase().includes(query.trim().toLowerCase())
  );
  if (order === "title") results.sort((a, b) => a.name.localeCompare(b.name));
  const displayed = showAll ? results : results.slice(0, PROJECTS_PER_PREVIEW);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (selected && dialog && !dialog.open) dialog.showModal();
  }, [selected]);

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
          {video.channel && <span>{video.channel}</span>}
          <span>{tr(`Saved · ${plan.length} formations`, `บันทึกแล้ว · ${plan.length} ฟอร์เมชัน`)}</span>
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
          <button type="button" onClick={() => applyAction(() => storeProject({
            ...selected, id: crypto.randomUUID(), name: tr(`${selected.name} (Copy)`, `${selected.name} (สำเนา)`), updated: Date.now(),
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
