import test from "node:test";
import assert from "node:assert/strict";
import { produce } from "immer";
import {
  initial,
  task,
  note,
  dayStart,
  localDay,
  type Data,
} from "../src/model";
import {
  commitPlan,
  find,
  prepare,
  readTool,
  tools,
  type Plan,
} from "../src/ai/operations";

const call = (name: string, params: unknown, id = "c") => ({
  name,
  args: JSON.stringify(params),
  id,
});
const batch = (...actions: unknown[]) => call("mutate_nook", { actions });
const read = (d: Data, name: string, params: unknown) =>
  JSON.parse(readTool(call(name, params), d, [])!);
const ids = (plan: Plan) => plan.rows.map((r) => r.id);
const save = (d: Data, plan: Plan) =>
  JSON.parse(commitPlan(d, plan, ids(plan)).c);
const create = { kind: "task", action: "create", title: "Call", area: "work" };
const createNote = { kind: "note", action: "create", body: "Details" };
test("schemas and legacy creation, search and separate receipts", () => {
  const d = initial();
  const calls = [
    call("create_task", {
      title: " Call ",
      area: "life",
      due: "2030-02-28",
      notes: "body",
    }),
    call("create_note", { body: "Rain gauge" }, "b"),
  ];
  assert.equal(readTool(calls[0], d, []), undefined);
  assert.ok(tools.every((t) => t.schema.additionalProperties === false));
  const plan = prepare(calls, d);
  assert.equal(d.tasks.length, 0);
  const out = commitPlan(d, plan, ids(plan));
  assert.equal(JSON.parse(out.b).link, "nook://note/" + d.notes[0].id);
  const t = d.tasks[0];
  assert.equal(t.title, "Call");
  assert.equal(t.body, "body");
  assert.equal(t.due, new Date(2030, 1, 28, 23, 59, 59, 999).getTime());
  assert.equal(t.priority, 2);
  assert.equal(t.dateOnly, true);
  d.tasks.push(
    { ...task("Soon", "life"), due: 1000 },
    task("Done", "work", "done"),
  );
  assert.deepEqual(
    find(d.tasks, d.notes, "").map((x) => x.title),
    ["Soon", "Call", undefined],
  );
  assert.equal(find(d.tasks, d.notes, "GAUGE", "note").length, 1);
  assert.equal(find(d.tasks, d.notes, "done", "task").length, 1);
});
test("forward refs, partial selection, JSON roundtrip, per currency and links in both directions", () => {
  const d = initial();
  const plan: Plan = JSON.parse(
    JSON.stringify(
      prepare(
        [
          batch(
            { ...create, link: ["$n", "$m"], amount: 0.1, currency: "CAD" },
            { ...createNote, ref: "n", amount: 0.2, currency: "CAD" },
            {
              ...createNote,
              title: "Coffee",
              ref: "m",
              amount: 3,
              currency: "USD",
            },
            { ...create, link: ["$m"], amount: 5, currency: "USD" },
            { ...createNote, amount: 100, currency: "USD" },
          ),
        ],
        d,
      ),
    ),
  );
  const selected = ids(plan).slice(0, 4);
  assert.deepEqual(plan.rows[0].dependsOn, selected.slice(1, 3));
  assert.throws(() => commitPlan(d, plan, [selected[0]]));
  assert.equal(d.tasks.length, 0);
  const result = JSON.parse(commitPlan(d, plan, selected).c);
  assert.equal(result.count, 4);
  assert.equal(result.skipped, 1);
  assert.deepEqual(result.totals, { CAD: 0.3, USD: 8 });
  assert.deepEqual(
    d.tasks[0].noteIds,
    d.notes.map((n) => n.id),
  );
  assert.ok(
    [...d.tasks, ...d.notes].every((x) => !("amount" in x || "currency" in x)),
  );
  assert.equal(
    read(d, "get_nook", { kind: "note", id: d.notes[1].id }).linkedTasks.length,
    2,
  );
  assert.equal(
    read(d, "get_nook", { kind: "task", id: d.tasks[0].id }).linkedNotes.length,
    2,
  );
  assert.throws(() => commitPlan(d, plan, selected));
  assert.equal(d.notes.length, 2);
  save(
    d,
    prepare(
      [
        batch({
          action: "update",
          kind: "task",
          id: d.tasks[0].id,
          unlink: [d.notes[1].id],
        }),
      ],
      d,
    ),
  );
  assert.equal(
    read(d, "get_nook", { kind: "note", id: d.notes[1].id }).linkedTasks.length,
    1,
  );
});
test("atomic stale checks include archived, deleted and linked records but ignore unrelated edits", () => {
  const d = initial(),
    t = task("Old", "work"),
    n = note("Original"),
    other = note("other");
  d.tasks.push(t);
  d.notes.push(n, other);
  const plan = prepare(
    [
      batch(createNote, {
        kind: "task",
        id: t.id,
        action: "update",
        title: "New",
        link: [n.id],
      }),
    ],
    d,
  );
  for (const change of [
    { deleted: 123 },
    { archived: 123 },
    { body: "edited" },
  ]) {
    const changed = { ...d, tasks: [{ ...t, ...change }] };
    assert.throws(() => save(changed, plan));
    assert.equal(changed.notes.length, 2);
  }
  n.deleted = 123;
  assert.throws(() => save(d, plan));
  delete n.deleted;
  other.body = "keep";
  const next = produce(d, (draft) => {
    save(draft, plan);
  });
  assert.equal(next.notes[2].body, "keep");
  assert.equal(next.tasks[0].title, "New");
  assert.equal(t.title, "Old");
});
test("reject invalid calendars, foreign fields, invalid reminders, archive and duplicate edits", () => {
  const d = initial(),
    t = task("Old", "work");
  d.tasks.push(t);
  const update = { kind: "task", id: t.id, action: "update", title: "new" };
  for (const a of [
    { due: "2028-02-30" },
    { due: "2030-02-29T09:00" },
    { due: "2030-05-01T24:00" },
    { done: "2029-13-01" },
    { archived: 12 },
    { files: [] },
    { pinned: true },
    { id: "spoof" },
    { amount: 5 },
    { currency: "CAD", amount: 0.123 },
    { reminders: [5] },
    { alarmTimes: [{ daysBefore: 0, time: "12:00" }] },
  ])
    assert.throws(
      () => prepare([batch({ ...create, ...a })], d),
      JSON.stringify(a),
    );
  for (const a of [
    { ...createNote, stage: "done" },
    { ...createNote, action: "delete", id: t.id },
    { kind: "task", action: "archive", id: t.id },
  ])
    assert.throws(() => prepare([batch(a)], d));
  assert.throws(() => prepare([batch(update, update)], d));
  assert.equal(t.title, "Old");
});
test("date-only AI edits drop inherited offsets and reject new ones before preview and commit", () => {
  const d = initial();
  const due = "2030-05-20";
  const alarmTimes = [{ daysBefore: 1, time: "09:00" }];
  const row = {
    ...task("Review", "work"),
    due: Date.now(),
    reminders: [0, 10, 1440],
    alarmTimes,
  };
  d.tasks.push(row);
  const change = { kind: "task", action: "update", id: row.id };
  save(d, prepare([batch({ ...change, due })], d));
  assert.deepEqual(d.tasks[0].reminders, []);
  assert.deepEqual(d.tasks[0].alarmTimes, alarmTimes);
  for (const op of [change, { ...create, due }])
    assert.throws(
      () => prepare([batch({ ...op, reminders: [0] })], d),
      /due time/,
    );
  const plan = prepare([batch({ ...create, due, alarmTimes })], d);
  const after = plan.rows[0].after;
  assert.ok("stage" in after);
  after.reminders = [60];
  assert.throws(() => save(d, plan), /due time/);
  assert.equal(d.tasks.length, 1);
  save(d, prepare([batch({ ...create, due, alarmTimes })], d));
  assert.deepEqual(d.tasks[0].alarmTimes, alarmTimes);
});
test("timed reminders, completion timestamps, archive, note edit, delete and filtered pagination", () => {
  const d = initial();
  const t = task("Old", "work"),
    n = note("Original");
  d.tasks.push(t);
  d.notes.push(n);
  const update = { kind: "task", id: t.id, action: "update" };
  const alarmTimes = [{ daysBefore: 0, time: "08:00" }];
  save(
    d,
    prepare(
      [
        batch(
          {
            ...update,
            priority: 0,
            due: "2030-05-20T10:00",
            alarmTimes,
            reminders: [15, 15, 0],
            created: "2026-01-01",
            done: "2026-02-01T13:00",
          },
          {
            kind: "note",
            action: "update",
            id: n.id,
            title: "Rain",
            updated: "2026-02-02",
            pinned: true,
          },
        ),
      ],
      d,
    ),
  );
  assert.equal(d.tasks[0].created, new Date(2026, 0, 1).getTime());
  assert.equal(d.tasks[0].done, new Date(2026, 1, 1, 13).getTime());
  assert.deepEqual(d.tasks[0].alarmTimes, alarmTimes);
  assert.deepEqual(d.tasks[0].reminders, [15, 0]);
  assert.equal(
    read(d, "search_nook", {
      query: "rain original",
      from: "2026-02-02",
      to: "2026-02-02",
    }).total,
    1,
  );
  save(
    d,
    prepare(
      [
        batch(
          { ...update, action: "archive" },
          { kind: "note", action: "delete", id: n.id },
        ),
      ],
      d,
    ),
  );
  assert.throws(() => read(d, "get_nook", { kind: "note", id: n.id }));
  assert.throws(() => prepare([batch({ ...update, stage: "doing" })], d));
  const filters = {
    status: "done",
    priority: 0,
    area: "work",
    dateField: "done",
    from: "2026-02-01",
    to: "2026-02-01",
  };
  assert.equal(read(d, "search_nook", { ...filters, archived: true }).total, 1);
  assert.equal(
    read(d, "search_nook", { ...filters, archived: false }).total,
    0,
  );
  assert.throws(() => read(d, "search_nook", { from: "2026-02-30" }));
});
test("AI accepts only stored tasks and rejects retired scheduling arguments", () => {
  const d = initial();
  const fields = { title: "Call", area: "work", due: "2040-01-01" };
  const recurrence = { freq: "daily", interval: 1 };
  assert.throws(() =>
    prepare([call("create_task", { ...fields, recurrence })], d),
  );
  assert.throws(() =>
    prepare([batch({ ...create, ...fields, recurrence })], d),
  );
  save(d, prepare([call("create_task", fields)], d));
  const target = { kind: "task", id: d.tasks[0].id };
  const projectedThrough = "2040-06-30";
  for (const tool of ["get_nook", "list_attachments"])
    assert.throws(() => read(d, tool, { ...target, projectedThrough }));
  for (const extra of [
    { scope: "future" },
    { projectedThrough },
    { recurrence },
  ])
    assert.throws(() =>
      prepare(
        [batch({ ...target, action: "update", title: "New", ...extra })],
        d,
      ),
    );
  assert.equal(
    read(d, "search_nook", { kind: "task", to: projectedThrough }).total,
    1,
  );
  assert.doesNotMatch(
    JSON.stringify(tools),
    /recurrence|projectedThrough|"scope"/,
  );
});
test("attachment metadata excludes deleted records and never exposes bytes", () => {
  const d = initial(),
    f = {
      id: "f",
      name: "file",
      type: "image/png",
      size: 123,
      bytes: "secret",
    };
  d.tasks.push({ ...task("Doc", "work"), files: [f] });
  d.notes.push({ ...note("Doc"), deleted: 1, files: [f] });
  const out = readTool(call("list_attachments", {}), d, [f])!;
  assert.ok(!out.includes("secret"));
  assert.deepEqual(
    JSON.parse(out).items.map((x: { kind: string }) => x.kind),
    ["chat", "task"],
  );
});
test("clearing due removes both types of reminders while leaving body and files alone", () => {
  const d = initial();
  const t = {
    ...task("Deadline", "life", "done"),
    body: "keep",
    files: [{ id: "f", name: "abc", size: 3, type: "text/plain" }],
    due: 1234,
    dateOnly: true,
    reminders: [1],
    alarmTimes: [{ daysBefore: 0, time: "08:00" }],
  };
  d.tasks.push(t);
  const update = { kind: "task", action: "update", id: t.id };
  const plan = prepare([batch({ ...update, due: null, done: null })], d);
  assert.throws(() => commitPlan(d, plan, [...ids(plan), ...ids(plan)]));
  save(d, plan);
  const next = d.tasks[0];
  assert.equal(next.stage, "todo");
  assert.deepEqual(next.files, t.files);
  assert.equal(next.body, "keep");
  assert.deepEqual(next.reminders, []);
  for (const key of ["dateOnly", "due", "alarmTimes", "done"])
    assert.ok(!(key in next));
});
test("changing links edits only the chosen task and keeps unrelated links", () => {
  const d = initial();
  const [a, b, c] = [note("one"), note("two"), note("three")];
  d.notes.push(a, b, c);
  const first = { ...task("one", "work"), noteIds: [a.id, b.id] };
  const other = { ...task("two", "work"), noteIds: [a.id] };
  d.tasks.push(first, other);
  const update = {
    kind: "task",
    action: "update",
    id: first.id,
    link: [c.id],
    unlink: [a.id],
  };
  assert.throws(() => prepare([batch({ ...update, unlink: [c.id] })], d));
  const plan = prepare([batch(update)], d);
  other.body = "unrelated";
  save(d, plan);
  assert.deepEqual(d.tasks[0].noteIds, [b.id, c.id]);
  assert.deepEqual(d.tasks[1], other);
  assert.deepEqual(first.noteIds, [a.id, b.id]);
});
test("selection only checks selected records and returns a receipt for each call", () => {
  const d = initial(),
    t = task("Old", "work");
  d.tasks.push(t);
  const plan = prepare(
    [
      batch({ kind: "task", action: "delete", id: t.id }),
      call("create_note", { body: "keep" }, "other"),
    ],
    d,
  );
  t.title = "changed";
  const result = commitPlan(d, plan, [plan.rows[1].id]);
  assert.equal(JSON.parse(result.c).skipped, 1);
  assert.equal(JSON.parse(result.other).count, 1);
  assert.equal(d.tasks[0].title, "changed");
  assert.equal(d.tasks[0].deleted, undefined);
  assert.equal(d.notes[0].body, "keep");
});
test("IPC object key ordering does not cause a false conflict", () => {
  const d = initial();
  d.tasks.push(task("old", "life"));
  const plan = prepare(
    [
      batch({
        kind: "task",
        id: d.tasks[0].id,
        action: "update",
        title: "new",
      }),
    ],
    d,
  );
  const reordered = JSON.parse(
    JSON.stringify(plan, (_, x) =>
      x && typeof x === "object" && !Array.isArray(x)
        ? Object.fromEntries(Object.entries(x).reverse())
        : x,
    ),
  );
  save(d, reordered);
  assert.equal(d.tasks[0].title, "new");
});

