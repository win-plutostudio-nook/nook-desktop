import assert from "node:assert/strict";
import test from "node:test";
import { task, initial, move, note } from "../src/model";
import { maintain, reminders } from "../src/logic";
import { parseDateInput, parseTimeInput } from "../src/scheduleInput";
import { parseBackup } from "../src/validate";
import { migrateLegacyTasks } from "../src/migrations";

process.env.TZ = "America/Toronto";
const stamp = (day: string, hour = "09:30") =>
  new Date(day + "T" + hour).getTime();

test("typed dates reject rollover and respect the date range", () => {
  assert.equal(parseDateInput(""), "");
  assert.equal(parseDateInput("2028-02-29", "2028-02-29"), "2028-02-29");
  assert.equal(parseDateInput("9999-12-31"), "9999-12-31");
  assert.equal(parseDateInput("2028-02-28", "2028-02-29"), undefined);
  for (const raw of [
    "1969-12-31",
    "2027-02-29",
    "2028-04-31",
    "2028-01-",
    "2028-13-01",
  ])
    assert.equal(parseDateInput(raw), undefined);
});
test("typed clock accepts every minute with and without a colon", () => {
  assert.equal(parseTimeInput(""), "");
  for (let hour = 0; hour < 24; hour++)
    for (let minute = 0; minute < 60; minute++) {
      const value = [hour, minute]
        .map((n) => String(n).padStart(2, "0"))
        .join(":");
      assert.equal(parseTimeInput(value), value);
      assert.equal(parseTimeInput(value.replace(":", "")), value);
    }
  for (const raw of ["24:00", "18:60", "12:3", "12:30 PM", "12345", "-1:30"])
    assert.equal(parseTimeInput(raw), undefined);
});
test("native reminders use calendar days and exact minutes independently and deduplicate instants", () => {
  const t = { ...task("Read", "work"), due: stamp("2027-03-14") };
  t.reminders = [1440, 0];
  t.alarmTimes = [
    { daysBefore: 1, time: "09:30" },
    { daysBefore: 0, time: "09:30" },
    { daysBefore: 0, time: "10:00" },
  ];
  const alarms = reminders([t]);
  assert.deepEqual(
    alarms.map((a) => ("minutes" in a ? a.minutes : null)),
    [1440, 1380, 0, -30],
  );
  assert.equal(alarms[1].at, stamp("2027-03-13"));
  assert.equal(new Set(alarms.map((a) => a.key)).size, 4);
  move(t, "done");
  assert.deepEqual(reminders([t]), []);
});

test("date-only reminders keep the due day and never create another task", () => {
  const d = initial();
  d.tasks = [
    {
      ...task("Read", "work"),
      due: stamp("2027-01-01", "23:59:59.999"),
      dateOnly: true,
      alarmTimes: [
        { daysBefore: 0, time: "08:30" },
        { daysBefore: 0, time: "09:00" },
      ],
    },
  ];
  assert.deepEqual(
    reminders(d.tasks).map((x) => x.at),
    [stamp("2027-01-01", "08:30"), stamp("2027-01-01", "09:00")],
  );
  maintain(d, stamp("2027-12-31"));
  assert.equal(d.tasks.length, 1);
});

test("date-only alarms ignore legacy offsets and keep local times across DST", () => {
  const t = {
    ...task("Review", "life"),
    dateOnly: true,
    due: stamp("2027-03-14", "23:59:59.999"),
    reminders: [0, 10, 60, 1440, 31],
    alarmTimes: [
      { daysBefore: 0, time: "09:00" },
      { daysBefore: 1, time: "09:00" },
      { daysBefore: 1, time: "09:00" },
    ],
  };
  const alarms = reminders([t]);
  assert.deepEqual(
    alarms.map(({ title, key, ...alarm }) => alarm),
    [
      { at: stamp("2027-03-13", "09:00"), dueDay: "2027-03-14", daysBefore: 1 },
      { at: stamp("2027-03-14", "09:00"), dueDay: "2027-03-14", daysBefore: 0 },
    ],
  );
  assert.equal(alarms[1].at - alarms[0].at, 23 * 3600000);
  const timed = {
    ...t,
    dateOnly: false,
    due: stamp("2027-03-14", "12:00"),
    reminders: [],
  };
  assert.deepEqual(
    reminders([timed]).map((a) => a.key),
    alarms.map((a) => a.key),
  );
});

