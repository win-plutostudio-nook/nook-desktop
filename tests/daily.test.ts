import assert from "node:assert/strict";
import test from "node:test";
import { produce } from "immer";
import { initial, dayStart, localDay, task } from "../src/model";
import { addDaily, moveDaily, convertDaily } from "../src/dailyList";
import { maintain } from "../src/logic";
import { parseBackup } from "../src/validate";
import { dailyContext } from "../src/ai/brief";

const at = new Date(2026, 2, 8, 14).getTime();
const today = localDay(at),
  next = localDay(dayStart(at, 1));
test("daily lists store only dated titles, retain previous plans, undo moving back", () => {
  const d = initial();
  addDaily(d, today, ["  gym ", " ", "library", "errand"]);
  addDaily(d, next, ["swim"]);
  const [gym, library, errand, swim] = d.daily;
  assert.deepEqual(Object.keys(gym).sort(), ["created", "day", "id", "title"]);
  assert.equal(gym.title, "gym");
  moveDaily(d, library.id, today, gym.id);
  assert.equal(d.daily[0].title, "library");
  const moved = produce(d, (draft) => moveDaily(draft, gym.id, next, swim.id));
  assert.deepEqual(
    moved.daily.filter((x) => x.day === next).map((i) => i.title),
    ["gym", "swim"],
  );
  const edited = produce(moved, (draft) => {
    draft.daily.find((i) => i.id === gym.id)!.title = "run";
  });
  assert.equal(edited.daily.find((i) => i.sourceId === gym.id)!.title, "gym");
  const back = produce(edited, (draft) =>
    moveDaily(draft, gym.id, today, errand.id),
  );
  assert.equal(back.daily.length, 4);
  assert.deepEqual(
    back.daily.filter((i) => i.day === today).map((i) => i.title),
    ["library", "run", "errand"],
  );
});
test("completion recorded on actual date, conversion is idempotent, old plans never roll forward", () => {
  const d = initial();
  addDaily(d, today, ["a", "b", "c", "d"]);
  const [a, b, c, e] = d.daily;
  moveDaily(d, a.id, next);
  convertDaily(d, b.id, "life");
  convertDaily(d, b.id, "work");
  c.done = at;
  assert.equal(d.tasks.length, 1);
  assert.equal(d.tasks[0].area, "life");
  assert.deepEqual(dailyContext(d.daily, at), [
    { dailyList: today, title: "d" },
    { dailyList: next, title: "a" },
  ]);
  assert.equal(d.daily.find((i) => i.id === c.id)?.done, at);
  delete c.done;
  assert.equal(d.daily.find((i) => i.id === c.id)?.done, undefined);
  e.deleted = at;
  const later = dayStart(at, 32);
  maintain(d, later);
  assert.deepEqual(dailyContext(d.daily, later), []);
  assert.equal(
    d.daily.find((i) => i.id === e.id),
    undefined,
  );
  assert.equal(d.daily.find((i) => i.id === c.id)!.day, today);
});
test("old backups initialize empty lists; daily backup validates calendar dates and IDs", () => {
  const d = initial();
  const restore = () =>
    parseBackup(JSON.stringify({ data: d, files: {}, version: 1 })).data;
  const legacy = JSON.parse(JSON.stringify(d));
  delete legacy.daily;
  assert.deepEqual(
    parseBackup(JSON.stringify({ data: legacy, files: {}, version: 1 })).data
      .daily,
    [],
  );
  addDaily(d, today, ["a"]);
  moveDaily(d, d.daily[0].id, next);
  assert.deepEqual(restore().daily, d.daily);
  d.daily[0].day = "2026-02-30";
  assert.throws(restore);
  d.daily[0].day = today;
  d.tasks.push({ ...task("x", "life"), id: d.daily[0].id });
  assert.throws(restore, /重复/);
});