test("one confirmed request cannot be applied twice on retry or after restore", async () => {
  const { requestKey, submitBatch } = await import("../src/ai/writes");
  const { parseBackup } = await import("../src/validate");
  const calls = [
    {
      name: "create_task",
      id: "original",
      args: JSON.stringify({
        area: "life",
        title: "Passport",
        due: "2028-01-31",
      }),
    },
  ];
  let data = initial();
  data.settings.ai.on = true;
  const operation = prepare(calls, data);
  const key = await requestKey("same-message", calls);
  const commit = async (fn: (d: typeof data) => void) => {
    fn(data);
  };
  const first = await submitBatch(commit, {
    key,
    plan: operation,
    calls: ["original"],
    selected: [operation.rows[0].id],
  });
  const before = JSON.stringify(data);
  data = parseBackup(JSON.stringify({ version: 1, data, files: {} })).data;
  const retry = await submitBatch(commit, {
    key,
    plan: operation,
    calls: ["retry"],
    selected: [operation.rows[0].id],
  });
  assert.equal(first.original, retry.retry);
  assert.deepEqual(data, JSON.parse(before));
});

function dailyFixture() {
  const d = initial();
  const now = Date.now();
  const [past, yesterday, today, tomorrow, later] = [-2, -1, 0, 1, 2].map((i) =>
    localDay(dayStart(now, i)),
  );
  d.daily = ["Buy milk", "Skip this", "Read book", "Finished"].map(
    (title, i) => ({
      id: String(i),
      created: dayStart(now, -1),
      day: yesterday,
      title,
      ...(i === 3 ? { done: now } : {}),
    }),
  );
  return { d, past, yesterday, today, tomorrow, later };
}
const dailyEdit = (id: string, fields: object) => ({
  kind: "daily",
  action: "update",
  id,
  ...fields,
});
const dailyCreate = (day: string, title: string) => ({
  kind: "daily",
  action: "create",
  title,
  day,
});
test("daily search paginates yesterday and partial approval moves only selected unfinished items", () => {
  const { d, yesterday, today } = dailyFixture();
  const query = { kind: "daily", day: yesterday, status: "open", limit: 2 };
  const first = read(d, "search_nook", query);
  assert.equal(first.total, 3);
  assert.equal(first.nextOffset, 2);
  const second = read(d, "search_nook", { ...query, offset: first.nextOffset });
  const items = [...first.items, ...second.items];
  const plan = prepare(
    [batch(...items.map(({ id }) => dailyEdit(id, { day: today })))],
    d,
  );
  assert.equal(d.daily.length, 4);
  assert.equal(plan.rows.length, 3);
  for (const row of plan.rows) {
    assert.ok(
      row.before && "day" in row.before && row.before.day === yesterday,
    );
    assert.ok("day" in row.after && row.after.day === today);
  }
  const result = JSON.parse(
    commitPlan(d, JSON.parse(JSON.stringify(plan)), [
      plan.rows[0].id,
      plan.rows[2].id,
    ]).c,
  );
  assert.equal(result.count, 2);
  assert.equal(result.skipped, 1);
  assert.deepEqual(
    result.items.map((x: { day: string }) => x.day),
    [today, today],
  );
  assert.deepEqual(
    read(d, "search_nook", { ...query, day: today }).items.map(
      (x: { title: string }) => x.title,
    ),
    ["Buy milk", "Read book"],
  );
  assert.deepEqual(
    read(d, "search_nook", query).items.map((x: { title: string }) => x.title),
    ["Skip this"],
  );
  assert.equal(
    read(d, "search_nook", { kind: "daily", status: "done" }).total,
    1,
  );
  assert.equal(d.daily.filter((x) => x.forwarded === today).length, 2);
  assert.equal(read(d, "get_nook", { kind: "daily", id: "0" }).day, today);
});
test("five tomorrow items retain order and stable ids with mixed task and note receipts", () => {
  const { d, tomorrow } = dailyFixture();
  const titles = ["A", "B", "C", "D", "E"];
  const plan = prepare(
    [
      batch(create, ...titles.map((title) => dailyCreate(tomorrow, title))),
      call("create_note", { body: "Note" }, "n"),
    ],
    d,
  );
  const outputs = commitPlan(d, plan, ids(plan));
  assert.equal(JSON.parse(outputs.n).count, 1);
  assert.equal(JSON.parse(outputs.c).count, 6);
  assert.equal(d.tasks.length, 1);
  assert.equal(d.notes.length, 1);
  const items = d.daily.filter((x) => x.day === tomorrow);
  assert.deepEqual(
    items.map((x) => x.title),
    titles,
  );
  assert.deepEqual(
    items.map((x) => x.id),
    plan.rows.slice(1, 6).map((r) => r.after.id),
  );
  assert.throws(() => save(d, plan));
  assert.equal(d.daily.length, 9);
});
test("daily updates, completion, reopening, moves in both directions and soft deletion", () => {
  const { d, today, tomorrow } = dailyFixture();
  save(d, prepare([batch(dailyCreate(today, "Start"))], d));
  const id = d.daily.at(-1)!.id;
  const edit = (fields: object) =>
    save(d, prepare([batch(dailyEdit(id, fields))], d));
  edit({ title: "Next", done: true });
  assert.ok(d.daily.at(-1)?.done);
  assert.throws(() => edit({ day: tomorrow }));
  edit({ done: false });
  edit({ day: tomorrow });
  assert.equal(d.daily.at(-1)?.day, tomorrow);
  assert.equal(d.daily.find((x) => x.sourceId === id)?.forwarded, tomorrow);
  edit({ day: today });
  assert.equal(
    d.daily.find((x) => x.sourceId === id),
    undefined,
  );
  assert.equal(d.daily.at(-1)?.title, "Next");
  save(d, prepare([batch({ kind: "daily", action: "delete", id })], d));
  assert.ok(d.daily.at(-1)?.deleted);
  assert.throws(() => read(d, "get_nook", { kind: "daily", id }));
  assert.throws(() => edit({ title: "Too late" }));
});
test("daily lists enforce calendar, history and title-only boundaries", () => {
  const { d, past, yesterday, today, tomorrow, later } = dailyFixture();
  for (const action of [
    ...[past, yesterday, later, "2029-02-30"].map((day) =>
      dailyCreate(day, "Bad day"),
    ),
    dailyCreate(today, " "),
    { ...dailyCreate(today, "New"), body: "Details" },
    dailyEdit("0", { title: "Rewrite" }),
    dailyEdit("0", { day: tomorrow }),
    dailyEdit("0", { done: true }),
    dailyEdit("0", { day: today, title: "Overwrite" }),
    dailyEdit("3", { day: today }),
    { kind: "daily", action: "delete", id: "0" },
    dailyEdit("0", { day: today, area: "work" }),
  ])
    assert.throws(() => prepare([batch(action)], d));
  const move = dailyEdit("0", { day: today });
  assert.throws(() => prepare([batch(move, move)], d));
});
test("daily stale checks roll back selected mixed changes after conversion, deletion, movement or midnight", (t) => {
  const { d, today, tomorrow } = dailyFixture();
  const plan = prepare(
    [batch(create, dailyCreate(today, "A"), dailyEdit("0", { day: today }))],
    d,
  );
  for (const fields of [
    { converted: "life" as const },
    { deleted: Date.now() },
    { day: today },
    { done: Date.now() },
    { forwarded: today },
  ]) {
    const other = structuredClone(d);
    Object.assign(other.daily[0], fields);
    const before = structuredClone(other);
    assert.throws(() => save(other, plan));
    assert.deepEqual(other, before);
    assert.throws(() =>
      prepare([batch(dailyEdit("0", { day: today }))], other),
    );
  }
  const nextDay = dayStart(Date.now(), 1);
  t.mock.method(Date, "now", () => nextDay);
  assert.equal(localDay(Date.now()), tomorrow);
  assert.throws(() => save(d, plan));
  assert.equal(d.tasks.length, 0);
  assert.equal(d.daily.length, 4);
  commitPlan(d, plan, [plan.rows[0].id]);
  assert.equal(d.tasks.length, 1);
});
test("moving back checks the historical copy before removing it", () => {
  const { d, today, tomorrow } = dailyFixture();
  save(d, prepare([batch(dailyCreate(today, "Travel"))], d));
  const id = d.daily.at(-1)!.id;
  const moved = produce(d, (draft) => {
    save(draft, prepare([batch(dailyEdit(id, { day: tomorrow }))], draft));
  });
  const plan = prepare(
    [batch(createNote, dailyEdit(id, { day: today }))],
    moved,
  );
  const concurrent = structuredClone(moved);
  concurrent.daily.find((x) => x.sourceId === id)!.title = "History changed";
  assert.throws(() => save(concurrent, plan));
  assert.equal(concurrent.notes.length, 0);
  assert.equal(concurrent.daily.at(-1)!.day, tomorrow);
  const restored = produce(moved, (draft) => {
    save(draft, plan);
  });
  assert.equal(restored.daily.at(-1)!.day, today);
  assert.equal(
    restored.daily.some((x) => x.sourceId === id),
    false,
  );
});

