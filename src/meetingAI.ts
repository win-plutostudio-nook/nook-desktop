import { serverFeature } from "./serverAI";
import {
  buildRequest,
  translationPrompt,
  faithfulNumbers,
  parseMinutes,
  transcript,
  minutesPrompt,
} from "nook-ai-core/meeting";
export * from "nook-ai-core/meeting";
import { z } from "zod";
import { kindOf, effortsOf } from "./ai/presets";
import { sse } from "./ai/providers";
import type { Part } from "./ai/types";
import { task, uid, type Data, type Provider, type Settings } from "./model";
import type { Controls, Line, Meeting } from "./meetingTypes";
import { current, pick } from "./i18n";

export function meetingProvider(
  settings: Settings,
  purpose: "translation" | "minutes" | "chat",
) {
  const { ai, meeting } = settings;
  if (ai.source === "server") {
    const provider = serverFeature(ai, purpose);
    if (!ai.on || !provider)
      throw Error(pick("请选择会议模型", "Select a meeting model"));
    return { ...provider, search: false };
  }
  const choice =
    purpose === "chat"
      ? undefined
      : purpose === "minutes"
        ? meeting?.minutesModel
        : meeting?.translationModel;
  const p = choice
    ? ai.providers.find((p) => p.id === choice.provider)
    : ai.providers.length === 1
      ? ai.providers[0]
      : ai.providers.find((p) => p.id === ai.defaultProvider);
  if (
    !ai.on ||
    !p ||
    !p.model ||
    (choice && ![p.model, ...p.models].includes(choice.model))
  )
    throw Error(pick("请选择会议模型", "Select a meeting model"));
  const effort =
    choice?.effort ??
    (purpose === "translation" && kindOf(p) === "deepseek" ? "none" : p.effort);
  return {
    ...p,
    model: choice?.model ?? p.model,
    effort: effortsOf(p).includes(effort) ? effort : "",
    search: false,
  };
}

export async function complete(
  p: Provider,
  system: string,
  data: unknown,
  fast = false,
) {
  const { request, cancel } = await import("./ai/transport");
  const { a, id, body } = buildRequest(p, system, data);
  const parts: Part[] = [];
  const parser = a.parser(parts, Date.now);
  const stream = sse((x) => parser.feed(x));
  const timer = fast ? setTimeout(() => void cancel(id), 20000) : undefined;
  try {
    await request(p, a.path, body, (t) => stream.push(t), id);
    stream.end();
    const end = parser.finish();
    const text = parts
      .flatMap((x) => (x.type === "text" ? [x.text] : []))
      .join("")
      .trim();
    if (end.error || end.stop !== "done" || !text) throw Error();
    return text;
  } finally {
    clearTimeout(timer);
  }
}

export async function translate(
  p: Provider,
  line: Line,
  target: string,
  context: Line[],
) {
  const data = {
    target,
    previous: context.map((l) => ({
      original: l.text,
      translation: l.target === target ? l.translation : undefined,
    })),
    current: line.text,
  };
  const text = await complete(p, translationPrompt, data, true);
  if (!faithfulNumbers(line.text, text)) throw Error("quantity");
  return text;
}

export async function minutes(p: Provider, m: Meeting) {
  const raw = await complete(p, minutesPrompt(current()), transcript(m));
  return parseMinutes(raw, m);
}

export function convertActions(
  data: Data,
  id: string,
  rows: Parameters<Controls["tasks"]>[1],
) {
  const m = data.meetings.find((x) => x.id === id && !x.deleted);
  if (!m) return;
  for (const r of rows) {
    const a = m.actions.find((a) => a.id === r.id);
    if (!a || a.taskId || !r.title.trim()) continue;
    const t = task(r.title, r.area);
    t.priority = r.priority;
    if (r.due && z.iso.date().safeParse(r.due).success) {
      t.due = new Date(r.due + "T23:59:59.999").getTime();
      t.dateOnly = true;
    }
    t.body = [m.title, a.owner].filter(Boolean).join(" · ");
    data.tasks.push(t);
    a.taskId = t.id;
    m.updated = Date.now();
  }
}
