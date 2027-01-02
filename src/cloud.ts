import { invoke } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import { z } from "zod";
import { backupVersion, uid, type Data } from "./model";
import { pick } from "./i18n";
import {
  native,
  readEntry,
  writeEntries,
  getFile,
  flushPendingWrites,
  checkSnapshot,
  backupBeforeSync,
  chatSnapshot,
  withChatLock,
} from "./storage";

export type Session = {
  id: string;
  name: string;
  role: "admin" | "write" | "read";
  temporary: boolean;
  workspace: string;
  expires: number;
  todayEnabled: boolean;
};
type Request = { id: string; secret: string; code: string; expires: number };
type Reply<T> = { status: number; origin: string; data: T };
const marker = "nook.cloud.linked";
let link: { host: string; device: string } | undefined;
let pending: { host: string; id: string; secret: string } | undefined;
let syncing = false;
export function connected(): boolean {
  return native && (!!link || localStorage.getItem(marker) === "1");
}
// Keep the identity stable across routine session checks. Cached AI routes
// belong to one pairing and must expire even when logout is followed by re-pairing.
export function cloudLink(): Readonly<typeof link> {
  return link;
}
function remember(next?: typeof link) {
  if (link && next?.host === link.host && next.device === link.device) return;
  link = next;
  if (next) localStorage.setItem(marker, "1");
  else localStorage.removeItem(marker);
}