const grant = { chat: true, brief: false },
  deny = { chat: false, brief: true };
const planLoan = {
  action: "create",
  kind: "loan",
  platform: "Bank",
  title: "Home",
  currency: "CAD",
};
const reminder = {
  action: "create",
  kind: "schedule",
  type: "reminder",
  title: "Water plants",
  day: "2027-01-31",
  repeat: { unit: "month", interval: 1 },
};
const applyActions = (d: Data, ...actions: unknown[]) =>
  save(d, prepare([batch(...actions)], d));

test("loan monthly anchor, estimates, actual payments, historical settlement and individual edits", () => {
  const d = initial();
  const create = {
    ...planLoan,
    installments: [
      { day: "2027-01-31", amount: 12345, count: 3, estimated: true },
    ],
  };
  assert.throws(() => applyActions(d, create));
  d.settings.ai.access = { repayments: grant };
  applyActions(d, create);
  const id = d.loans[0].id;
  const update = { kind: "loan", id, action: "update" };
  const all = () => d.loans[0].installments;
  assert.deepEqual(
    all().map((x) => x.day),
    ["2027-01-31", "2027-02-28", "2027-03-31"],
  );
  const [one, two, three] = all();
  applyActions(d, {
    ...update,
    installments: [
      {
        id: one.id,
        amount: 12000,
        estimated: false,
        paid: 2500,
        paidAt: "2024-01-01",
      },
      { id: two.id, remove: true },
      { day: "2027-04-30", amount: 900 },
    ],
  });
  assert.equal(all()[0].paidAt, +new Date(2024, 0, 1));
  assert.equal(all()[1].id, three.id);
  const result = read(d, "search_nook", {
    kind: "loan",
    from: "2027-01-01",
    to: "2027-03-31",
  });
  assert.deepEqual(result.totals, [
    {
      currency: "CAD",
      paid: 2500,
      remaining: 21845,
      estimated: 12345,
      total: 24345,
    },
  ]);
  for (const bad of [
    { amount: 1.25 },
    { paid: 12001 },
    { amount: 1 },
    { day: "2027-02-29" },
    { paid: -1 },
    { paidAt: "2999-01-01" },
  ]) {
    assert.throws(() =>
      applyActions(d, { ...update, installments: [{ id: one.id, ...bad }] }),
    );
  }
  applyActions(d, {
    ...update,
    installments: [{ id: one.id, settle: true, paidAt: "2024-01-02" }],
  });
  applyActions(d, { ...update, settle: true });
  assert.equal(all()[0].paidAt, +new Date(2024, 0, 2));
  assert.ok(all().every((x) => !x.estimated));
  assert.equal(
    read(d, "get_nook", { kind: "loan", id }).totals[0].remaining,
    0,
  );
  applyActions(d, { kind: "loan", id, action: "delete" });
  assert.ok(d.loans[0].deleted);
});

