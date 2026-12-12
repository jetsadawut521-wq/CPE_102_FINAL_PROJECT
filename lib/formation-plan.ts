import type { FormationPoint, FormationSnapshot } from "./analysis-storage";

export const FORMATION_COLORS = ["#ffe600", "#ff5b9a", "#4de1ff", "#a78bfa", "#ff9f43", "#68e39a", "#ff6b6b", "#5eead4", "#c084fc", "#facc15"];
/** จุดของคนที่ออกนอกเวทีอยู่ (absent) */
export const ABSENT_DOT_COLOR = "#9a9a94";
export const dotColor = (point: FormationPoint) => point.absent ? ABSENT_DOT_COLOR : FORMATION_COLORS[point.color % FORMATION_COLORS.length];
export const FORMATION_TEAM_SIZES = Array.from({ length: 29 }, (_, index) => index + 2);

export const FORMATION_PRESETS = [
  { name: "V Formation", thai: "รูปตัว V", min: 3, max: 18 },
  { name: "Horizontal Line", thai: "แถวหน้ากระดาน", min: 2, max: 18 },
  { name: "Circle", thai: "วงกลม", min: 3, max: 30 },
  { name: "Diamond", thai: "สี่เหลี่ยมข้าวหลามตัด", min: 4, max: 30 },
  { name: "Diagonal", thai: "แถวทแยง", min: 2, max: 18 },
  { name: "Two Rows", thai: "สองแถว", min: 3, max: 30 },
  { name: "Inverted V", thai: "รูปตัว V กลับด้าน", min: 3, max: 18 },
  { name: "Vertical Line", thai: "แถวตอนลึก", min: 2, max: 12 },
  { name: "Semicircle", thai: "ครึ่งวงกลม", min: 4, max: 20 },
  { name: "Staggered Rows", thai: "แถวสลับฟันปลา", min: 5, max: 30 },
  { name: "Three Rows", thai: "สามแถว", min: 6, max: 30 },
  { name: "Four Rows", thai: "สี่แถว", min: 12, max: 30 },
  { name: "Center and Wings", thai: "เซ็นเตอร์และปีกสองข้าง", min: 5, max: 30 },
  { name: "Two Groups", thai: "แบ่งสองกลุ่ม", min: 6, max: 30 },
] as const;
export type FormationPreset = typeof FORMATION_PRESETS[number]["name"];

export interface FormationSection {
  id: string;
  name: string;
  start: number;
  end: number;
  points: FormationPoint[];
}

const storageKey = (videoId: string) => `muverse:formation-plan:v1:${videoId}`;

export function readFormationPlan(videoId: string, storageScope = ""): FormationSection[] | null {
  try {
    const plan: unknown = JSON.parse(localStorage.getItem(storageKey(videoId) + storageScope) ?? "null");
    return Array.isArray(plan) && plan.every((section) =>
      typeof section?.id === "string" && typeof section.name === "string" &&
      Number.isFinite(section.start) && Number.isFinite(section.end) && Array.isArray(section.points) &&
      section.points.every((point: FormationPoint | null) =>
        point && Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isInteger(point.color)
      )
    ) ? plan : null;
  } catch {
    return null;
  }
}

export function saveFormationPlan(videoId: string, plan: FormationSection[] | null, storageScope = "") {
  const key = storageKey(videoId) + storageScope;
  if (plan === null) localStorage.removeItem(key);
  else localStorage.setItem(key, JSON.stringify(plan));
}

export function sectionAt(plan: FormationSection[], time: number) {
  return plan.find(({ start, end }) => time >= start && time < end);
}

export function fitFormationPlanToVideo(plan: FormationSection[], duration: number): FormationSection[] {
  const limit = Number.isFinite(duration) && duration > 0 ? duration : Infinity;
  const sorted = plan.filter(({ start, end }) => Number.isFinite(start) && Number.isFinite(end))
    .sort((a, b) => a.start - b.start);
  const fitted: FormationSection[] = [];
  for (const section of sorted) {
    const start = Math.max(0, section.start, fitted.at(-1)?.end ?? 0);
    const end = Math.min(section.end, limit);
    if (end <= start) continue;
    fitted.push(start === section.start && end === section.end ? section : { ...section, start, end });
  }
  return fitted;
}

export function seedFormationPlan(snapshots: FormationSnapshot[], duration: number, name: string): FormationSection[] {
  const sorted = snapshots.filter(({ time }) => Number.isFinite(time)).sort((a, b) => a.time - b.time);
  const sections = sorted.map(({ time, points }, index) => ({
    id: `analysis-${index}`,
    name: `${name} ${index + 1}`,
    start: time,
    end: sorted[index + 1]?.time ?? (Number.isFinite(duration) && duration > 0 ? duration : time + 8),
    points,
  }));
  return fitFormationPlanToVideo(sections, duration);
}

// Keep both pieces of a section when a new highlight falls in its middle.
export function insertFormationSection(plan: FormationSection[], section: FormationSection): FormationSection[] {
  const remaining = plan.flatMap((item) => {
    if (item.end <= section.start || item.start >= section.end) return [item];
    const pieces: FormationSection[] = [];
    if (item.start < section.start) pieces.push({ ...item, end: section.start });
    if (item.end > section.end) pieces.push({ ...item, id: pieces.length ? crypto.randomUUID() : item.id, start: section.end });
    return pieces;
  });
  return [...remaining, section].sort((a, b) => a.start - b.start);
}

