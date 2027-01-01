import { current, t as tr } from "./i18n";
// Older importers silently strip unknown fields, including calendars and loans.
export const backupVersion = 3;
export const stages = {
  todo: "待办",
  doing: "进行中",
  done: "完成",
  long: "长期",
  hold: "暂放",
  reject: "不做",
} as const;
export const areas = { work: "工作", life: "生活" } as const;
export type Area = keyof typeof areas;
export type Stage = keyof typeof stages;
export type Page =
  | Area
  | "today"
  | "meetings"
  | "notes"
  | "boards"
  | "calendar"
  | "repayments"
  | "ai"
  | "trash";
export type Attachment = {
  id: string;
  name: string;
  type: string;
  size: number;
};
export interface Entity {
  id: string;
  created: number;
  deleted?: number;
}
export interface DailyItem extends Entity {
  day: string;
  title: string;
  done?: number;
  forwarded?: string;
  sourceId?: string;
  fromNote?: string;
  converted?: Area;
}
export interface Task extends Entity {
  noteIds?: string[];
  area: Area;
  stage: Stage;
  title: string;
  body: string;
  files: Attachment[];
  priority: 0 | 1 | 2 | 3;
  due?: number;
  dateOnly?: boolean;
  reminders: number[];
  alarmTimes?: { daysBefore: number; time: string }[];
  done?: number;
  archived?: number;
}
export interface Note extends Entity {
  title?: string;
  body: string;
  files: Attachment[];
  pinned: boolean;
  updated: number;
}
export interface Board extends Entity {
  name: string;
  scene: unknown;
  updated: number;
}
export interface Item extends Entity {
  name: string;
  bought?: number;
}
export type Repeat = {
  unit: "day" | "week" | "month" | "year";
  interval: number;
  until?: string;
};
// Local wall dates and times, never UTC dates. A repeating reminder has
// only one outstanding occurrence. day is the anchor, next the scheduled slot.
export type Appointment = {
  title: string;
  body: string;
  day: string;
  time?: string;
  endDay?: string;
  endTime?: string;
  minutesBefore: number[];
};
export interface ScheduleEntry extends Entity, Appointment {
  kind: "event" | "reminder";
  repeat?: Repeat;
  next?: string;
  once?: Appointment;
  noteIds?: string[];
  history?: (Appointment & { done: number })[];
  completed?: number;
}
// Currency amounts are integers in minor units (100 per unit).
export interface Installment {
  id: string;
  day: string;
  amount: number;
  estimated?: boolean;
  paid?: number;
  paidAt?: number;
}
export interface Loan extends Entity {
  platform: string;
  title: string;
  currency: string;
  body: string;
  installments: Installment[];
  alarm?: { daysBefore: number; time: string };
}
export type Module =
  "work" | "life" | "daily" | "notes" | "boards" | "calendar" | "repayments";
export type QuickRef = {
  kind: "task" | "note" | "board" | "schedule" | "loan" | "date";
  id: string;
  shapeIds?: string[];
};
export type Interface = "responses" | "chat" | "anthropic";
export type Kind =
  "openai" | "anthropic" | "deepseek" | "kimi" | "glm" | "custom";