test("one approval migrates tasks with early or absent alerts using actual repayment days, with stale and duplicate protection", () => {
  const d = initial();
  d.settings.ai.access = { repayments: grant };
  const a = {
    ...task("Bike installment · Sample store · 2027-01-09", "life"),
    due: +new Date(2027, 0, 8, 9),
    reminders: [0],
  };
  const b = task("平台 2027-02-09", "work");
  d.tasks.push(a, b);
  const loan = {
    ...planLoan,
    currency: "CNY",
    alarm: { daysBefore: 1, time: "09:00" },
    installments: [
      { fromTask: a.id, day: "2027-01-09", amount: 100000, estimated: true },
      { fromTask: b.id, day: "2027-02-09", amount: 100000 },
    ],
  };
  const p = prepare([batch(loan, createNote)], d);
  assert.equal(p.rows[0].sources?.length, 2);
  commitPlan(d, p, [p.rows[1].id]);
  assert.equal(d.loans.length, 0);
  assert.ok(d.tasks.every((x) => !x.deleted));
  const selected = [p.rows[0].id];
  b.title = "edited";
  assert.throws(() => commitPlan(d, p, selected));
  b.title = "平台 2027-02-09";
  d.settings.ai.access.work = deny;
  assert.throws(() => commitPlan(d, p, selected));
  d.settings.ai.access.work = grant;
  const competing = structuredClone(d);
  applyActions(competing, {
    ...planLoan,
    currency: "CNY",
    installments: [{ day: "2027-01-09", amount: 100000 }],
  });
  assert.throws(() => commitPlan(competing, p, selected), /duplicate/);
  assert.throws(
    () => prepare([batch(loan, { ...loan, title: "other" })], d),
    /Overlapping/,
  );
  const saved = produce(d, (draft) => {
    commitPlan(draft, p, selected);
  });
  assert.equal(saved.loans.length, 1);
  assert.equal(saved.loans[0].installments[0].day, "2027-01-09");
  assert.equal(saved.loans[0].alarm?.daysBefore, 1);
  assert.ok(saved.tasks.every((x) => x.deleted));
  assert.deepEqual(saved.tasks[0].reminders, [0]);
});

