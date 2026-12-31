import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { note, uid, type Data, type Note } from "../src/model";

const marker = "cloud:sync";
type Row = { kind: "notes"; id: string; value: Note; rev: number };

// Only the IPC boundary and browser globals are simulated. Each test opens
// a fresh store through storage.start(), including the real persistence queue.
async function fixture() {
  const origin = "https://sync.example";
  const device = { id: uid(), workspace: uid(), role: "write" };
  const notes = Array.from({ length: 101 }, (_, i) => note("Note " + i));
  const db = new Map([["nook:notes", JSON.stringify(notes)]]);
  const rows: Row[] = [];
  const calls = {
    backups: 0,
    applies: 0,
    posts: 0,
    pulls: [] as number[],
    writes: [] as string[],
    cancelled: [] as string[],
    stages: [] as string[],
    verified: [] as number[],
    failures: [] as string[],
  };
  const fault = {
    loseReply: false,
    failPull: false,
    failOnce: false,
    lostWriteReply: false,
    noCommit: false,
    failMarker: false,
    afterBackup: () => {},
    upload: undefined as undefined | ((requestId: string) => Promise<void>),
  };
  const reply = (data: unknown) => ({ status: 200, origin, data });
  async function invoke(cmd: string, args: any) {
    if (cmd === "index") return [...db.keys()];
    if (cmd === "load") return db.get(args.id) ?? null;
    if (cmd === "store") {
      if (
        fault.failMarker &&
        args.changes.some((c: { id: string }) => c.id === marker)
      ) {
        calls.failures.push("failMarker");
        throw Error("Marker write failed");
      }
      for (const { id, content } of args.changes) {
        calls.writes.push(id);
        if (content === null) db.delete(id);
        else db.set(id, content);
      }
      if (fault.lostWriteReply && db.has(marker))
        throw Error("Lost write reply");
      return;
    }
    if (cmd === "save_file") {
      const backup = JSON.parse(Buffer.from(args.base64, "base64").toString());
      assert.deepEqual(backup.data.notes, notes);
      calls.backups++;
      fault.afterBackup();
      return true;
    }
    if (cmd === "cloud_cancel") {
      calls.cancelled.push(args.requestId);
      return;
    }
    assert.equal(cmd, "cloud_request");
    if (args.path === "/session") return reply(device);
    if (args.path.startsWith("/sync?")) {
      const since = Number(
        new URL(args.path, origin).searchParams.get("since"),
      );
      calls.pulls.push(since);
      if (rows.length && (fault.failPull || fault.failOnce)) {
        fault.failOnce = false;
        calls.failures.push("failPull");
        throw Error("Repull failed");
      }
      return reply({
        workspace: device.workspace,
        cursor: rows.length,
        records: structuredClone(rows.filter((r) => r.rev > since)),
      });
    }
    assert.equal(args.path, "/sync");
    calls.posts++;
    if (fault.noCommit) throw Error("Upload failed");
    assert.equal(calls.backups, 1);
    assert.equal(args.body.workspace, device.workspace);
    assert.equal(args.body.changes.length, 101);
    for (const { kind, id, value, base } of args.body.changes) {
      assert.equal(kind, "notes");
      assert.equal(base, 0);
      rows.push({
        kind,
        id,
        value: structuredClone(value),
        rev: rows.length + 1,
      });
    }
    // The server committed. Receiving the acknowledgement is independent.
    if (fault.upload) await fault.upload(args.requestId);
    if (fault.loseReply) throw Error("Lost POST response");
    return reply({ cursor: rows.length, records: structuredClone(rows) });
  }
  Object.assign(globalThis, {
    isTauri: true,
    document: { documentElement: { dataset: {} } },
    window: { __TAURI_INTERNALS__: { invoke } },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    FileReader: class {
      result = "";
      onload!: () => void;
      async readAsDataURL(blob: Blob) {
        this.result =
          "data:," + Buffer.from(await blob.arrayBuffer()).toString("base64");
        this.onload();
      }
    },
  });
  const { sync } = await import("../src/cloud");
  const storage = await import("../src/storage");
  let data = await storage.start();
  const apply = (next: Data) => {
    calls.applies++;
    data = next;
    return storage.persist(next);
  };
  const run = (confirm = false, signal?: AbortSignal) =>
    sync(data, apply, {
      confirm,
      signal,
      onProgress: ({ stage, done }) => {
        if (stage !== calls.stages.at(-1)) calls.stages.push(stage);
        if (stage === "verifying" && done !== undefined)
          calls.verified.push(done);
      },
    });
  const cursor = () => JSON.parse(db.get(marker) ?? "null")?.cursor;
  assert.deepEqual((await run()).preview, {
    local: 101,
    remote: 0,
    conflicts: 0,
  });
  assert.equal(calls.backups, 0);
  assert.equal(calls.posts, 0);
  assert.equal(cursor(), undefined);
  calls.pulls.length = 0;
  calls.stages.length = 0;
  return { calls, rows, fault, run, cursor };
}

