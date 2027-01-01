import { strict as assert } from "node:assert";
import test from "node:test";
import {
  initial,
  backupVersion,
  localDay,
  note,
  task,
  time,
  uid,
  type Loan,
  type ScheduleEntry,
} from "../src/model";
import {
  at,
  complete,
  currentSlot,
  editEntry,
  conflicts,
  nextDates,
  occurrences,
  shift,
} from "../src/planner";
import { alarmsFor } from "../src/alarms";
import { parseAmount, totals } from "../src/finance";
import {
  allowed,
  quickContext,
  selectedRefs,
  setQuickRefs,
} from "../src/access";
import { briefInput, parseLines } from "../src/ai/brief";
import { migrateShopping } from "../src/migrations";
import { parseBackup } from "../src/validate";
import { maintain } from "../src/logic";
import { insertReference } from "../src/drawing/scene";

function reminder(): ScheduleEntry {
  return {
    id: uid(),
    created: 1,
    title: "Filters",
    day: "2028-01-31",
    body: "",
    kind: "reminder",
    time: "08:30",
    minutesBefore: [0],
    repeat: { unit: "month", interval: 1 },
  };
}
function loan(): Loan {
  return {
    id: uid(),
    created: 1,
    title: "January",
    platform: "Bank",
    currency: "CAD",
    body: "",
    alarm: { daysBefore: 1, time: "09:00" },
    installments: [
      { id: uid(), amount: 20001, paid: 20000, day: "2028-01-31", paidAt: 3 },
      { id: uid(), amount: 30000, day: "2028-02-29", estimated: true },
    ],
  };
}
test("anchor dates, leap years, inclusive ends, no overdue accumulation", () => {
  const e = reminder();
  e.repeat!.until = "2028-03-31";
  const rows = occurrences([e], "2028-01-01", "2029-01-01");
  assert.deepEqual(
    rows.map((r) => [r.day, r.projected]),
    [
      ["2028-01-31", false],
      ["2028-02-29", true],
      ["2028-03-31", true],
    ],
  );
  complete(e, at(e.day));
  assert.equal(currentSlot(e).day, "2028-02-29");
  editEntry(e, { ...currentSlot(e), title: "New", repeat: e.repeat }, false);
  complete(e, at("2028-02-29", "23:50"));
  assert.equal(currentSlot(e).day, "2028-03-31");
  assert.equal(e.history![0].title, "Filters");
  complete(e, at("2028-05-03"));
  assert.ok(e.completed);
  assert.equal(e.history!.length, 3);
  assert.equal(occurrences([e], "2028-01-01", "2029-01-01").length, 0);
  assert.equal(
    shift("2028-02-29", { unit: "year", interval: 1 }, 4),
    "2032-02-29",
  );
});
test("one edit preserves the original series; cross-day choices skip missed dates or reset", () => {
  const e = reminder();
  editEntry(
    e,
    { ...currentSlot(e), title: "Only", day: "2028-02-03", time: "19:00" },
    true,
  );
  assert.equal(nextDates(e, at("2028-02-03")).ask, false);
  complete(e, at("2028-02-03"));
  assert.equal(e.history![0].time, "19:00");
  assert.equal(currentSlot(e).time, "08:30");
  assert.equal(currentSlot(e).day, "2028-02-29");
  const now = at("2028-04-05");
  assert.deepEqual(nextDates(e, now), {
    ask: true,
    keep: "2028-04-30",
    reset: "2028-05-05",
  });
  complete(e, now, true);
  assert.equal(currentSlot(e).day, "2028-05-05");
  assert.equal(e.history!.length, 2);
  complete(e, at("2028-05-05"));
  assert.equal(currentSlot(e).day, "2028-06-05");
});
test("overnight events include the next calendar day and detect overlaps but allow back to back", () => {
  const e: ScheduleEntry = {
    ...reminder(),
    kind: "event",
    time: "23:30",
    endDay: "2028-02-01",
    endTime: "00:30",
  };
  const other: ScheduleEntry = {
    ...e,
    id: uid(),
    repeat: undefined,
    day: "2028-03-01",
    time: "00:15",
    endTime: "00:45",
    endDay: undefined,
  };
  assert.equal(occurrences([e], other.day, other.day)[0].endDay, other.day);
  assert.deepEqual(conflicts([e], other), [e]);
  other.time = "00:30";
  assert.deepEqual(conflicts([e], other), []);
});
test("all day notices preserve local clocks including DST, loan alerts respect paid balances, reminders schedule only the outstanding slot", () => {
  const d = initial();
  const e = reminder();
  e.day = "2026-03-08";
  delete e.time;
  e.minutesBefore = [1440, 1440];
  d.schedule = [e];
  d.loans = [loan()];
  const rows = alarmsFor(d, at("2026-03-01"));
  assert.equal(rows.length, 3);
  assert.equal(localDay(rows[0].at), "2026-03-07");
  assert.equal(time(rows[0].at), "09:00");
  assert.equal(rows[1].at, at("2028-01-30"));
  d.loans[0].installments[0].paid = 20001;
  e.deleted = 1;
  assert.equal(alarmsFor(d, 0).length, 1);
});
test("parse hundredths without rounding, range and currency totals isolate partial payments and estimates", () => {
  assert.equal(parseAmount("33.19"), 3319);
  assert.equal(parseAmount("33.1"), 3310);
  for (const raw of ["", "-0.05", "1.009", "Infinity", "4e8"])
    assert.equal(parseAmount(raw), undefined);
  const a = loan(),
    b = loan();
  b.currency = "CNY";
  assert.deepEqual(
    totals([a, b], "2028-01-31", "2028-01-31"),
    ["CAD", "CNY"].map((currency) => ({
      currency,
      total: 20001,
      paid: 20000,
      remaining: 1,
      estimated: 0,
    })),
  );
  a.deleted = 1;
  assert.deepEqual(totals([a, b]), [
    {
      currency: "CNY",
      total: 50001,
      remaining: 30001,
      paid: 20000,
      estimated: 30000,
    },
  ]);
});
test("legacy Shopping migrates once and keeps trashed entries independently restorable", () => {
  const d = initial();
  d.settings.language = "en";
  d.items = [
    { id: uid(), created: 1, name: "Tea" },
    { id: uid(), created: 2, name: "Apple", bought: 3 },
    { id: uid(), created: 4, name: "Old", deleted: 5 },
  ];
  const saved = JSON.stringify({
    version: 1,
    data: { ...d, loans: undefined, schedule: undefined },
    files: {},
  });
  const rows = parseBackup(saved).data;
  assert.deepEqual(rows.items, []);
  assert.equal(rows.notes[0].body, "- [ ] Tea\n- [x] Apple");
  assert.equal(rows.notes[1].deleted, 5);
  assert.equal(migrateShopping(rows), false);
  assert.equal(rows.notes.length, 2);
});
test("planner backup roundtrip, invalid payments and recurrence rejected, cleanup unlinks deleted notes", () => {
  const d = initial(),
    n = note("body"),
    e = reminder(),
    l = loan();
  d.loans = [l];
  d.schedule = [e];
  d.notes = [n];
  e.noteIds = [n.id];
  d.boards = [
    {
      id: uid(),
      name: "Home",
      created: 1,
      updated: 2,
      scene: insertReference(null, "schedule", e.id),
    },
  ];
  d.settings.ai.access = { calendar: { chat: true, brief: false } };
  const restore = () =>
    parseBackup(JSON.stringify({ version: backupVersion, data: d, files: {} }))
      .data;
  assert.deepEqual(restore(), d);
  assert.throws(() =>
    parseBackup(
      JSON.stringify({
        version: backupVersion,
        data: { ...d, loans: undefined },
        files: {},
      }),
    ),
  );
  e.repeat!.interval = 0;
  assert.throws(restore);
  e.repeat!.interval = 1;
  l.installments[0].paid = 30000;
  assert.throws(restore);
  l.installments[0].paid = 1;
  n.deleted = 2;
  l.deleted = 2;
  maintain(d, at("2028-01-01"));
  assert.equal(d.loans.length, 0);
  assert.deepEqual(e.noteIds, []);
});
test("independent AI permissions and stable source indices for inline references", () => {
  const d = initial();
  d.settings.ai.on = true;
  const e = reminder(),
    l = loan(),
    n = note("confidential");
  d.notes = [n];
  d.schedule = [e];
  d.loans = [l];
  d.tasks = [task("job", "work")];
  d.settings.ai.access = {
    work: { chat: false, brief: false },
    calendar: { chat: false, brief: true },
  };
  assert.equal(allowed(d.settings.ai, "repayments", "chat"), false);
  const clear = setQuickRefs([{ kind: "schedule", id: e.id }]);
  const clear2 = setQuickRefs([{ kind: "loan", id: l.id }]);
  assert.equal(quickContext(d, selectedRefs()).length, 0);
  clear2();
  assert.equal(quickContext(d, selectedRefs()).length, 0);
  clear();
  assert.deepEqual(selectedRefs(), []);
  const a = briefInput(d, at("2028-01-30"));
  assert.doesNotMatch(JSON.stringify(a.rows), /job|confidential|Bank/);
  assert.deepEqual(parseLines("[1] Replace\n[2] Check", a.sources).links, [
    [{ kind: "schedule", id: e.id }],
    [],
  ]);
  d.settings.ai.access.repayments = { brief: true, chat: false };
  assert.match(JSON.stringify(briefInput(d, at("2028-01-30")).rows), /Bank/);
  e.completed = 1;
  assert.doesNotMatch(
    JSON.stringify(briefInput(d, at("2028-01-30")).rows),
    /Filters/,
  );
});
test("a digest hides adjacent, grouped, invalid and duplicate source markers without changing titles", () => {
  const first = { kind: "task" as const, id: "a" };
  const other = { kind: "loan" as const, id: "b" };
  const sources = Array.from({ length: 38 }, (_, i) =>
    i === 35 ? first : i > 35 ? other : null,
  );
  const { lines, links } = parseLines(
    "[36][37][38] 今天还款\n- [ ] [37] [1] [36] 合同 [2027]\n• 【37、36】 明天\n[36, 37] Read [draft]\n[0][999] 无来源\n[1] NONE\n[2][1]",
    sources,
  );
  assert.deepEqual(lines, [
    "今天还款",
    "合同 [2027]",
    "明天",
    "Read [draft]",
    "无来源",
  ]);
  assert.deepEqual(links, [
    [first, other],
    [other, first],
    [other, first],
    [first, other],
    [],
  ]);
});