test("calendar projects anchored slots, requires a real next date choice and records history", (t) => {
  const d = initial();
  t.mock.method(Date, "now", () => +new Date(2027, 1, 3, 12));
  applyActions(d, reminder);
  const id = d.schedule[0].id;
  const update = { kind: "schedule", action: "update", id };
  const slots = read(d, "search_nook", {
    kind: "schedule",
    from: "2027-01-01",
    to: "2027-03-31",
  }).items;
  assert.deepEqual(
    slots.map((x: { projected: boolean }) => x.projected),
    [false, true, true],
  );
  const finish = { ...update, complete: true };
  assert.throws(() => prepare([batch(finish)], d), /2027-02-28/);
  const choose = { ...finish, nextDay: "2027-02-28" };
  assert.throws(() => prepare([batch(choose)], d, "just finish"), /2027-03-03/);
  const p = prepare([batch(choose)], d, "2027-02-28");
  assert.equal(d.schedule.at(0)?.history, undefined);
  save(d, p);
  assert.equal(d.schedule[0].history?.[0]?.day, "2027-01-31");
  const past = read(d, "search_nook", { kind: "schedule", day: "2027-01-31" });
  assert.equal(past.items[0].done, Date.now());
  applyActions(d, { ...update, title: "Title" });
  assert.equal(d.schedule[0].day, "2027-01-31");
  assert.equal(d.schedule[0].next, "2027-02-28");
  applyActions(d, { ...update, onlyThis: true, time: "11:15" });
  assert.equal(
    read(d, "get_nook", { kind: "schedule", id }).current.time,
    "11:15",
  );
  assert.equal(d.schedule[0].time, undefined);
});