test("lost acknowledgement reconciles the committed POST from the original cursor", async () => {
  const { calls, fault, run, cursor } = await fixture();
  fault.loseReply = true;
  assert.equal((await run(true)).preview, undefined);
  assert.equal(calls.posts, 1);
  assert.equal(calls.backups, 1);
  assert.deepEqual(calls.pulls, [0, 0]);
  assert.equal(cursor(), 101);
  assert.equal(calls.verified.at(0), 0);
  assert.equal(calls.verified.at(-1), 101);
  assert.ok(calls.verified.some((n) => n > 0 && n < 101));
  assert.deepEqual(
    calls.stages.filter((s) =>
      ["backup", "uploading", "verifying", "applying"].includes(s),
    ),
    ["backup", "uploading", "verifying", "applying"],
  );
});

test("a failed verification retries only the GET, then checks a lost SQLite acknowledgement", async () => {
  const { calls, fault, run, cursor } = await fixture();
  fault.failOnce = true;
  fault.lostWriteReply = true;
  await run(true);
  assert.deepEqual(calls.pulls, [0, 0, 0]);
  assert.equal(calls.posts, 1);
  assert.equal(calls.backups, 1);
  assert.equal(cursor(), 101);
});

test("an ambiguous upload with no server commit never advances the cursor", async () => {
  const { calls, fault, run, cursor } = await fixture();
  fault.noCommit = true;
  await assert.rejects(run(true), /Upload failed/);
  assert.deepEqual(calls.pulls, [0, 0]);
  assert.equal(calls.posts, 1);
  assert.equal(calls.applies, 0);
  assert.equal(cursor(), undefined);
});

for (const failure of ["failPull", "failMarker"] as const) {
  test(
    failure +
      " leaves an identical first merge recoverable by cursor write alone",
    async () => {
      const { calls, rows, fault, run, cursor } = await fixture();
      fault[failure] = true;
      await assert.rejects(run(true));
      assert.ok(calls.failures.includes(failure));
      assert.equal(rows.length, 101);
      assert.equal(cursor(), undefined);
      fault[failure] = false;
      const before = calls.applies;
      calls.writes.length = 0;
      assert.equal((await run()).preview, undefined);
      assert.equal(cursor(), 101);
      assert.deepEqual(calls.writes, [marker]);
      assert.equal(calls.applies, before);
      assert.equal(calls.backups, 1);
      assert.equal(calls.posts, 1);
      // A cursor without the row baselines would re-upload every note.
      await run();
      assert.equal(calls.pulls.at(-1), 101);
      assert.equal(calls.posts, 1);
    },
  );
}

test("equal counts and IDs with one changed note still require confirmation", async () => {
  const { calls, rows, fault, run, cursor } = await fixture();
  fault.failPull = true;
  await assert.rejects(run(true));
  fault.failPull = false;
  rows[50].value.body = "Different server text";
  const before = calls.applies;
  assert.deepEqual((await run()).preview, {
    local: 101,
    remote: 101,
    conflicts: 1,
  });
  assert.equal(cursor(), undefined);
  assert.equal(calls.applies, before);
  assert.equal(calls.backups, 1);
  assert.equal(calls.posts, 1);
});

test("abort at the end of backup prevents upload", async () => {
  const { calls, fault, run, cursor } = await fixture();
  const controller = new AbortController();
  fault.afterBackup = () => controller.abort();
  await assert.rejects(run(true, controller.signal));
  assert.equal(calls.backups, 1);
  assert.equal(calls.posts, 0);
  assert.equal(calls.applies, 0);
  assert.equal(cursor(), undefined);
});

test(
  "abort settles before a hung upload replies and ignores its late success",
  { timeout: 5000 },
  async () => {
    const { calls, fault, run, cursor } = await fixture();
    const controller = new AbortController();
    let release!: () => void;
    let requestId = "";
    fault.upload = (id) => {
      requestId = id;
      queueMicrotask(() => controller.abort());
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    };
    await assert.rejects(run(true, controller.signal));
    assert.ok(requestId);
    assert.deepEqual(calls.cancelled, [requestId]);
    assert.equal(calls.posts, 1);
    assert.equal(cursor(), undefined);
    assert.equal(calls.applies, 0);
    release();
    await turn();
    assert.deepEqual(calls.pulls, [0]);
    assert.equal(calls.applies, 0);
    assert.equal(cursor(), undefined);
  },
);