function checkAbort(signal?: AbortSignal) {
  if (signal?.aborted) throw Error("Sync interrupted");
}
// A native read or save dialog can outlive its webview callback. A late
// result must never resume the caller or start a second upload.
async function waitFor<T>(
  work: Promise<T>,
  signal?: AbortSignal,
  timeout = 60000,
) {
  let stop: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const interrupted = new Promise<never>((_, reject) => {
    stop = () => reject(Error("Sync interrupted"));
    if (signal?.aborted) return stop();
    signal?.addEventListener("abort", stop, { once: true });
    if (timeout)
      timer = setTimeout(
        () =>
          reject(
            Error(signal ? "Sync interrupted" : "Sync local write failed"),
          ),
        timeout,
      );
  });
  try {
    return await Promise.race([work, interrupted]);
  } finally {
    if (stop) signal?.removeEventListener("abort", stop);
    clearTimeout(timer);
  }
}
async function request<T>(
  path: string,
  body?: object,
  host = link?.host,
  signal?: AbortSignal,
): Promise<Reply<T>> {
  if (!native) throw Error("Desktop only");
  checkAbort(signal);
  const requestId = signal ? uid() : undefined;
  let stop: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const reply = invoke<Reply<T>>("cloud_request", {
      path,
      body,
      host,
      device: link?.device,
      requestId,
    });
    if (!signal) return await reply;
    // The IPC promise may never settle, even after aborting the HTTP task.
    const interrupted = new Promise<never>((_, reject) => {
      const cancel = (message: string) => {
        reject(Error(message));
        void invoke("cloud_cancel", { requestId }).catch(() => {});
      };
      stop = () => cancel("Sync interrupted");
      if (signal.aborted) return stop();
      signal.addEventListener("abort", stop, { once: true });
      timer = setTimeout(
        () => cancel("Sync timeout"),
        path === "/today" ? 185000 : 65000,
      );
    });
    const value = await Promise.race([reply, interrupted]);
    checkAbort(signal);
    return value;
  } catch (e) {
    throw e instanceof Error ? e : Error(String(e));
  } finally {
    if (stop) signal?.removeEventListener("abort", stop);
    clearTimeout(timer);
  }
}
class HttpError extends Error {
  constructor(readonly status: number) {
    super("HTTP " + status);
  }
}
function result<T>(reply: Reply<T>): T {
  if (reply.status < 200 || reply.status >= 300)
    throw new HttpError(reply.status);
  return reply.data;
}
function server(raw: string) {
  const text = raw.trim();
  const invalid = Error("Use an HTTPS origin");
  if (!text || /[\s\\@?]/.test(text)) throw invalid;
  const full = text.includes("://") ? text : "https://" + text;
  if (!/^https:\/\/[^/#]+\/?(?:#invite=[^#&]+)?$/i.test(full)) throw invalid;
  const url = new URL(full);
  return {
    host: url.origin,
    invite: new URLSearchParams(url.hash.slice(1)).get("invite") ?? undefined,
  };
}
export async function connect(url: string, name: string): Promise<Request> {
  if (connected() || syncing) throw Error("Already linked");
  pending = undefined;
  const { host, invite } = server(url);
  const value = result(
    await request<Request>("/pair/start", { name, invite }, host),
  );
  pending = { host, id: value.id, secret: value.secret };
  return value;
}
export async function claim(
  url: string,
  req: Pick<Request, "id" | "secret">,
): Promise<boolean> {
  const { host } = server(url);
  if (
    !pending ||
    pending.host !== host ||
    pending.id !== req.id ||
    pending.secret !== req.secret
  )
    throw Error("Pairing request changed");
  const value = result(
    await request<{ pending?: boolean; id: string }>(
      "/pair/claim",
      { id: req.id, secret: req.secret },
      host,
    ),
  );
  if (value.pending) return false;
  pending = undefined;
  remember({ host, device: value.id });
  return true;
}
export async function disconnect(): Promise<void> {
  pending = undefined;
  const reply = await request("/logout", {});
  if (reply.status !== 401) result(reply);
  remember();
}
export async function session(signal?: AbortSignal): Promise<Session | null> {
  if (!native) return null;
  const reply = await request<Session>(
    "/session",
    undefined,
    undefined,
    signal,
  );
  if (reply.status === 401) {
    remember();
    return null;
  }
  const info = result(reply);
  if (
    !["admin", "write", "read"].includes(info.role) ||
    !info.workspace ||
    !info.id
  )
    throw Error("Invalid session");
  remember({ host: reply.origin, device: info.id });
  return info;
}
export async function api<T = any>(
  path: string,
  body?: object,
  signal?: AbortSignal,
): Promise<T> {
  if (path === "/logout") {
    await disconnect();
    return { ok: true } as T;
  }
  if (path.startsWith("/pair/") && path !== "/pair/invite")
    throw Error("Use pairing");
  if (!link && !(await session(signal))) throw new HttpError(401);
  const pairing = link;
  const reply = await request<T>(path, body, undefined, signal).catch((e) => {
    // Quick Ask can outlive a change of pairing in the main window. Fail
    // this request and resolve a new session on the next explicit attempt.
    if (
      path === "/ai" &&
      pairing === link &&
      e.message === "Nook workspace changed"
    )
      link = undefined;
    throw e;
  });
  if (path === "/ai" && pairing !== link) throw Error("Nook workspace changed");
  if (reply.status === 401) remember();
  return result(reply);
}

const modules = [
  "daily",
  "tasks",
  "notes",
  "boards",
  "schedule",
  "loans",
  "items",
  "meetings",
] as const;
type Kind = (typeof modules)[number] | "files" | "chats";
type Value =
  Data[(typeof modules)[number]][number] | { id: string; content: string };
type Row = { kind: Kind; id: string; value: Value | null };
type Remote = Row & { rev: number };
type Page = { workspace: string; cursor: number; records: Remote[] };
type Mark = { rev: number; hash: string | null; detached?: boolean };
type State = {
  host: string;
  workspace: string;
  device: string;
  cursor: number;
  chats: boolean;
  meetings?: boolean;
  marks: Record<string, Mark>;
};
const stateKey = "cloud:sync";
const key = (r: Pick<Row, "kind" | "id">) => r.kind + ":" + r.id;
const invalid = () => Error("Invalid sync data");
const uuid = z.uuid();
const bytes = new TextEncoder();
async function hash(value: Value | null, kind: Kind) {
  if (!value) return null;
  const input =
    kind === "chats" && "content" in value
      ? { id: value.id, content: JSON.parse(value.content) }
      : value;
  // JSON object member order can differ across native and web clients.
  const serial = JSON.stringify(input, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v,
  );
  const digest = await crypto.subtle.digest("SHA-256", bytes.encode(serial));
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
function files(data: Data) {
  return new Map(
    [...data.tasks, ...data.notes].flatMap((row) =>
      row.files.map((f) => [f.id, f] as const),
    ),
  );
}

// Each conversation is an independent record. Keep its own attachments
// inside the opt-in payload so ordinary file sync cannot publish them.
const chatSchema = z
  .object({
    id: uuid,
    title: z.string(),
    updated: z.int(),
    created: z.int(),
    msgs: z.array(
      z
        .object({
          text: z.string(),
          parts: z.array(z.object({ type: z.string() }).loose()),
          role: z.enum(["user", "assistant"]),
          files: z
            .array(z.object({ id: uuid, size: z.int().nonnegative() }).loose())
            .optional(),
        })
        .loose(),
    ),
  })
  .loose();
const conversation = chatSchema.extend({
  deleted: z.int().optional(),
  attachments: z.record(uuid, z.string()).optional(),
});
type Entries = Record<string, string>;
function packChats(entries: Entries) {
  const values: Value[] = [];
  for (const list of ["ai:chats", "ai:trash"]) {
    for (const meta of JSON.parse(entries[list] ?? "[]")) {
      const chat = chatSchema.parse(JSON.parse(entries["chat:" + meta.id]));
      if (chat.id !== meta.id) throw invalid();
      const files: Entries = {};
      for (const msg of chat.msgs)
        for (const f of msg.files ?? []) {
          const content = entries["aifile:" + f.id];
          if (content == null) throw invalid();
          files[f.id] = content;
        }
      values.push({
        id: chat.id,
        content: JSON.stringify({
          ...chat,
          deleted: meta.deleted,
          attachments: Object.keys(files).length ? files : undefined,
        }),
      });
    }
  }
  return values;
}
function unpackChats(rows: Value[], previous: Entries) {
  const entries: Entries = {};
  const active = [],
    trash = [];
  for (const row of rows) {
    if (!("content" in row)) throw invalid();
    const {
      attachments: files = {},
      deleted,
      ...chat
    } = conversation.parse(JSON.parse(row.content));
    if (chat.id !== row.id) throw invalid();
    const { id, title, updated } = chat;
    const meta = { id, title, updated };
    if (deleted === undefined) active.push(meta);
    else trash.push({ ...meta, deleted });
    entries["chat:" + id] = JSON.stringify(chat);
    for (const msg of chat.msgs)
      for (const f of msg.files ?? []) {
        const data = files[f.id],
          k = "aifile:" + f.id;
        if (
          typeof data !== "string" ||
          atob(data).length !== f.size ||
          (entries[k] != null && entries[k] !== data)
        )
          throw invalid();
        entries[k] = data;
      }
  }
  active.sort((a, b) => b.updated - a.updated);
  trash.sort((a, b) => b.deleted - a.deleted);
  entries["ai:chats"] = JSON.stringify(active);
  entries["ai:trash"] = JSON.stringify(trash);
  return [...new Set([...Object.keys(previous), ...Object.keys(entries)])]
    .filter((id) => previous[id] !== entries[id])
    .map((id) => ({ id, content: entries[id] ?? null }));
}

function copy(value: Value): Value {
  const id = uid(),
    prefix = pick("冲突副本 · ", "Conflict copy · ");
  if ("content" in value) {
    const envelope = conversation.parse(JSON.parse(value.content));
    Object.assign(envelope, {
      id,
      named: true,
      title: prefix + envelope.title,
    });
    return { id, content: JSON.stringify(envelope) };
  }
  if ("name" in value) return { ...value, id, name: prefix + value.name };
  return { ...value, id, title: prefix + (value.title ?? "") };
}

async function snapshot(data: Data, chats: Entries, signal?: AbortSignal) {
  const local = new Map<string, Row>();
  function add(kind: Kind, value: Value) {
    const row = { kind, id: value.id, value };
    if (local.has(key(row))) throw invalid();
    local.set(key(row), row);
  }
  for (const kind of modules) for (const row of data[kind]) add(kind, row);
  for (const [id, f] of files(data)) {
    checkAbort(signal);
    add("files", { id, content: await getFile(f) });
  }
  for (const row of packChats(chats)) add("chats", row);
  return local;
}

async function merge(
  local: Map<string, Row>,
  state: State,
  page: Page,
  includeChats: boolean,
  signal?: AbortSignal,
  verified?: (done: number, total: number) => void,
) {
  if (
    page.workspace !== state.workspace ||
    !Number.isSafeInteger(page.cursor) ||
    page.cursor < state.cursor
  )
    throw Error("Nook workspace or cursor changed");
  const rows = new Map(local);
  const marks = { ...state.marks };
  const incoming = new Set<string>();
  let conflicts = 0,
    matches = 0,
    remote = 0,
    chatChanged = false;
  for (const row of page.records) {
    checkAbort(signal);
    const { kind, id, rev, value } = row;
    if (kind === "chats" && !includeChats) continue;
    const k = key(row);
    if (
      ![...modules, "files", "chats"].includes(kind) ||
      !uuid.safeParse(id).success ||
      (value !== null && value?.id !== id) ||
      !Number.isSafeInteger(rev) ||
      rev < 1 ||
      rev > page.cursor ||
      incoming.has(k) ||
      rev < (marks[k]?.rev ?? 0)
    )
      throw invalid();
    if (
      value &&
      (kind === "files" || kind === "chats") &&
      (!("content" in value) || typeof value.content !== "string")
    )
      throw invalid();
    incoming.add(k);
    if (incoming.size === 1 || incoming.size % 16 === 0)
      verified?.(incoming.size - 1, page.records.length);
    if (value) remote++;
    const known = marks[k];
    const prior = known?.hash ?? null;
    const next = await hash(value, kind);
    if (marks[k]?.rev === rev && prior !== next) throw invalid();
    marks[k] = { rev, hash: next };
    const existing = local.get(k)?.value ?? null;
    const mine = await hash(existing, kind);
    if (existing && mine === next) matches++;
    if (mine === next || (known && prior === next && kind !== "files"))
      continue;
    if (kind === "files" && existing && value) {
      // Attachment UUIDs are immutable. Never substitute bytes under a live reference.
      throw Error("Attachment ID collision");
    }
    if (mine !== prior) {
      conflicts++;
      if (existing && kind !== "files") {
        const duplicate = copy(existing);
        rows.set(key({ kind, id: duplicate.id }), {
          kind,
          id: duplicate.id,
          value: duplicate,
        });
      }
    }
    if (kind === "chats") chatChanged = true;
    if (value) rows.set(k, row);
    else rows.delete(k);
  }
  if (incoming.size) verified?.(incoming.size, page.records.length);
  return { rows, marks, incoming, conflicts, remote, chatChanged, matches };
}
type Merge = Awaited<ReturnType<typeof merge>>;
class MissingAttachment extends Error {}
function group(rows: Map<string, Row>, kind: Kind) {
  return [...rows.values()].filter((r) => r.kind === kind).map((r) => r.value!);
}
async function materialize(data: Data, plan: Merge, local: Map<string, Row>) {
  const next = {
    ...data,
    ...Object.fromEntries(
      modules.map((kind) => [kind, group(plan.rows, kind)]),
    ),
  } as Data;
  const attachments: Entries = {};
  const added = [];
  const referenced = files(next);
  const cache = [];
  // In a multi-batch upload, bytes can arrive before the owning note.
  // Never turn a still-unreferenced remote file into an outgoing deletion.
  for (const [k, mark] of Object.entries(plan.marks)) {
    if (!k.startsWith("files:")) continue;
    const id = k.slice(6);
    const slot = "cloud:file:" + id;
    if (plan.incoming.has(k)) {
      const value = plan.rows.get(k)?.value;
      mark.detached = !!value && !referenced.has(id);
      cache.push({
        id: slot,
        content:
          mark.detached && value && "content" in value ? value.content : null,
      });
    } else if (mark.detached && referenced.has(id)) {
      const content = await readEntry(slot);
      if (content == null) throw new MissingAttachment("Missing attachment");
      plan.rows.set(k, { kind: "files", id, value: { id, content } });
      plan.marks[k] = { ...mark, detached: false };
      cache.push({ id: slot, content: null });
    }
  }
  for (const [id] of referenced) {
    const k = "files:" + id;
    // An edit/delete conflict can keep an old file alive in a conflict copy.
    const file = (plan.rows.get(k) ?? local.get(k))?.value;
    if (!file || !("content" in file))
      throw new MissingAttachment("Missing attachment");
    attachments["file:" + id] = file.content;
    if (!local.has(k)) added.push({ id: "file:" + id, content: file.content });
  }
  // Reuse the backup validator for UUIDs, relations, calendars, boards,
  // and attachment sizes. Its legacy migration runs on a disposable copy.
  const { parseBackup } = await import("./validate");
  try {
    parseBackup(
      JSON.stringify({
        version: backupVersion,
        data: next,
        files: attachments,
      }),
    );
  } catch {
    throw invalid();
  }
  return { next, added, cache };
}

async function outgoing(
  local: Map<string, Row>,
  plan: Merge,
  chats: boolean,
  signal?: AbortSignal,
) {
  const changes = [];
  for (const k of new Set([...local.keys(), ...Object.keys(plan.marks)])) {
    checkAbort(signal);
    const [kind, id] = k.split(":") as [Kind, string];
    if ((kind === "chats" && !chats) || plan.incoming.has(k)) continue;
    const value = local.get(k)?.value ?? null;
    const mark = plan.marks[k];
    if (kind === "files" && !value && (mark?.detached || plan.rows.has(k)))
      continue;
    if ((await hash(value, kind)) !== (mark?.hash ?? null))
      changes.push({ kind, id, base: mark?.rev ?? 0, value });
  }
  // Upload bytes before their owners and remove them last across batches.
  const order = (r: Row) => (r.kind === "files" ? (r.value ? 0 : 2) : 1);
  return changes.sort((a, b) => order(a) - order(b));
}
function batches(changes: Awaited<ReturnType<typeof outgoing>>) {
  const limit = 32 * 1024 * 1024 - 4096;
  const result = [];
  let batch: typeof changes = [],
    size = 0;
  for (const row of changes) {
    const length = bytes.encode(JSON.stringify(row)).byteLength + 1;
    if (length > limit) throw Error("Record exceeds 32 MiB");
    if (size + length > limit) {
      result.push(batch);
      batch = [];
      size = 0;
    }
    batch.push(row);
    size += length;
  }
  if (batch.length) result.push(batch);
  return result;
}
export type SyncProgress = {
  stage:
    | "checking"
    | "preparing"
    | "downloading"
    | "backup"
    | "uploading"
    | "verifying"
    | "applying"
    | "today";
  done?: number;
  total?: number;
};
type Options = {
  confirm?: boolean;
  chats?: boolean;
  signal?: AbortSignal;
  onProgress?: (progress: SyncProgress) => void;
  expected?: { local: number; remote: number; conflicts: number };
  session?: Session;
};
type SyncResult = {
  preview?: { local: number; remote: number; conflicts: number };
  conflicts: number;
  at: number;
};
export async function sync(
  data: Data,
  apply: (next: Data) => void,
  options: Options = {},
): Promise<SyncResult> {
  if (syncing) throw Error("Sync in progress");
  syncing = true;
  try {
    const { signal } = options;
    const report = (
      stage: SyncProgress["stage"],
      done?: number,
      total?: number,
    ) => {
      checkAbort(signal);
      options.onProgress?.({ stage, done, total });
      checkAbort(signal);
    };
    report("checking");
    const info = options.session ?? (await session(signal));
    if (!info || !link) throw new HttpError(401);
    if (info.id !== link.device) throw Error("Device changed");
    const { host, device } = link;
    const { workspace } = info;
    const check = () => {
      checkAbort(signal);
      if (link?.host !== host || link.device !== device)
        throw Error("Device changed");
    };
    const chats = !!options.chats;
    const saved: State | null = JSON.parse(
      (await waitFor(readEntry(stateKey), signal)) ?? "null",
    );
    if (
      saved?.device === device &&
      (saved.host !== host || saved.workspace !== workspace)
    )
      throw Error("Nook workspace changed");
    const first =
      !saved ||
      saved.device !== device ||
      saved.host !== host ||
      saved.workspace !== workspace;
    const state: State = first
      ? { host, workspace, device, cursor: 0, chats, marks: {} }
      : saved;
    // Re-enable conversations by replaying the current rows, retaining the
    // previous chat baseline so offline edits can still be distinguished.
    let since = !state.meetings || (chats && !state.chats) ? 0 : state.cursor;
    const pull = async () => {
      check();
      return api<Page>(
        "/sync?since=" + since + (chats ? "&chats=1" : "") + "&meetings=1",
        undefined,
        signal,
      );
    };
    report("preparing");
    await waitFor(flushPendingWrites(), signal);
    check();
    checkSnapshot(data);
    const before = chats
      ? await waitFor(withChatLock(chatSnapshot), signal)
      : {};
    const local = await waitFor(snapshot(data, before, signal), signal);
    report("downloading");
    let page = await pull();
    const verify = () =>
      waitFor(
        merge(local, state, page, chats, signal, (done, total) =>
          report("verifying", done, total),
        ),
        signal,
      );
    let plan = await verify();
    check();
    const commit = async (changes: Parameters<typeof writeEntries>[0] = []) => {
      const next: State = {
        host,
        device,
        workspace,
        cursor: page.cursor,
        meetings: true,
        chats,
        marks: plan.marks,
      };
      const content = JSON.stringify(next);
      try {
        await waitFor(writeEntries([...changes, { id: stateKey, content }]));
      } catch {
        // The SQLite transaction might have committed even if IPC failed.
        const actual = await waitFor(
          readEntry(stateKey),
          undefined,
          5000,
        ).catch(() => null);
        if (actual !== content) throw Error("Sync marker failed");
      }
    };
    const checkChats = async () => {
      if (
        chats &&
        JSON.stringify(await waitFor(chatSnapshot(), signal)) !==
          JSON.stringify(before)
      )
        throw Error("Conversation changed during sync. Retry.");
    };
    // The server may have committed before the client saved its first
    // cursor. Recover only an exact, nonempty match (including file bytes).
    if (
      first &&
      local.size &&
      plan.matches === local.size &&
      plan.incoming.size === local.size
    ) {
      const recover = async () => {
        await checkChats();
        check();
        checkSnapshot(data);
        report("applying");
        await commit();
      };
      if (chats) await withChatLock(recover, signal);
      else await recover();
      return { conflicts: 0, at: Date.now() };
    }
    if (first && !options.confirm) {
      const { remote, conflicts } = plan;
      return {
        preview: { local: local.size, remote, conflicts },
        conflicts,
        at: 0,
      };
    }
    if (first) {
      const expected = options.expected;
      if (
        expected &&
        (expected.local !== local.size ||
          expected.remote !== plan.remote ||
          expected.conflicts !== plan.conflicts)
      )
        throw Error("Sync confirmation required");
      report("backup");
      await waitFor(backupBeforeSync(data, signal), signal, 0);
      check();
      report("preparing");
    }
    const prepare = async () => {
      try {
        return await waitFor(materialize(data, plan, local), signal);
      } catch (error) {
        // An offline purge can remove a file which a newer server edit
        // still references. Recover the bytes before sending tombstones.
        if (!(error instanceof MissingAttachment) || !since) throw error;
        since = 0;
        page = await pull();
        plan = await verify();
        return waitFor(materialize(data, plan, local), signal);
      }
    };
    let output = await prepare();
    if (info.role !== "read") {
      const rows = await waitFor(outgoing(local, plan, chats, signal), signal);
      const pending = batches(rows);
      let sent = 0;
      let uncertain: Error | undefined;
      for (const changes of pending) {
        check();
        report("uploading", sent, rows.length);
        try {
          await api("/sync", { workspace, changes }, signal);
        } catch (e) {
          check();
          if (e instanceof HttpError && e.status < 500) {
            if (e.status === 409) break;
            throw e;
          }
          // A lost reply does not tell us whether the write committed.
          uncertain = e instanceof Error ? e : Error("Sync interrupted");
          break;
        }
        sent += changes.length;
        report("uploading", sent, rows.length);
      }
      if (pending.length) {
        // A concurrent writer can commit between GET and POST, and a 409
        // rejects the whole batch. Never advance to a POST response cursor.
        report("verifying");
        try {
          page = await pull();
        } catch (error) {
          check();
          if (error instanceof HttpError && error.status < 500) throw error;
          // Only repeat the read, never the POST or the backup dialog.
          page = await pull();
        }
        plan = await verify();
        const missing = (row: (typeof rows)[number]) =>
          !plan.incoming.has(key(row)) || plan.marks[key(row)].rev <= row.base;
        if (uncertain && rows.some(missing)) throw uncertain;
        if (rows.slice(0, sent).some(missing)) throw invalid();
        output = await prepare();
      }
    }
    const finish = async () => {
      await checkChats();
      const updates = plan.chatChanged
        ? unpackChats(group(plan.rows, "chats"), before)
        : [];
      check();
      // Only new immutable files are staged. A cancelled apply cannot remove
      // a live attachment. Startup sweeps any unreferenced staged bytes.
      await waitFor(writeEntries(output.added), signal);
      check();
      report("applying");
      await waitFor(Promise.resolve(apply(output.next)));
      if (link?.host !== host || link.device !== device)
        throw Error("Device changed");
      await commit([...updates, ...output.cache]);
      if (updates.length) {
        const ids = updates
          .filter((r) => r.id.startsWith("chat:"))
          .map((r) => r.id.slice(5));
        void emit("ai-sync", { from: "cloud", ids, removed: false })
          .catch(() => {})
          .then(() => emit("ai-reset"))
          .catch(() => {});
      }
    };
    if (chats) await withChatLock(finish, signal);
    else await finish();
    return { conflicts: plan.conflicts, at: Date.now() };
  } finally {
    syncing = false;
  }
}
