import { emit } from "@tauri-apps/api/event";
import { invoke, isTauri } from "@tauri-apps/api/core";
import {
  aiDefaults,
  backupVersion,
  defaultTrashDays,
  initial,
  localDay,
  uid,
  type Data,
  type Attachment,
} from "./model";
import { t } from "./i18n";
import { migrateLegacyTasks, migrateShopping } from "./migrations";
export const native = isTauri();
export const mac = native && navigator.platform.startsWith("Mac");
if (mac) document.documentElement.dataset.mac = "";
export const drag = mac ? { "data-tauri-drag-region": true } : {};
type Change = { id: string; content: string | null };
const root = "nook:";
let connection: Promise<IDBDatabase> | undefined;
function db() {
  return (connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open("nook", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("entries");
    req.onsuccess = () => {
      const value = req.result;
      value.onversionchange = () => {
        value.close();
        connection = undefined;
      };
      value.onclose = () => {
        connection = undefined;
      };
      resolve(value);
    };
    req.onerror = () => {
      connection = undefined;
      reject(req.error);
    };
  }));
}
async function web<T>(fn: (s: IDBObjectStore) => IDBRequest<T>, write = false) {
  const d = await db();
  return new Promise<T>((resolve, reject) => {
    const tx = d.transaction("entries", write ? "readwrite" : "readonly");
    tx.onabort = () => reject(tx.error);
    const req = fn(tx.objectStore("entries"));
    if (write) tx.commit?.();
    tx.oncomplete = () => resolve(req.result);
  });
}
const load = (id: string) =>
  native
    ? invoke<string | null>("load", { id })
    : web<string | undefined>((s) => s.get(id));
const index = () =>
  native
    ? invoke<string[]>("index")
    : web((s) => s.getAllKeys()).then((keys) => keys.map(String));
export const readEntry = load;
export const entryKeys = index;
export const writeEntries = (changes: Change[]) => write(changes);
// Serialize read/modify/write operations with snapshots and replacements.
// Web Locks also cover the quick-ask webview on the same origin.
let chatQueue = Promise.resolve();
export function withChatLock<T>(
  work: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const result = chatQueue.then(async () => {
    if (signal?.aborted) throw Error("Sync interrupted");
    if (!navigator.locks) return work();
    return signal
      ? navigator.locks.request("nook:chats", { signal }, work)
      : navigator.locks.request("nook:chats", work);
  });
  chatQueue = result.then(
    () => {},
    () => {},
  );
  return result;
}
const chatKey = (k: string) =>
  k === "ai:chats" ||
  k === "ai:trash" ||
  k.startsWith("chat:") ||
  k.startsWith("aifile:");
