import { strict as assert } from "node:assert";
import test from "node:test";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import type { Chat } from "../src/ai/types";
const entries = new Map<string, string>();
let exported = "";
let store: typeof import("../src/ai/store");
test.before(async () => {
  Object.assign(globalThis, {
    window: { crypto },
    document: { documentElement: { dataset: {} } },
    isTauri: true,
    cancelAnimationFrame: () => {},
  });
  mockWindows("main");
  mockIPC(
    (cmd, args) => {
      const { id, changes } = args as {
        id: string;
        changes: { id: string; content: string | null }[];
      };
      if (cmd === "load") return entries.get(id) ?? null;
      if (cmd === "store") {
        for (const change of changes) {
          if (change.content === null) entries.delete(change.id);
          else entries.set(change.id, change.content);
        }
        return;
      }
      if (cmd === "index") return [...entries.keys()];
      if (cmd === "save_file") {
        exported = Buffer.from(
          (args as { base64: string }).base64,
          "base64",
        ).toString("utf8");
        return true;
      }
      throw Error(cmd);
    },
    { shouldMockEvents: true },
  );

  store = await import("../src/ai/store");
});
function draft(file: string): Chat {
  const chat = store.fresh();
  chat.msgs.push({
    id: crypto.randomUUID(),
    role: "user",
    at: Date.now(),
    text: "question",
    parts: [],
    files: [{ id: file, name: "sample", size: 1, type: "text/plain" }],
  });
  return chat;
}
test("queued delete keeps attachments, stops streaming and excludes deleted chats from search", async () => {
  const file = crypto.randomUUID();
  const chat = draft(file);
  store.stage(file, "YQ==");
  let stopped = false;
  store.busy.set(chat.id, () => {
    stopped = true;
  });
  await Promise.all([
    store.save(chat),
    store.remove(chat.id),
    store.save(chat),
  ]);
  store.busy.delete(chat.id);
  assert.ok(stopped);
  assert.ok(store.gone(chat.id));
  assert.equal(await store.getChat(chat.id), undefined);
  assert.deepEqual(await store.search("question"), []);
  const [removed] = store.trashedChats();
  assert.equal(removed.id, chat.id);
  assert.equal(entries.get("aifile:" + file), "YQ==");
  assert.equal(entries.get("chat:" + chat.id), JSON.stringify(chat));
  assert.deepEqual(await store.expiredChats(0, Number.MAX_SAFE_INTEGER), []);
  assert.deepEqual(await store.expiredChats(1, removed.deleted + 86399999), []);
  const expired = await store.expiredChats(1, removed.deleted + 86400000);
  assert.deepEqual(expired, [chat.id]);
  await store.restoreChat(chat.id, removed.deleted);
  await store.purgeChats(expired);
  chat.msgs[0].text = "late response";
  await store.save(chat);
  assert.equal((await store.getChat(chat.id))?.msgs[0].text, "question");
  assert.equal(store.trashedChats().length, 0);
  assert.equal(store.gone(chat.id), false);
});
test("shared files remain until the last live or trashed owner releases them", async () => {
  const file = crypto.randomUUID();
  store.stage(file, "YQ==");
  const a = draft(file),
    b = draft(file),
    c = draft(file);
  await Promise.all([a, b, c].map((chat) => store.save(chat)));
  await store.remove(a.id);
  await store.remove(b.id);
  await store.purgeChats([a.id, c.id]);
  assert.ok(!entries.has("chat:" + a.id));
  assert.ok(entries.has("chat:" + c.id));
  assert.ok(entries.has("aifile:" + file));
  c.msgs = [];
  await store.save(c);
  assert.ok(entries.has("aifile:" + file));
  await store.purgeChats([b.id]);
  assert.ok(!entries.has("aifile:" + file));
  await store.save(b);
  assert.ok(!entries.has("chat:" + b.id));
});
test("a stale window cannot recreate a conversation purged in another window", async () => {
  const chat = store.fresh();
  await store.save(chat);
  entries.delete("chat:" + chat.id);
  entries.set(
    "ai:chats",
    JSON.stringify(store.chats().filter((m) => m.id !== chat.id)),
  );
  await store.save(chat);
  assert.ok(store.gone(chat.id));
  assert.ok(!entries.has("chat:" + chat.id));
});
test("a remote delete cancels the local stream and a restore disallows stale saves", async () => {
  const { emit } = await import("@tauri-apps/api/event");
  const { withChatLock } = await import("../src/storage");
  store.sync();
  const chat = store.fresh();
  chat.title = "before";
  await store.save(chat);
  let cancelled = 0;
  store.busy.set(chat.id, () => cancelled++);
  const original = entries.get("ai:chats")!;
  const all = store.chats();
  const row = all.find((m) => m.id === chat.id)!;
  entries.set("ai:chats", JSON.stringify(all.filter((m) => m.id !== chat.id)));
  entries.set("ai:trash", JSON.stringify([{ ...row, deleted: Date.now() }]));
  await emit("ai-sync", { from: "ask", ids: [chat.id], removed: true });
  await withChatLock(async () => {});
  assert.equal(cancelled, 1);
  assert.equal(store.gone(chat.id), true);
  entries.set("ai:chats", original);
  entries.set("ai:trash", "[]");
  await emit("ai-sync", { from: "ask", ids: [chat.id], removed: false });
  await withChatLock(async () => {});
  store.busy.delete(chat.id);
  assert.equal(store.gone(chat.id), false);
  chat.title = "after";
  await store.save(chat);
  assert.equal((await store.getChat(chat.id))?.title, "before");
});
test("backup includes the trash index, conversation and file after pending writes", async () => {
  Object.assign(globalThis, {
    FileReader: class {
      result = "";
      onload?: () => void;
      async readAsDataURL(blob: Blob) {
        this.result =
          "data:application/json;base64," +
          Buffer.from(await blob.arrayBuffer()).toString("base64");
        this.onload?.();
      }
    },
  });
  const { backup, start } = await import("../src/storage");
  const data = await start();
  const file = crypto.randomUUID();
  const chat = draft(file);
  store.stage(file, "YQ==");
  await Promise.all([store.save(chat), store.remove(chat.id), backup(data)]);
  const { chats, version } = JSON.parse(exported);
  assert.equal(version, 2);
  const { parseBackup } = await import("../src/validate");
  assert.deepEqual(parseBackup(exported).data, data);
  assert.equal(JSON.parse(chats["ai:trash"])[0].id, chat.id);
  assert.equal(chats["chat:" + chat.id], JSON.stringify(chat));
  assert.equal(chats["aifile:" + file], "YQ==");
  assert.ok(!chats["ai:chats"].includes(chat.id));
});

