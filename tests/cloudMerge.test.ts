import test from "node:test";
import assert from "node:assert/strict";
import { initial, note, task, type Data } from "../src/model";
import { merge, Overlap, same } from "../src/cloudMerge";

const data = (patch: Partial<Data>): Data => ({ ...initial(), ...patch });

test("an untouched list takes the synced rows as they are", () => {
  const a = task("A", "work"),
    b = task("B", "work");
  const base = data({ tasks: [a] });
  const next = { ...base, tasks: [{ ...a, title: "A2" }, b] };
  assert.deepEqual(merge(base, base, next), { tasks: next.tasks });
  assert.deepEqual(merge(base, base, { ...base, tasks: [{ ...a }] }), {});
});

test("edits made during a sync survive next to remote changes", () => {
  const [a, b, c, d] = ["A", "B", "C", "D"].map((x) => task(x, "work"));
  const base = data({ tasks: [a, b, c] });
  const mine = { ...a, title: "mine" },
    added = task("new here", "life");
  const live = { ...base, tasks: [added, mine, b, c] };
  const theirs = { ...b, title: "theirs" };
  const next = { ...base, tasks: [a, theirs, d] };
  assert.deepEqual(merge(live, base, next).tasks, [added, mine, theirs, d]);
});

test("one row changed on both sides stops the merge", () => {
  const a = note("A");
  const base = data({ notes: [a] });
  const live = { ...base, notes: [{ ...a, body: "mine" }] };
  assert.throws(
    () => merge(live, base, { ...base, notes: [{ ...a, body: "theirs" }] }),
    Overlap,
  );
  assert.throws(() => merge(live, base, { ...base, notes: [] }), Overlap);
  assert.throws(
    () =>
      merge({ ...base, notes: [] }, base, {
        ...base,
        notes: [{ ...a, body: "theirs" }],
      }),
    Overlap,
  );
  // The same edit on both sides is not a conflict.
  assert.deepEqual(
    merge(live, base, { ...base, notes: [{ ...a, body: "mine" }] }),
    {},
  );
});

test("settings never take part", () => {
  const base = data({});
  const next = {
    ...base,
    settings: { ...base.settings, theme: "dark" as const },
  };
  assert.deepEqual(merge(base, base, next), {});
});

test("rows compare by content, not key order or undefined fields", () => {
  assert.ok(same({ a: 1, b: [2] }, { b: [2], a: 1, c: undefined }));
  assert.ok(!same({ a: [] }, { a: {} }));
  assert.ok(!same({ a: 1 }, { a: null }));
});
