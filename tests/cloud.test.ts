import { test } from "node:test";
import assert from "node:assert/strict";
import { initial, uid, note, type Data } from "../src/model";

test("native pairing, offline merge, conflicts and private chat opt-in", async () => {
  // Exercise the real storage queue and backup with a simulated Tauri window.
  const db = new Map<string, string>(),
    settings = new Map<string, string>();
  const origin = "https://nook.example";
  const device = {
    id: uid(),
    role: "write",
    workspace: "one",
    name: "Desktop",
    temporary: false,
    expires: 123,
    todayEnabled: false,
  };
  type Row = { kind: string; id: string; value: any; rev: number };
  const server = new Map<string, Row>();
  let cursor = 0,
    backups = 0,
    offline = false,
    collision = false,
    accept = true;
  const calls: string[] = [],
    pushed: Row[] = [];
  const put = (kind: string, id: string, value: any) =>
    server.set(kind + ":" + id, { kind, id, value, rev: ++cursor });
  Object.assign(globalThis, {
    // On macOS the native storage module marks the root during import.
    document: { documentElement: { dataset: {} } },
    isTauri: true,
    localStorage: {
      setItem: (k: string, v: string) => settings.set(k, v),
      removeItem: (k: string) => settings.delete(k),
      getItem: (k: string) => settings.get(k),
    },
    FileReader: class {
      result = "";
      onload!: () => void;
      async readAsDataURL(blob: Blob) {
        this.result =
          "data:," + Buffer.from(await blob.arrayBuffer()).toString("base64");
        this.onload();
      }
    },
    window: {
      __TAURI_INTERNALS__: {
        invoke: async (cmd: string, args: any) => {
          if (cmd === "load") return db.get(args.id);
          if (cmd === "index") return [...db.keys()];
          if (cmd === "store") {
            for (const c of args.changes)
              if (c.content === null) db.delete(c.id);
              else db.set(c.id, c.content);
            return;
          }
          if (cmd === "save_file") {
            const backup = JSON.parse(
              Buffer.from(args.base64, "base64").toString(),
            );
            assert.ok(backup.data.settings);
            backups++;
            return accept;
          }
          if (cmd === "plugin:event|emit") return;
          assert.equal(cmd, "cloud_request");
          if (offline) throw Error("offline");
          const { path, body } = args;
          calls.push(path);
          const reply = (data: any, status = 200) => ({ data, status, origin });
          if (path === "/pair/start") {
            assert.equal(args.host, origin);
            assert.equal(body.invite, "ticket");
            return reply({
              id: device.id,
              secret: "temporary",
              code: "12345678",
              expires: 123,
            });
          }
          if (path === "/pair/claim") return reply(device);
          if (path === "/session") return reply(device);
          if (path === "/logout") return reply({});
          assert.equal(args.host, origin);
          assert.equal(args.device, device.id);
          if (path.startsWith("/sync?")) {
            const since = Number(
              new URL(path, origin).searchParams.get("since"),
            );
            return reply({
              workspace: "one",
              cursor,
              records: [...server.values()].filter(
                (r) =>
                  r.rev > since &&
                  (r.kind !== "chats" ||
                    new URL(path, origin).searchParams.get("chats") === "1"),
              ),
            });
          }
          assert.equal(path, "/sync");
          assert.equal(body.workspace, "one");
          if (collision) {
            collision = false;
            const row = body.changes[0];
            put(row.kind, row.id, { ...row.value, body: "concurrent" });
            return reply(null, 409);
          }
          for (const row of body.changes) {
            assert.equal(
              row.base,
              server.get(row.kind + ":" + row.id)?.rev ?? 0,
            );
            pushed.push(row);
            put(row.kind, row.id, row.value);
          }
          return reply({ cursor });
        },
      },
    },
  });
  const cloud = await import("../src/cloud");
  const storage = await import("../src/storage");
  await assert.rejects(cloud.connect("http://localhost", "A"));
  await assert.rejects(cloud.connect("https://u:p@nook.example", "A"));
  const pair = await cloud.connect(origin + "/#invite=ticket", "A");
  await assert.rejects(cloud.claim("other.example", pair));
  assert.ok(await cloud.claim("nook.example", pair));
  assert.ok(cloud.connected());
  assert.ok(!JSON.stringify([...settings]).includes(pair.secret));
  const local = note("offline"),
    remote = note("remote");
  const chat = {
    id: uid(),
    title: "private",
    updated: 5,
    created: 4,
    msgs: [],
  };
  db.set(
    "ai:chats",
    JSON.stringify([{ id: chat.id, title: chat.title, updated: 5 }]),
  );
  db.set("chat:" + chat.id, JSON.stringify(chat));
  put("notes", remote.id, remote);
  let data = { ...initial(), notes: [local] };
  const apply = (next: Data) => {
    data = next;
    return storage.persist(next);
  };
  await apply(data);
  assert.equal((await cloud.sync(data, apply)).preview?.local, 1);
  assert.equal(backups, 0);
  assert.equal(pushed.length, 0);
  accept = false;
  await assert.rejects(cloud.sync(data, apply, { confirm: true }), /cancelled/);
  assert.equal(pushed.length, 0);
  accept = true;
  await cloud.sync(data, apply, { confirm: true });
  assert.equal(data.notes.length, 2);
  assert.deepEqual(
    pushed.map((r) => r.kind),
    ["notes"],
  );
  assert.deepEqual(calls.slice(-2), ["/sync", "/sync?since=0&meetings=1"]);
  assert.equal(backups, 2);
  offline = true;
  await apply({
    ...data,
    notes: data.notes.map((n) =>
      n.id === local.id ? { ...n, body: "edited" } : n,
    ),
  });
  await assert.rejects(cloud.sync(data, apply), /offline/);
  assert.ok(cloud.connected());
  offline = false;
  collision = true;
  assert.equal((await cloud.sync(data, apply)).conflicts, 1);
  assert.deepEqual(data.notes.map((n) => n.body).sort(), [
    "concurrent",
    "edited",
    "remote",
  ]);
  await cloud.sync(data, apply);
  assert.equal(pushed.length, 2);
  const f = { id: uid(), size: 1, type: "text/plain", name: "sample" };
  put("files", f.id, { id: f.id, content: "YQ==" });
  await cloud.sync(data, apply);
  await cloud.sync(data, apply);
  assert.equal(pushed.length, 2);
  put("notes", remote.id, { ...remote, files: [f] });
  const saved = db.get("cloud:sync");
  await assert.rejects(
    cloud.sync(data, () => {
      throw Error("overlap");
    }),
    /overlap/,
  );
  assert.equal(db.get("cloud:sync"), saved);
  await cloud.sync(data, apply);
  assert.equal(await storage.getFile(f), "YQ==");
  await apply({ ...data, notes: data.notes.filter((n) => n.id !== remote.id) });
  assert.ok(!db.has("file:" + f.id));
  put("notes", remote.id, { ...remote, body: "newer", files: [f] });
  assert.ok((await cloud.sync(data, apply)).conflicts > 0);
  assert.equal(await storage.getFile(f), "YQ==");
  assert.equal(pushed.length, 2);
  await cloud.sync(data, apply, { chats: true });
  await cloud.sync(data, apply, { chats: true });
  assert.equal(pushed.filter((r) => r.kind === "chats").length, 1);
  put("chats", chat.id, {
    id: chat.id,
    content: JSON.stringify({ ...chat, title: "changed" }),
  });
  await cloud.sync(data, apply);
  assert.equal(JSON.parse(db.get("chat:" + chat.id)!).title, "private");
  await cloud.sync(data, apply, { chats: true });
  assert.equal(JSON.parse(db.get("chat:" + chat.id)!).title, "changed");
  await cloud.sync(data, apply, { chats: true });
  assert.equal(pushed.filter((r) => r.kind === "chats").length, 1);
  put("notes", remote.id, null);
  put("files", f.id, null);
  await cloud.sync(data, apply);
  assert.ok(!data.notes.some((n) => n.id === remote.id));
  assert.ok(!db.has("file:" + f.id));
  device.role = "read";
  await apply({ ...data, notes: [...data.notes, note("only here")] });
  const count = pushed.length;
  await cloud.sync(data, apply);
  assert.equal(pushed.length, count);
  device.workspace = "different";
  await assert.rejects(cloud.sync(data, apply), /workspace/);
  await cloud.disconnect();
  assert.ok(!cloud.connected());
});
