import type { Attachment, QuickRef, Module } from "../model";
export type Cite = { url: string; title?: string; at?: number };
export type ToolState = "run" | "ask" | "done" | "error" | "no";
export type Part =
  | { type: "text"; key: string; text: string; cites?: Cite[] }
  | {
      type: "reasoning";
      key: string;
      text: string;
      start: number;
      end?: number;
    }
  | {
      type: "tool";
      key: string;
      name: string;
      input?: unknown;
      args: string;
      output?: string;
      state: ToolState;
      server?: boolean;
      preview?: import("./operations").Plan;
      decisionKey?: string;
      grouped?: boolean;
      receipt?: { selected: number; total: number };
    };
export type Ref = QuickRef & { title: string };
export interface Msg {
  id: string;
  role: "user" | "assistant";
  at: number;
  text: string;
  refs?: Ref[];
  files?: Attachment[];
  // Access grants at the time of the tool exchange.
  grants?: Module[];
  context?: string;
  parts: Part[];
  native?: { provider: string; items: unknown[] };
  model?: string;
  usage?: { input: number; output: number };
  error?: string;
  stopped?: boolean;
}
export interface Chat {
  id: string;
  title: string;
  created: number;
  updated: number;
  // Set once the user renames it; otherwise the title follows the first question.
  named?: boolean;
  msgs: Msg[];
}
export type Meta = { id: string; title: string; updated: number };
export type Pick = { provider: string; model: string; effort: string };
export type Call = { id: string; name: string; args: string };
export type Tool = {
  name: string;
  description: string;
  schema: Record<string, unknown>;
};