test("desktop startup persists the migration before edits and respects trash retention", async () => {
  const { task } = await import("../src/model");
  const { start, persist } = await import("../src/storage");
  const { maintain } = await import("../src/logic");
  const file = {
    id: crypto.randomUUID(),
    name: "memo",
    type: "text/plain",
    size: 1,
  };
  const open = { ...task("Read", "life"), due: Date.now(), files: [file] };
  const completed = {
    ...task("Read", "life", "done"),
    due: open.due,
    files: [file],
  };
  const legacy = [open, completed].map((row, occurrence) => ({
    ...row,
    occurrence,
    seriesId: open.id,
    seriesAnchor: open.due,
    seriesStart: 0,
    recurrence: { freq: "daily", interval: 1 },
    seriesTail: occurrence === 1,
  }));
  entries.set("nook:tasks", JSON.stringify(legacy));
  entries.set(
    "nook:items",
    JSON.stringify([
      { id: crypto.randomUUID(), name: "Staples", created: 10, bought: 12 },
    ]),
  );
  entries.set("file:" + file.id, "YQ==");
  const first = await start();
  const deleted = first.tasks[0].deleted!;
  assert.ok(deleted);
  assert.deepEqual(JSON.parse(entries.get("nook:tasks")!), [
    { ...open, deleted },
    completed,
  ]);
  const again = await start();
  assert.deepEqual(again.tasks, first.tasks);
  assert.deepEqual(again.notes, first.notes);
  assert.equal(again.notes[0].body, "- [x] Staples");
  assert.equal(entries.get("nook:items"), "[]");
  const next = structuredClone(again);
  next.settings.trashDays = 1;
  maintain(next, deleted + 86399999);
  assert.equal(next.tasks.length, 2);
  maintain(next, deleted + 86400000);
  assert.deepEqual(next.tasks, [completed]);
  await persist(next);
  assert.equal(entries.get("file:" + file.id), "YQ==");
});