test("move a task to calendar and a reminder back, including links, alerts and source trash", () => {
  const d = initial();
  const n = note("reference");
  d.notes.push(n);
  const source = {
    ...task("Laundry", "life"),
    noteIds: [n.id],
    due: +new Date(2027, 2, 2, 14),
    reminders: [60],
  };
  d.tasks.push(source);
  applyActions(d, {
    kind: "schedule",
    action: "create",
    type: "reminder",
    fromTask: source.id,
  });
  assert.ok(d.tasks[0].deleted);
  assert.equal(d.schedule[0].time, "14:00");
  assert.deepEqual(d.schedule[0].minutesBefore, [60]);
  applyActions(d, {
    kind: "task",
    action: "create",
    fromReminder: d.schedule[0].id,
    area: "work",
  });
  assert.ok(d.schedule[0].deleted);
  assert.deepEqual(d.tasks[0].noteIds, [n.id]);
  assert.equal(d.tasks[0].due, source.due);
  assert.deepEqual(d.tasks[0].reminders, [60]);
});

test("board text and references, files, links, Quick Ask and writes respect separate grants", async () => {
  const { contextText } = await import("../src/ai/run");
  const d = initial();
  const n = note("private text");
  const t = {
    ...task("secret", "work"),
    noteIds: [n.id],
    files: [{ id: "private", name: "image", size: 3, type: "image/png" }],
  };
  d.tasks.push(t);
  d.notes.push(n);
  applyActions(
    d,
    { ...reminder, type: "event", link: [n.id] },
    { kind: "note", action: "update", id: n.id, checklist: ["buy milk"] },
  );
  assert.equal(d.notes[0].body, "private text\n- [ ] buy milk");
  const s = d.schedule[0];
  const references = [
    { kind: "task", id: t.id },
    { kind: "note", id: n.id },
    { kind: "schedule", id: s.id },
  ];
  applyActions(d, {
    kind: "board",
    action: "create",
    name: "Project",
    references,
  });
  const b = d.boards[0];
  const scene = b.scene as { items: unknown[] };
  scene.items.push({
    kind: "text",
    id: "text",
    x: 0,
    y: 0,
    w: 5,
    h: 5,
    value: "Canvas content",
  });
  const query = { kind: "board", query: "canvas" };
  assert.equal(read(d, "search_nook", query).items[0].references.length, 3);
  const pending = prepare(
    [
      batch({
        kind: "board",
        action: "update",
        id: b.id,
        references: [{ ...references[2], remove: true }],
      }),
    ],
    d,
  );
  d.settings.ai.access = { work: deny, calendar: deny };
  assert.throws(() => save(d, pending));
  assert.equal(read(d, "list_attachments", {}).total, 0);
  const linked = read(d, "get_nook", { kind: "note", id: n.id });
  assert.deepEqual(linked.linkedTasks, []);
  assert.deepEqual(linked.linkedSchedule, []);
  assert.throws(() =>
    applyActions(d, { kind: "task", action: "update", id: t.id, area: "life" }),
  );
  d.settings.ai.access.notes = deny;
  assert.equal(read(d, "search_nook", query).items[0].references.length, 0);
  assert.equal(
    read(d, "search_nook", { kind: "board", query: "secret" }).total,
    0,
  );
  assert.equal(
    contextText([{ kind: "schedule", id: s.id, title: s.title }], d),
    "",
  );
  d.settings.ai.access.work = grant;
  assert.equal(
    read(d, "get_nook", { kind: "task", id: t.id }).noteIds,
    undefined,
  );
  assert.throws(() =>
    applyActions(d, { kind: "task", action: "update", id: t.id, link: [n.id] }),
  );
  d.settings.ai.access.boards = deny;
  assert.throws(() => read(d, "get_nook", { kind: "board", id: b.id }));
});

