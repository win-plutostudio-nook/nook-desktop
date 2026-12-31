import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import {
  note,
  board,
  task,
  move,
  initial,
  dayStart,
  dueText,
  stages,
  areas,
} from "../src/model";
import { en } from "../src/en";
import { setLanguage, n } from "../src/i18n";
import { expiredTrash, groups, maintain, reminders } from "../src/logic";
import { parseBackup } from "../src/validate";
import {
  connect,
  insertReference,
  read,
  type Shape,
} from "../src/drawing/scene";
const at = new Date(2026, 2, 9, 12).getTime();
test("long-term clears optional deadline and notifications permanently", () => {
  const t = task("X", "work");
  t.due = at;
  t.reminders = [10, 0];
  move(t, "hold");
  assert.equal(t.due, at);
  assert.deepEqual(reminders([t]), []);
  move(t, "doing");
  assert.deepEqual(
    reminders([t]).map((r) => r.at),
    [at - 600000, at],
  );
  move(t, "long");
  move(t, "todo");
  assert.deepEqual(t.reminders, []);
  assert.equal(t.due, undefined);
});
test("each actionable task appears once, no future todo, paused or rejected tasks", () => {
  const list = [
    task("A", "work", "doing"),
    task("B", "life", "doing"),
    task("C", "life"),
    task("D", "work"),
    task("E", "life"),
    task("F", "life", "hold"),
    task("G", "work", "reject"),
    task("H", "life", "long"),
  ];
  [
    at - 2000,
    at + 30000,
    at + 25000,
    dayStart(at, 1),
    undefined,
    at - 1000,
    at - 1,
  ].forEach((d, i) => (list[i].due = d));
  const g = groups(list, at);
  assert.deepEqual(
    Object.values(g).map((a) => a.map((t) => t.title)),
    [["A"], ["B"], ["C"]],
  );
});
test("archive preserves completion dates, reopen clears them, trash is retained for 30 days", () => {
  const d = initial(),
    t = task("A", "life");
  d.tasks = [t];
  move(t, "done", at - 8 * 86400000);
  maintain(d, at);
  assert.ok(t.archived);
  assert.equal(t.done, at - 8 * 86400000);
  move(t, "todo");
  assert.equal(t.done, undefined);
  const n = note("### text");
  n.deleted = at;
  d.notes.push(n);
  maintain(d, at + 29 * 86400000);
  assert.equal(d.notes.length, 1);
  maintain(d, at + 30 * 86400000);
  assert.equal(d.notes.length, 0);
});
test("archive uses local dates across both DST changes and respects Never", () => {
  for (const date of [new Date(2026, 2, 8, 23), new Date(2026, 10, 1, 23)]) {
    for (const days of [1, 3, 7, 90]) {
      const now = date.getTime(),
        midnight = dayStart(now, days);
      const d = initial();
      const row = task("Late", "work");
      const next = task("Next", "life");
      move(row, "done", now);
      move(next, "done", dayStart(now, 1));
      d.tasks = [row, next];
      d.settings.archiveDays = 0;
      maintain(d, midnight);
      assert.equal(row.archived, undefined);
      d.settings.archiveDays = days;
      maintain(d, midnight - 1);
      assert.equal(row.archived, undefined);
      maintain(d, midnight);
      assert.equal(row.archived, midnight);
      assert.equal(next.archived, undefined);
      maintain(d, dayStart(midnight, 5));
      assert.equal(row.archived, midnight);
      assert.deepEqual(
        d.tasks.map((t) => t.done),
        [now, dayStart(now, 1)],
      );
    }
  }
});
test("trash preview and cleanup use elapsed time for all four kinds, or never", () => {
  const d = initial();
  const deleted = new Date(2026, 2, 7, 23).getTime();
  const rows = [
    task("task", "work"),
    note("note"),
    board("board"),
    { id: crypto.randomUUID(), created: deleted, name: "item" },
  ] as const;
  d.tasks.push({ ...rows[0], deleted }, task("keep", "life"));
  d.notes.push({ ...rows[1], deleted });
  d.boards.push({ ...rows[2], deleted });
  d.items.push({ ...rows[3], deleted });
  d.settings.trashDays = 0;
  maintain(d, deleted + 365 * 86400000);
  d.settings.trashDays = 1;
  const deadline = deleted + 86400000;
  maintain(d, deadline - 1);
  assert.equal(expiredTrash(d, 1, deadline - 1).size, 0);
  assert.deepEqual(
    expiredTrash(d, 1, deadline),
    new Set(rows.map((row) => row.id)),
  );
  maintain(d, deadline);
  assert.deepEqual(
    d.tasks.map((x) => x.title),
    ["keep"],
  );
  assert.equal(d.notes.length + d.boards.length + d.items.length, 0);
});
test("older backups use 30 days, Never survives export, unsupported periods fail import", () => {
  const data = initial();
  assert.equal(data.settings.trashDays, 30);
  const raw = (trashDays?: number) =>
    JSON.stringify({
      version: 1,
      data: { ...data, settings: { ...data.settings, trashDays } },
      files: {},
    });
  assert.equal(parseBackup(raw()).data.settings.trashDays, 30);
  assert.equal(parseBackup(raw(0)).data.settings.trashDays, 0);
  assert.throws(() => parseBackup(raw(-1)));
  assert.throws(() => parseBackup(raw(5)));
});
test("font preference survives backup and defaults to handwriting for older data", () => {
  const data = initial();
  assert.equal(data.settings.font, "hand");
  const restore = (font?: string) =>
    parseBackup(
      JSON.stringify({
        version: 1,
        data: { ...data, settings: { ...data.settings, font } },
        files: {},
      }),
    ).data.settings.font;
  assert.equal(restore(), "hand");
  assert.equal(restore("system"), "system");
  assert.throws(() => restore("unknown"));
});
test("1.0 backups default to a hidden Mac menu icon", () => {
  const data = initial();
  const raw = JSON.stringify({ version: 1, data, files: {} }, (key, value) =>
    key === "menuBar" ? undefined : value,
  );
  assert.equal(parseBackup(raw).data.settings.menuBar, false);
});
test("backup rejects dangling attachments and invalid stages before restore", () => {
  const data = initial();
  const t = task("ok", "work");
  data.tasks.push(t);
  const raw = () => JSON.stringify({ version: 1, data, files: {} });
  assert.deepEqual(parseBackup(raw()).data, data);
  assert.throws(() => parseBackup(raw().replace('"todo"', '"other"')));
  t.files.push({
    id: crypto.randomUUID(),
    name: "a",
    size: 1,
    type: "text/plain",
  });
  assert.throws(() => parseBackup(raw()));
});
test("whiteboard connectors track moved targets and references retain the source ID", () => {
  const items: Shape[] = [
    { id: "a", x: 0, y: 0, w: 10, h: 10, kind: "rect" },
    { id: "b", x: 30, y: 0, w: 10, h: 10, kind: "rect" },
    { id: "c", x: 0, y: 0, w: 1, h: 0, from: "a", to: "b", kind: "arrow" },
  ];
  assert.equal(connect(items)[2].w, 20);
  items[1].x += 15;
  assert.equal(connect(items)[2].w, 35);
  assert.equal(
    read(insertReference(null, "task", "abc")).items[0].value,
    "abc",
  );
});
test("every Chinese UI string, stage, area and desktop error has English", () => {
  const cjk = /[一-鿿]/;
  const keys = new Set<string>([
    ...Object.values(stages),
    ...Object.values(areas),
  ]);
  const sources = readdirSync("src", { recursive: true, encoding: "utf8" })
    .filter((f) => /\.tsx?$/.test(f) && f !== "en.ts")
    .map((f) => readFileSync("src/" + f, "utf8"));
  for (const text of sources)
    for (const [, key] of text.matchAll(/\b(?:t|tr|n|plural)\(\s*"([^"]+)"/g))
      if (cjk.test(key)) keys.add(key);
  for (const file of ["updates.rs", "ai.rs"])
    for (const [, key] of readFileSync(
      "src-tauri/src/" + file,
      "utf8",
    ).matchAll(/"([^"]+)"/g))
      if (cjk.test(key)) keys.add(key);
  keys.add("保存失败，已停止更新");
  assert.ok(keys.size > 150);
  assert.deepEqual(
    [...keys].filter((k) => !(k in en)),
    [],
  );
});
test("dates and counts follow the chosen language", () => {
  Object.assign(globalThis, { document: { documentElement: {}, title: "" } });
  const t = task("X", "work");
  t.due = dayStart(at, 1) + 9 * 3600000;
  setLanguage("en");
  assert.equal(dueText(t, at), "Tomorrow 09:00");
  t.due = new Date(2026, 3, 2).getTime();
  t.dateOnly = true;
  assert.equal(dueText(t, at), "Apr 2");
  t.due = new Date(2027, 0, 5).getTime();
  assert.equal(dueText(t, at), "Jan 5, 2027");
  assert.equal(n("{n} 项", 1), "1 task");
  assert.equal(n("{n} 项", 3), "3 tasks");
  assert.equal(n("{n} 天", 7), "7 days");
  setLanguage("zh");
  assert.equal(dueText(t, at), "2027年1月5日");
  assert.equal(n("{n} 项", 3), "3 项");
});
