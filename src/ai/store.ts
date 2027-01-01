import { useSyncExternalStore } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { native, readEntry, withChatLock, writeEntries } from "../storage";
import type { Chat, Meta } from "./types";
// Conversations live outside the main data model: "ai:chats" lists them, "chat:<id>" holds each.
// Both the main window and the quick-ask window write here and tell each other.
let list: Meta[] = [];
const cache = new Map<string, Chat>();
export const busy = new Map<string, () => void>();
export type TrashedChat = Meta & { deleted: number };
let trash: TrashedChat[] = [];
export const trashedChats = () => trash;
// Only a fresh local draft can create a missing record.
const drafts = new WeakSet<Chat>();
const deleted = new Set<string>();
export const gone = (id: string) => deleted.has(id);
let version = 0;
let frame = 0;
const subs = new Set<() => void>();
const label = native ? getCurrentWindow().label : "main";
export function notify(now = false) {
  if (now) {
    cancelAnimationFrame(frame);
    frame = 0;
    version++;
    subs.forEach((f) => f());
  } else if (!frame)
    frame = requestAnimationFrame(() => {
      frame = 0;
      version++;
      subs.forEach((f) => f());
    });
}
export const useStore = () =>
  useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => version,
  );
const readTrash = async () =>
  JSON.parse((await readEntry("ai:trash")) || "[]") as TrashedChat[];
async function readLists() {
  const active = JSON.parse((await readEntry("ai:chats")) || "[]") as Meta[];
  return { active, bin: await readTrash() };
}
function publish({ active, bin }: Awaited<ReturnType<typeof readLists>>) {
  const live = new Set(active.map((m) => m.id));
  for (const m of [...list, ...bin])
    if (!live.has(m.id) && !gone(m.id)) forget(m.id);
  for (const id of live) deleted.delete(id);
  list = active;
  trash = bin;
  notify(true);
}
export function loadList() {
  return withChatLock(async () => publish(await readLists()));
}
export const chats = () => list;
export const cached = (id: string) => cache.get(id);
async function readChat(id: string) {
  const text = await readEntry("chat:" + id);
  return text ? (JSON.parse(text) as Chat) : undefined;
}
export async function getChat(id: string) {
  const hit = cache.get(id);
  if (hit) return hit;
  if (gone(id) || !list.some((m) => m.id === id)) return;
  const chat = await readChat(id);
  if (!chat || gone(id)) return;
  if (!cache.has(id)) cache.set(id, chat);
  return cache.get(id);
}
export function fresh(meetingId?: string): Chat {
  const at = Date.now();
  const chat = {
    id: meetingId ?? crypto.randomUUID(),
    title: "",
    created: at,
    updated: at,
    msgs: [],
  };
  drafts.add(chat);
  cache.set(chat.id, chat);
  return chat;
}
export const titleOf = (text: string) =>
  text.trim().split("\n")[0].slice(0, 60) || "…";
// Attached files are stored as "aifile:<id>" and written with the first save that references them.
const staged = new Map<string, string>();
export function stage(id: string, data: string) {
  staged.set(id, data);
}
export const unstage = (id: string) => staged.delete(id);
export async function fileData(id: string) {
  return staged.get(id) ?? (await readEntry("aifile:" + id));
}
const fileIds = (chat: Chat | null) =>
  new Set(chat?.msgs.flatMap((m) => m.files?.map((f) => f.id) ?? []) ?? []);