async function chats() {
  const out: Record<string, string> = {};
  for (const id of (await index()).filter(chatKey)) {
    const content = await load(id);
    if (content != null) out[id] = content;
  }
  return out;
}
export const chatSnapshot = chats; // Call under withChatLock.
async function write(changes: Change[]) {
  if (!changes.length) return;
  if (native) return invoke<void>("store", { changes });
  await web((s) => {
    for (const { id, content } of changes)
      if (content === null) s.delete(id);
      else s.put(content, id);
    return s.count();
  }, true);
}
export function base64(file: Blob) {
  return new Promise<string>((res, rej) => {
    const reader = new FileReader();
    reader.onload = () => res(String(reader.result).split(",")[1] || "");
    reader.onerror = () => rej(reader.error);
    reader.readAsDataURL(file);
  });
}
// Unsaved task attachments live only as long as their draft.
const stagedFiles = new WeakMap<Attachment, string>();
export async function addFiles(files: File[], stage = false) {
  const list = files.map(({ name, type, size }) => ({
    name,
    type,
    size,
    id: uid(),
  }));
  const changes = await Promise.all(
    files.map(async (file, i) => ({
      id: "file:" + list[i].id,
      content: await base64(file),
    })),
  );
  if (stage)
    list.forEach((file, i) => stagedFiles.set(file, changes[i].content));
  else await write(changes);
  return list;
}
export async function getFile(f: Attachment) {
  const data = stagedFiles.get(f) ?? (await load("file:" + f.id));
  if (data == null) throw Error("附件不存在");
  return data;
}
export async function download(name: string, blob: Blob, signal?: AbortSignal) {
  if (native) {
    const content = await base64(blob);
    if (signal?.aborted) throw Error("Sync interrupted");
    return invoke<boolean>("save_file", { name, base64: content });
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  return true;
}
function refs(d: Data) {
  return new Set(
    [...d.tasks, ...d.notes].flatMap((row) =>
      row.files.map((f) => "file:" + f.id),
    ),
  );
}
const boardKey = (id: string) => "scene:" + id;
function diff(prev: Data | undefined, d: Data) {
  const changes: Change[] = [];
  for (const key of [
    "tasks",
    "schedule",
    "loans",
    "daily",
    "applied",
    "notes",
    "items",
    "meetings",
    "settings",
    "boards",
  ] as const) {
    if (prev?.[key] === d[key]) continue;
    const value =
      key === "boards" ? d.boards.map((b) => ({ ...b, scene: null })) : d[key];
    changes.push({ id: root + key, content: JSON.stringify(value ?? []) });
  }
  if (prev?.boards !== d.boards) {
    const old = new Map(prev?.boards.map((b) => [b.id, b.scene]));
    for (const b of d.boards) {
      if (old.get(b.id) !== b.scene)
        changes.push({ id: boardKey(b.id), content: JSON.stringify(b.scene) });
      old.delete(b.id);
    }
    for (const id of old.keys())
      changes.push({ id: boardKey(id), content: null });
  }
  // When trash expires, remove files with no remaining owner in this transaction.
  if (
    prev &&
    (prev.tasks.length > d.tasks.length || prev.notes.length > d.notes.length)
  ) {
    const kept = refs(d);
    for (const id of refs(prev))
      if (!kept.has(id)) changes.push({ id, content: null });
  }
  return changes;
}
let persisted: Data | undefined;
let wanted: Data | undefined;
let queue: Promise<void> = Promise.resolve();
export async function start() {
  const data = initial();
  await Promise.all(
    Object.keys(data).map(async (k) => {
      const text = await load(root + k);
      if (text) Object.assign(data, { [k]: JSON.parse(text) });
    }),
  );
  for (const b of data.boards) {
    const scene = await load(boardKey(b.id));
    if (scene == null) throw Error("无法读取白板");
    b.scene = JSON.parse(scene);
  }
  data.settings.menuBar ??= false;
  data.settings.trashDays ??= defaultTrashDays;
  data.settings.language ??= "system";
  data.settings.font ??= "hand";
  data.settings.ai ??= aiDefaults();
  const files = refs(data);
  const changes: Change[] = (await index())
    .filter((k) => k.startsWith("file:") && !files.has(k))
    .map((id) => ({ id, content: null }));
  if (migrateLegacyTasks(data.tasks))
    changes.push({ id: root + "tasks", content: JSON.stringify(data.tasks) });
  if (migrateShopping(data))
    changes.push(
      { id: root + "items", content: "[]" },
      { id: root + "notes", content: JSON.stringify(data.notes) },
    );
  await write(changes);
  persisted = data;
  wanted = data;
  return data;
}
// Runtime routes and clamped permissions must never replace the device settings.
export const runtimeAI = Symbol("runtimeAI");
export function persist(data: Data) {
  const ai = data.settings.ai;
  if (
    runtimeAI in ai ||
    ai.providers.some(
      (p) => p.id.startsWith("server:") || p.serverRevision !== undefined,
    )
  )
    return Promise.reject(Error("Cannot persist runtime AI settings"));
  wanted = data;
  queue = queue
    .catch(() => {})
    .then(async () => {
      const next = wanted!;
      if (next === persisted) return;
      const changes = diff(persisted, next);
      const added: Attachment[] = [];
      if (persisted?.tasks !== next.tasks) {
        for (const task of next.tasks)
          for (const file of task.files) {
            const content = stagedFiles.get(file);
            if (content !== undefined) {
              changes.push({ id: "file:" + file.id, content });
              added.push(file);
            }
          }
      }
      await write(changes);
      added.forEach((file) => stagedFiles.delete(file));
      persisted = next;
    });
  return queue;
}
export async function flushPendingWrites() {
  do {
    if (!wanted) throw Error("数据尚未就绪");
    await persist(wanted);
  } while (persisted !== wanted);
}
// A sync runs against an immutable UI snapshot. Never persist that snapshot
// over edits made while a request or a save dialog was in flight.
export function checkSnapshot(data: Data) {
  if (wanted !== data) throw Error("Data changed during sync. Retry.");
}
export async function backupBeforeSync(data: Data, signal?: AbortSignal) {
  checkSnapshot(data);
  if (!(await backup(data, signal))) throw Error("Backup cancelled");
  checkSnapshot(data);
}
export async function backup(data: Data, signal?: AbortSignal) {
  await persist(data);
  const files: Record<string, string> = {};
  for (const id of refs(data)) {
    if (signal?.aborted) throw Error("Sync interrupted");
    const content = await load(id);
    if (content == null) throw Error("附件丢失");
    files[id] = content;
  }
  return download(
    "Nook-" + localDay(Date.now()) + ".json",
    new Blob(
      [
        JSON.stringify({
          version: backupVersion,
          data,
          files,
          chats: await withChatLock(chats, signal),
        }),
      ],
      {
        type: "application/json",
      },
    ),
    signal,
  );
}
export async function restore(data: Data) {
  const text = native
    ? await invoke<string | null>("pick_backup")
    : await pick();
  if (!text) return;
  const { parseBackup } = await import("./validate");
  const next = parseBackup(text);
  if (
    !(native
      ? await invoke<boolean>("confirm_restore")
      : confirm(t("用备份替换当前数据？")))
  )
    return;
  if (wanted && wanted !== data) throw Error("数据已更改，请重试");
  await persist(data);
  next.data.settings.launch = data.settings.launch;
  next.data.settings.menuBar = data.settings.menuBar;
  next.data.settings.language = data.settings.language;
  const changes = diff(undefined, next.data);
  for (const [id, content] of Object.entries({ ...next.files, ...next.chats }))
    changes.push({ id, content });
  await withChatLock(async () => {
    const keep = new Set(changes.map((row) => row.id));
    for (const id of await index())
      if (!keep.has(id)) changes.push({ id, content: null });
    if (wanted !== data) throw Error("数据已更改，请重试");
    await write(changes);
    if (native) await emit("ai-reset").catch(() => {});
    location.reload();
  });
}
function pick() {
  return new Promise<string | undefined>((res, rej) => {
    const el = document.createElement("input");
    el.type = "file";
    el.accept = ".json";
    el.oncancel = () => res(undefined);
    el.onchange = () => el.files?.[0]?.text().then(res, rej);
    el.click();
  });
}