test("the old digest cache keeps the first approved link and recovers remaining sources once", () => {
  const first = { kind: "task" as const, id: "a" };
  const other = { kind: "schedule" as const, id: "b" };
  const sources = [first, other, null];
  const value = parseLines("[2][1] 准备\n[1] 复查\n已取消", sources, [
    first,
    null,
    { kind: "note", id: "revoked" },
  ]);
  assert.deepEqual(value, {
    lines: ["准备", "复查", "已取消"],
    links: [[first, other], [first], []],
  });
  assert.deepEqual(
    parseLines(value.lines.join("\n"), sources, value.links),
    value,
  );
});

test("local brief keeps only future plans from ended events and resolves actual calendar slots", () => {
  const d = initial();
  const day = "2027-01-01";
  const entries: Partial<ScheduleEntry>[] = [
    { title: "Old event", day: "2026-12-30", body: "15:00 Old plan" },
    {
      title: "Ended",
      time: "08:00",
      endTime: "09:00",
      body: "08:00 Past plan，预计 11:30 左右去取书。明天 13:00 不属于今天。其他笔记。下午三点配送；下午3点半还书；16:30-17:00 取件；2027-01-02 18:00 next day；Call at 2 PM",
    },
    {
      title: "At boundary",
      time: "09:00",
      endTime: "10:54",
      body: "10:54 expired",
    },
    { title: "Ongoing", time: "08:00", endTime: "11:00" },
    { title: "No end", time: "06:00" },
    { title: "All day" },
    {
      title: "Overnight",
      day: "2026-12-31",
      time: "23:00",
      endDay: "2027-01-01",
      endTime: "12:00",
    },
    {
      title: "Monthly",
      day: "2026-09-01",
      time: "14:00",
      repeat: { unit: "month", interval: 1 },
    },
    {
      title: "Series finished",
      day: "2026-12-01",
      repeat: { unit: "day", interval: 1, until: "2026-12-31" },
    },
    { title: "Still due", kind: "reminder", day: "2026-12-12" },
    {
      title: "First reminder",
      kind: "reminder",
      day: "2026-12-01",
      next: "2026-12-27",
      once: {
        title: "Rescheduled",
        day: "2027-01-02",
        body: "",
        time: "09:00",
        minutesBefore: [],
      },
    },
    { title: "Completed", kind: "reminder", completed: 1 },
  ];
  d.schedule = entries.map((row) => ({
    ...reminder(),
    day,
    time: undefined,
    repeat: undefined,
    kind: "event",
    ...row,
  }));
  const input = briefInput(d, at(day, "10:54"));
  const rows = input.rows as {
    title?: string;
    day?: string;
    endTime?: string;
    type?: string;
  }[];
  const text = JSON.stringify(rows);
  assert.doesNotMatch(
    text,
    /Old event|Old plan|Ended|At boundary|Past plan|expired|不属于今天|其他笔记|Series finished|First reminder|Completed/,
  );
  assert.match(text, /11:30 左右去取书/);
  assert.match(text, /下午三点配送/);
  assert.match(text, /下午3点半还书/);
  assert.match(text, /16:30-17:00 取件/);
  assert.match(text, /Call at 2 PM/);
  assert.doesNotMatch(text, /next day/);
  for (const title of [
    "Ongoing",
    "No end",
    "All day",
    "Overnight",
    "Monthly",
    "Still due",
    "Rescheduled",
  ])
    assert.ok(
      rows.some((row) => row.title === title),
      title,
    );
  assert.equal(rows.find((row) => row.title === "Monthly")?.day, "2027-01-01");
  assert.equal(rows.find((row) => row.title === "Overnight")?.endTime, "12:00");
  assert.equal(
    rows.find((row) => row.title === "Rescheduled")?.day,
    "2027-01-02",
  );
  const plan = rows.findIndex((row) => JSON.stringify(row).includes("去取书"));
  assert.deepEqual(input.sources[plan], {
    kind: "schedule",
    id: d.schedule[1].id,
  });
  assert.equal(rows.find((r) => r.title === "Still due")?.type, "reminder");
  const late = JSON.stringify(briefInput(d, at(day, "23:59")).rows);
  assert.match(late, /No end/);
  assert.doesNotMatch(late, /去取书|配送|还书|取件|Call at|Ongoing|Overnight/);
  assert.doesNotMatch(
    JSON.stringify(briefInput(d, at("2027-01-02", "00:00")).rows),
    /No end|All day/,
  );
});