export function rippleInsertFormationSection(plan: FormationSection[], section: FormationSection): FormationSection[] {
  const shifted = plan.map((item) => item.start < section.start ? item : {
    ...item,
    start: section.end + (item.start - section.start),
    end: section.end + (item.end - section.start),
  });
  return [...shifted, section];
}

export function validateFormationPlan(plan: FormationSection[], duration: number) {
  const sorted = [...plan].sort((a, b) => a.start - b.start);
  for (const [index, section] of sorted.entries()) {
    if (!Number.isFinite(section.start) || !Number.isFinite(section.end) ||
      section.start < 0 || section.end <= section.start || (duration > 0 && section.end > duration + 0.001)) return "range";
    if (index > 0 && section.start < sorted[index - 1].end) return "overlap";
  }
  return null;
}

function rowX(index: number, count: number, width = .76) {
  const step = Math.min(.22, width / Math.max(1, count - 1));
  return .5 + (index - (count - 1) / 2) * step;
}

function rowPoint(index: number, count: number, rows: number, staggered = false) {
  const base = Math.floor(count / rows);
  const extra = count % rows;
  const longRows = rows - extra;
  const firstLong = longRows * base;
  const rowSize = index < firstLong ? base : base + 1;
  const offset = index < firstLong ? index : index - firstLong;
  const row = Math.floor(offset / rowSize) + (index < firstLong ? 0 : longRows);
  return {
    x: rowX(offset % rowSize, rowSize, staggered ? .68 : .76) + (staggered ? (row % 2 ? .05 : -.05) : 0),
    y: rows === 2 ? .3 + row * .4 : .2 + row * .6 / (rows - 1),
  };
}

function diamondPoint(index: number, count: number) {
  const small = [[.5, .16], [.16, .5], [.84, .5], [.5, .84], [.5, .5], [.32, .33], [.68, .67]];
  if (count <= small.length) return { x: small[index][0], y: small[index][1] };
  const outer = Math.min(count, 16);
  const radius = index < outer ? .38 : .2;
  const progress = index < outer ? index / outer : (index - outer) / (count - outer);
  const edge = progress * 4;
  const corners = [[0, -1], [1, 0], [0, 1], [-1, 0], [0, -1]];
  const a = corners[Math.floor(edge)];
  const b = corners[Math.floor(edge) + 1];
  const fraction = edge % 1;
  return { x: .5 + radius * (a[0] + (b[0] - a[0]) * fraction), y: .5 + radius * (a[1] + (b[1] - a[1]) * fraction) };
}

export function presetFormation(preset: FormationPreset, count: number): FormationPoint[] {
  return Array.from({ length: count }, (_, color) => {
    const progress = color / Math.max(1, count - 1);
    const x = .12 + .76 * progress;
    switch (preset) {
      case "V Formation": return { x, y: .2 + .6 * Math.abs(progress * 2 - 1), color };
      case "Inverted V": return { x, y: .8 - .6 * Math.abs(progress * 2 - 1), color };
      case "Horizontal Line": return { x, y: .5, color };
      case "Vertical Line": return { x: .5, y: .16 + .68 * progress, color };
      case "Diagonal": return { x, y: .16 + .68 * progress, color };
      case "Circle": {
        const angle = 2 * Math.PI * color / count - Math.PI / 2;
        return { x: .5 + .34 * Math.cos(angle), y: .5 + .34 * Math.sin(angle), color };
      }
      case "Semicircle": {
        const angle = Math.PI * (1 - progress);
        return { x: .5 + .38 * Math.cos(angle), y: .72 - .49 * Math.sin(angle), color };
      }
      case "Diamond": return { ...diamondPoint(color, count), color };
      case "Two Rows": return { ...rowPoint(color, count, 2), color };
      case "Three Rows": return { ...rowPoint(color, count, 3), color };
      case "Four Rows": return { ...rowPoint(color, count, 4), color };
      case "Staggered Rows": return { ...rowPoint(color, count, count <= 12 ? 2 : count <= 20 ? 3 : 4, true), color };
      case "Center and Wings": {
        const center = count % 2 || 2;
        if (color < center) return { x: rowX(color, center, .18), y: .78, color };
        const wing = (count - center) / 2;
        const side = (color - center) % 2 ? 1 : -1;
        const index = Math.floor((color - center) / 2);
        const spot = rowPoint(index, wing, Math.max(2, Math.ceil(wing / 4)), true);
        return { x: .5 + side * (.13 + spot.x * .24), y: .12 + spot.y * .68, color };
      }
      case "Two Groups": {
        const leftSize = Math.floor(count / 2);
        const left = color < leftSize;
        const groupSize = left ? leftSize : count - leftSize;
        const spot = rowPoint(left ? color : color - leftSize, groupSize, Math.max(2, Math.ceil(groupSize / 4)));
        return { x: (left ? .09 : .57) + spot.x * .34, y: spot.y, color };
      }
    }
  });
}