test("startup and backup migration remove only date-only offsets, including in trash", () => {
  const data = initial();
  const legacy = {
    ...task("Review", "work"),
    dateOnly: true,
    due: stamp("2027-04-01", "23:59:59.999"),
    reminders: [0, 10, 60, 1440, 31],
    alarmTimes: [{ daysBefore: 2, time: "08:15" }],
  };
  const timed = {
    ...legacy,
    id: crypto.randomUUID(),
    dateOnly: false,
    due: stamp("2027-04-01"),
  };
  const deleted = { ...legacy, id: crypto.randomUUID(), deleted: 100 };
  data.tasks = [legacy, deleted, timed];
  const restored = parseBackup(JSON.stringify({ version: 1, data, files: {} }));
  const expected = [
    { ...legacy, reminders: [] },
    { ...deleted, reminders: [] },
    timed,
  ];
  assert.deepEqual(restored.data.tasks, expected);
  assert.equal(migrateLegacyTasks(data.tasks), true);
  assert.deepEqual(data.tasks, expected);
  assert.equal(migrateLegacyTasks(data.tasks), false);
  for (const invalid of [-1, 525601, 0.5, "10"]) {
    const bad = { ...data, tasks: [{ ...legacy, reminders: [invalid] }] };
    assert.throws(() =>
      parseBackup(JSON.stringify({ version: 1, data: bad, files: {} })),
    );
  }
});

test("old backups retain history, attachments and deletion times, and retire open tasks once", () => {
  const data = initial();
  const n = note("Details");
  data.notes.push(n);
  const file = {
    id: crypto.randomUUID(),
    name: "read.txt",
    size: 1,
    type: "text/plain",
  };
  const files = { ["file:" + file.id]: "YQ==" };
  const anchor = stamp("2025-01-01");
  const rows = (
    ["todo", "doing", "hold", "reject", "done", "done", "todo"] as const
  ).map((stage, i) => ({
    ...task("Read", "work", stage),
    due: i ? stamp("2090-01-01") + i * 86400000 : anchor,
    files: [file],
    noteIds: [n.id],
    reminders: [10],
    alarmTimes: [{ daysBefore: 1, time: "19:00" }],
  }));
  rows[5].archived = Date.now();
  rows[6].deleted = Date.now() - 12345;
  const recurrence = { freq: "daily", interval: 1 };
  const standalone = task("Read", "work");
  const single = { ...task("Legacy", "life"), due: anchor };
  const legacy = { ...single, recurrence };
  data.tasks = [
    ...rows.map((row, occurrence) => ({
      ...row,
      recurrence,
      occurrence,
      seriesId: rows[0].id,
      seriesStart: 0,
      seriesAnchor: anchor,
      seriesTail: occurrence === rows.length - 1,
    })),
    standalone,
    legacy,
  ];
  const before = Date.now();
  const restored = parseBackup(JSON.stringify({ version: 1, data, files }));
  const after = Date.now();
  const deleted = restored.data.tasks[0].deleted!;
  assert.ok(deleted >= before && deleted <= after);
  assert.deepEqual(restored.data.tasks, [
    ...rows.slice(0, 4).map((row) => ({ ...row, deleted })),
    ...rows.slice(4),
    standalone,
    { ...single, deleted },
  ]);
  assert.deepEqual(restored.files, files);
  assert.deepEqual(restored.data.notes, [n]);
  assert.deepEqual(reminders(restored.data.tasks), []);
  delete restored.data.tasks[0].deleted;
  const again = parseBackup(JSON.stringify({ version: 1, ...restored }));
  assert.deepEqual(again, restored);
  assert.equal(reminders(again.data.tasks).length, 2);
});