// An attachment can belong to another conversation, including one in trash.
async function unowned(candidates: Set<string>, kept: Meta[]) {
  for (const { id } of kept) {
    if (!candidates.size) break;
    for (const f of fileIds((await readChat(id)) ?? null)) candidates.delete(f);
  }
  return [...candidates].map((f) => ({ id: "aifile:" + f, content: null }));
}
const recent = (a: Meta, b: Meta) => b.updated - a.updated;
async function commit(
  state: Awaited<ReturnType<typeof readLists>>,
  ids: string[],
  changes: Parameters<typeof writeEntries>[0],
) {
  await writeEntries([
    ...changes,
    { id: "ai:chats", content: JSON.stringify(state.active) },
    { id: "ai:trash", content: JSON.stringify(state.bin) },
  ]);
  publish(state);
  if (native) {
    const removed = !state.active.some((m) => m.id === ids[0]);
    await emit("ai-sync", { ids, from: label, removed }).catch(() => {});
  }
}
export function save(chat: Chat, touch = true) {
  const { id } = chat;
  // A cancelled stream can finish even after the conversation was restored.
  if (gone(id) || cached(id) !== chat) return Promise.resolve();
  if (touch) chat.updated = Date.now();
  const first = chat.msgs.find((m) => m.role === "user");
  if (!chat.named && first)
    chat.title = titleOf(first.text || first.files?.[0]?.name || "");
  return withChatLock(async () => {
    const state = await readLists();
    if (
      cached(id) !== chat ||
      state.bin.some((m) => m.id === id) ||
      (!drafts.has(chat) && !state.active.some((m) => m.id === id))
    ) {
      publish(state);
      return;
    }
    const others = state.active.filter((m) => m.id !== id);
    const before = fileIds((await readChat(id)) ?? null);
    const after = fileIds(chat);
    after.forEach((f) => before.delete(f));
    const written = [...after].filter((f) => staged.has(f));
    state.active = [
      { id, title: chat.title, updated: chat.updated },
      ...others,
    ].sort(recent);
    await commit(
      state,
      [id],
      [
        ...written.map((f) => ({ id: "aifile:" + f, content: staged.get(f)! })),
        { id: "chat:" + id, content: JSON.stringify(chat) },
        ...(await unowned(before, [...others, ...state.bin])),
      ],
    );
    written.forEach(unstage);
    drafts.delete(chat);
  });
}
function forget(id: string) {
  deleted.add(id);
  cache.delete(id);
  busy.get(id)?.();
}
export function remove(id: string) {
  return withChatLock(async () => {
    const state = await readLists();
    const row = state.active.find((m) => m.id === id);
    if (!row) return publish(state);
    state.active = state.active.filter((m) => m.id !== id);
    state.bin.unshift({ ...row, deleted: Date.now() });
    await commit(state, [id], []);
  });
}
export function restoreChat(id: string, at: number) {
  return withChatLock(async () => {
    const state = await readLists();
    const row = state.bin.find((m) => m.id === id && m.deleted === at);
    if (!row) return publish(state);
    state.bin = state.bin.filter((m) => m.id !== id);
    state.active.push({ id, title: row.title, updated: row.updated });
    state.active.sort(recent);
    await commit(state, [id], []);
  });
}
export async function expiredChats(
  days: number,
  now: number,
): Promise<string[]> {
  if (!days) return [];
  return withChatLock(async () =>
    (await readTrash())
      .filter((m) => m.deleted <= now - days * 86400000)
      .map((m) => m.id),
  );
}
export function purgeChats(ids: string[], at?: number): Promise<void> {
  if (!ids.length) return Promise.resolve();
  return withChatLock(async () => {
    const state = await readLists();
    const requested = new Set(ids);
    const live = new Set(state.active.map((m) => m.id));
    const removed = state.bin.filter(
      (m) =>
        requested.has(m.id) &&
        !live.has(m.id) &&
        (at === undefined || m.deleted === at),
    );
    if (!removed.length) return publish(state);
    const candidates = new Set<string>();
    for (const { id } of removed) {
      for (const f of fileIds((await readChat(id)) ?? null)) candidates.add(f);
    }
    const removeIds = new Set(removed.map((m) => m.id));
    state.bin = state.bin.filter((m) => !removeIds.has(m.id));
    await commit(
      state,
      [...removeIds],
      [
        ...removed.map(({ id }) => ({ id: "chat:" + id, content: null })),
        ...(await unowned(candidates, [...state.active, ...state.bin])),
      ],
    );
  });
}
let synced = false;
export function sync() {
  if (synced || !native) return;
  synced = true;
  if (label !== "main")
    void listen("ai-reset", () => {
      for (const id of busy.keys()) forget(id);
      location.reload();
    });
  void listen<{ ids: string[]; from: string; removed: boolean }>(
    "ai-sync",
    ({ payload: { ids, from, removed } }) => {
      if (from === label) return;
      void withChatLock(async () => {
        const state = await readLists();
        // A fast restore may already be on disk when the delete event arrives.
        for (const id of ids) {
          if (removed && !gone(id)) forget(id);
          else if (!busy.has(id)) cache.delete(id);
        }
        publish(state);
      });
    },
  );
}
// Full-text search loads conversations on demand.
export const search = (query: string) => searchChats(query, list, getChat);
export const searchTrash = (query: string, signal: AbortSignal) =>
  searchChats(query, trash, readChat, signal);
async function searchChats(
  query: string,
  rows: Meta[],
  read: typeof readChat,
  signal?: AbortSignal,
) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return rows;
  const hits: Meta[] = [];
  for (const m of rows) {
    if (signal?.aborted) break;
    const chat = await read(m.id);
    const text = [
      m.title,
      ...(chat?.msgs ?? []).flatMap((x) => [
        x.text,
        ...(x.files ?? []).map((f) => f.name),
        ...x.parts.map((p) => (p.type === "text" ? p.text : "")),
      ]),
    ]
      .join("\n")
      .toLowerCase();
    if (words.every((w) => text.includes(w))) hits.push(m);
  }
  return hits;
}