test("event intervals span both local dates and changing a reviewed record blocks mixed approvals", () => {
  const d = initial();
  const event = {
    kind: "schedule",
    action: "create",
    type: "event",
    title: "Night shift",
    day: "2027-03-05",
    time: "23:30",
    endTime: "01:30",
  };
  assert.throws(() => applyActions(d, event));
  applyActions(d, { ...event, endDay: "2027-03-06" });
  assert.equal(
    read(d, "search_nook", { kind: "schedule", day: "2027-03-06" }).total,
    1,
  );
  const id = d.schedule[0].id;
  const p = prepare(
    [batch(createNote, { kind: "schedule", action: "delete", id })],
    d,
  );
  applyActions(d, { kind: "schedule", action: "update", id, time: null });
  assert.equal(d.schedule[0].endTime, undefined);
  assert.throws(() => save(d, p), /changed/);
  assert.equal(d.notes.length, 0);
  applyActions(d, { kind: "schedule", action: "delete", id });
  assert.ok(d.schedule[0].deleted);
});

test("retry redacts a cached repayment receipt after access is withdrawn", async () => {
  const { savedResults } = await import("../src/ai/writes");
  const d = initial();
  d.settings.ai.access = { repayments: grant };
  const receipt = applyActions(d, {
    ...planLoan,
    installments: [{ day: "2027-02-28", amount: 45 }],
  });
  d.applied = [{ key: "k", results: [JSON.stringify(receipt)] }];
  d.settings.ai.access.repayments = deny;
  assert.deepEqual(JSON.parse(savedResults(d, "k", ["call"])!.call), {
    saved: true,
    redacted: true,
  });
});

test("event previews surface calendar conflicts, including events in the same request", () => {
  const d = initial();
  const e = {
    action: "create",
    kind: "schedule",
    type: "event",
    title: "Planning",
    day: "2030-02-28",
    time: "14:00",
    endTime: "15:00",
  };
  save(d, prepare([batch(e)], d));
  const rows = prepare(
    [
      batch(
        { ...e, title: "Lunch", time: "13:15", endTime: "14:30" },
        { ...e, title: "Walk", time: "13:00", endTime: "13:30" },
      ),
    ],
    d,
  ).rows;
  assert.deepEqual(rows[0].conflicts, ["Walk", "Planning"]);
  assert.deepEqual(rows[1].conflicts, ["Lunch"]);
});