export type Region = "global" | "china";
export interface Provider {
  id: string;
  kind?: Kind;
  region?: Region;
  name: string;
  api: Interface;
  base: string;
  models: string[];
  model: string;
  effort: string;
  maxTokens: number;
  system: string;
  search: boolean;
}
export interface AISettings {
  access?: Partial<Record<Module, { chat: boolean; brief: boolean }>>;
  briefFrequency?: "once" | "three" | "manual";
  briefModel?: { provider: string; model: string; effort?: string };
  defaultProvider?: string;
  on: boolean;
  providers: Provider[];
  askKey: string;
  tabKey: string;
}
export const aiDefaults = (): AISettings => ({
  on: false,
  providers: [],
  askKey: "CommandOrControl+Shift+L",
  tabKey: "CommandOrControl+L",
});
export interface Settings {
  meeting?: import("./meetingTypes").MeetingSettings;
  theme: "system" | "light" | "dark";
  font: "hand" | "system";
  language: "system" | "zh" | "en";
  archiveDays: number;
  trashDays: number;
  background: boolean;
  menuBar: boolean;
  noteKey: string;
  taskKey: string;
  launch: boolean;
  ai: AISettings;
}
export interface Data {
  meetings: import("./meetingTypes").Meeting[];
  applied?: { key: string; results: string[] }[];
  daily: DailyItem[];
  tasks: Task[];
  notes: Note[];
  boards: Board[];
  schedule: ScheduleEntry[];
  loans: Loan[];
  items: Item[];
  settings: Settings;
}
export type Update = (fn: (data: Data) => void) => void;
export interface Props {
  brief?: { text: string; sources: QuickRef[] }[];
  refreshBrief?: () => void;
  briefBusy?: boolean;
  briefFailed?: boolean;
  briefFiltered?: (filtered: boolean) => void;
  /** Today is written by the server. Text is absent until today's arrives. */
  serverToday?: { text?: string; at: number };
  readData?: () => Data;
  commitData?: (fn: (d: Data) => void) => Promise<void>;
  data: Data;
  update: Update;
  now: number;
  focusId?: string;
  go: (page: Page, id?: string) => void;
  openTask: (id: string) => void;
  link: (kind: "task" | "note" | "schedule", id: string) => void;
  toast: (message: string) => void;
}
export const uid = () => crypto.randomUUID();
export const trashPeriods = [1, 3, 7, 14, 30, 60, 90, 0] as const;
export const defaultTrashDays = 30;
export const initial = (): Data => ({
  meetings: [],
  applied: [],
  daily: [],
  tasks: [],
  notes: [],
  boards: [],
  schedule: [],
  loans: [],
  items: [],
  settings: {
    theme: "system",
    font: "hand",
    language: "system",
    archiveDays: 7,
    trashDays: defaultTrashDays,
    background: true,
    menuBar: false,
    launch: false,
    taskKey: "CommandOrControl+Shift+K",
    noteKey: "CommandOrControl+Shift+J",
    ai: aiDefaults(),
  },
});
export const active = (t: Task) => !t.deleted && !t.archived;
export const pending = (t: Task) =>
  active(t) && (t.stage === "todo" || t.stage === "doing");
export function move(t: Task, stage: Stage, at = Date.now()) {
  t.stage = stage;
  if (stage === "long") {
    delete t.alarmTimes;
    delete t.due;
    delete t.dateOnly;
    t.reminders = [];
  }
  if (stage === "done") t.done ??= at;
  else delete t.done;
  delete t.archived;
}
export function task(title: string, area: Area, stage: Stage = "todo"): Task {
  const t: Task = {
    id: uid(),
    created: Date.now(),
    area,
    stage,
    title: title.trim(),
    body: "",
    files: [],
    priority: 2,
    reminders: [],
  };
  move(t, stage);
  return t;
}
export function note(body: string): Note {
  return {
    id: uid(),
    created: Date.now(),
    updated: Date.now(),
    body,
    files: [],
    pinned: false,
  };
}
export function board(name: string): Board {
  return {
    id: uid(),
    created: Date.now(),
    updated: Date.now(),
    name,
    scene: null,
  };
}
const pad = (n: number) => String(n).padStart(2, "0");
export function localDay(at: number) {
  const d = new Date(at);
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
}
export function time(at: number) {
  const d = new Date(at);
  return pad(d.getHours()) + ":" + pad(d.getMinutes());
}
export function alarmLabel({
  daysBefore,
  time,
}: NonNullable<Task["alarmTimes"]>[number]) {
  if (!daysBefore) return (current() === "zh" ? "当天 " : "On due day ") + time;
  return current() === "zh"
    ? `提前 ${daysBefore} 天 ${time}`
    : `${daysBefore} ${daysBefore === 1 ? "day" : "days"} before at ${time}`;
}
export function dayStart(at: number, delta = 0) {
  const d = new Date(at);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + delta).getTime();
}
// "12月16日" / "Dec 16", with the year only when it differs from now.
export function monthDay(at: number, now: number) {
  const date = new Date(at);
  const year = date.getFullYear() !== new Date(now).getFullYear();
  return current() === "zh"
    ? (year ? date.getFullYear() + "年" : "") +
        (date.getMonth() + 1) +
        "月" +
        date.getDate() +
        "日"
    : date.toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: year ? "numeric" : undefined,
      });
}
export function dueText(t: Task, now: number) {
  if (!t.due) return "";
  const diff = localDay(t.due);
  const label =
    diff === localDay(now)
      ? tr("今天")
      : diff === localDay(dayStart(now, -1))
        ? tr("昨天")
        : diff === localDay(dayStart(now, 1))
          ? tr("明天")
          : monthDay(t.due, now);
  return t.dateOnly ? label : label + " " + time(t.due);
}
