import type { Area, Props, Task } from "./model";

export type Mode = "online" | "room";
export interface Line {
  id: string;
  at: number; // milliseconds from start, excluding pauses
  speaker: string; // stable speaker key, resolved via speakers
  text: string;
  translation?: string;
  target?: string;
  star?: boolean;
}
export interface Action {
  id: string;
  title: string;
  owner?: string;
  due?: string; // YYYY-MM-DD
  taskId?: string;
  at?: number;
}
export interface Meeting {
  id: string;
  created: number;
  updated: number;
  deleted?: number;
  title: string;
  mode: Mode;
  duration: number; // ms
  eventId?: string;
  speakers: Record<string, string>;
  lines: Line[];
  notes: { id: string; at: number; text: string }[];
  summary: string; // Markdown, citations [hh:mm:ss]
  actions: Action[];
}
export interface Choice {
  provider: string;
  model: string;
  effort?: string;
}
export interface MeetingSettings {
  translationModel?: Choice;
  minutesModel?: Choice;
  retention: 0 | 7 | 30 | 90;
  translate: boolean;
  target: string; // zh, en or language name
}
export interface Live {
  id: string;
  paused: boolean;
  duration: number;
  mode: Mode;
  title: string;
  level: number; // 0..1
  outputLevel: number;
  partial: string;
  lines: Line[];
  speakers: Record<string, string>;
  translate: boolean;
  target: string;
}
export interface MeetingState {
  live?: Live;
  starting: boolean;
  busy: Record<string, string>; // meeting id -> localized phase
  error: string;
  devices: { inputs: string[]; outputs: string[]; system: boolean };
  preview: { level: number; outputLevel: number };
  model: {
    status: "absent" | "downloading" | "paused" | "ready" | "error";
    version: string;
    bytes: number;
    total: number;
  };
  audio: string[]; // ids available on this device
  playing?: { id: string; at: number; rate: number; paused: boolean };
  chat: Record<string, { role: "user" | "assistant"; text: string }[]>;
}
export type Start = {
  mode: Mode;
  input?: string;
  output?: string;
  eventId?: string;
  title?: string;
};
export interface Controls {
  refresh(): void;
  preview(options?: Start): void; // no arg stops
  model(action: "download" | "pause" | "delete"): void;
  start(options: Start): void;
  pause(): void; // toggle
  end(): void;
  float(): void;
  compact(value: boolean): void;
  main(): void;
  translate(on: boolean, target: string): void;
  mark(lineId?: string): void;
  note(text: string): void;
  summarize(id: string): void;
  retryTranslation(id: string): void;
  tasks(
    id: string,
    rows: {
      id: string;
      title: string;
      area: Area;
      priority: Task["priority"];
      due?: string;
    }[],
  ): void;
  ask(id: string, text: string): void;
  loadChat(id: string): void;
  play(id: string, at?: number, rate?: number): void;
  pausePlayback(): void;
  deleteAudio(id: string): void;
  clearError(): void;
}
export type MeetingHook = () => MeetingState;
export type MeetingHost = (p: Props) => void;