test("an expired reset option can end a series only by explicit user choice", (t) => {
  const d = initial();
  t.mock.method(Date, "now", () => +new Date(2027, 1, 3, 12));
  applyActions(d, {
    ...reminder,
    repeat: { ...reminder.repeat, until: "2027-02-28" },
  });
  const finish = {
    action: "update",
    kind: "schedule",
    id: d.schedule[0].id,
    complete: true,
    nextDay: "end",
  };
  assert.throws(() => prepare([batch(finish)], d, "complete"), /2027-02-28/);
  save(d, prepare([batch(finish)], d, "到此结束"));
  assert.ok(d.schedule[0].completed);
  assert.equal(d.schedule[0].history?.length, 1);
});

test("note tools preserve moved rows without returning them or allowing forged links", () => {
  const d = initial();
  const n = note("- [ ] private <!--nook:daily:abc-->\n- [ ] visible");
  d.notes.push(n);
  const item = { kind: "note", id: n.id };
  const readBody = () => read(d, "get_nook", item).body;
  assert.equal(readBody(), "- [ ] visible");
  applyActions(d, { ...item, action: "update", body: "- [x] edited" });
  assert.equal(readBody().trim(), "- [x] edited");
  assert.match(d.notes[0].body, /private <!--nook:daily:abc-->/);
  assert.throws(
    () => applyActions(d, { ...item, action: "update", body: n.body }),
    /Reserved/,
  );
});

test("explicit historical daily lookup stays read-only and respects access", () => {
  const { d, past } = dailyFixture();
  d.daily[0].day = past;
  d.daily[0].fromNote = "internal";
  const q = { kind: "daily", day: past };
  assert.equal(read(d, "search_nook", q).total, 1);
  assert.equal(
    read(d, "get_nook", { kind: "daily", id: "0" }).fromNote,
    undefined,
  );
  assert.throws(() =>
    prepare([batch(dailyEdit("0", { title: "changed" }))], d),
  );
  d.settings.ai.access = { daily: deny };
  assert.throws(() => read(d, "search_nook", q));
});

test("chat and Quick Ask distinguish life and work Kanban from drawing canvases", async () => {
  const { system, contextText } = await import("../src/ai/run");
  const prompt = system({ system: "" } as import("../src/model").Provider);
  assert.match(
    prompt,
    /生活Kanban, 生活看板, Life Kanban.*kind task, area life/,
  );
  assert.match(
    prompt,
    /工作Kanban, 工作看板, Work Kanban.*kind task, area work/,
  );
  assert.match(prompt, /Never scan canvases by default/);
  assert.match(prompt, /Do not discuss whiteboards/);
  const d = initial();
  const life = task("Pay rent", "life"),
    work = task("Pay supplier", "work");
  d.tasks.push(life, work);
  const refs = [life, work].map(({ title, id }) => ({
    kind: "task" as const,
    id,
    title,
  }));
  const context = contextText(refs, d);
  assert.match(context, /"area":"life"/);
  assert.match(context, /"area":"work"/);
  assert.doesNotMatch(context, /whiteboard/);
  d.settings.ai.access = { boards: deny };
  for (const t of [life, work]) {
    const result = read(d, "search_nook", {
      kind: "task",
      area: t.area,
      query: "pay",
    });
    assert.deepEqual(
      result.items.map((x: { id: string }) => x.id),
      [t.id],
    );
  }
});

test("whiteboard is the advertised tool kind, legacy calls and internal board links still work", async () => {
  const { contextText } = await import("../src/ai/run");
  for (const name of ["search_nook", "get_nook", "mutate_nook"]) {
    const schema = JSON.stringify(tools.find((t) => t.name === name)!.schema);
    assert.match(schema, /"whiteboard"/);
    assert.doesNotMatch(schema, /"board"/);
  }
  const d = initial();
  const p = prepare(
    [batch({ action: "create", kind: "whiteboard", name: "Life Kanban" })],
    d,
  );
  assert.equal(p.rows[0].kind, "board");
  const receipt = save(d, p);
  const { id, name } = d.boards[0];
  assert.equal(receipt.link, "nook://board/" + id);
  assert.equal(receipt.items[0].kind, "whiteboard");
  assert.deepEqual(receipt.modules, ["boards"]);
  assert.match(
    contextText([{ kind: "board", id, title: name }], d),
    /"kind":"whiteboard"/,
  );
  assert.equal(read(d, "search_nook", { query: name }).total, 0);
  for (const kind of ["board", "whiteboard"]) {
    assert.equal(read(d, "get_nook", { kind, id }).kind, "whiteboard");
    assert.equal(read(d, "search_nook", { kind, query: name }).items[0].id, id);
  }
  applyActions(d, {
    action: "update",
    kind: "board",
    id,
    name: "Legacy update",
  });
  const edit = { action: "update", kind: "whiteboard", id, name: "New update" };
  const preview = prepare([batch(edit)], d);
  d.settings.ai.access = { boards: deny };
  assert.throws(() => save(d, preview));
  assert.throws(() => read(d, "search_nook", { kind: "whiteboard" }));
  assert.throws(() => read(d, "get_nook", { kind: "whiteboard", id }));
  assert.throws(() => prepare([batch(edit)], d));
  assert.equal(d.boards[0].name, "Legacy update");
});
