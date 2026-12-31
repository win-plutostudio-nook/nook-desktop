import { expect, test, type Page } from "@playwright/test";
import { initial, task, move, note, board, uid, type Data } from "../src/model";

test.use({ timezoneId: "America/Toronto" });
const settings = (p: Page) =>
  p.getByRole("button", { name: "设置", exact: true }).click();

async function seed(p: Page, data: Data, files: Record<string, string> = {}) {
  await p.goto("/");
  await expect(p.locator(".dashboard")).toBeVisible();
  await p.evaluate(
    ({ data, files }) =>
      new Promise<void>((resolve, reject) => {
        const req = indexedDB.open("nook", 1);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction("entries", "readwrite");
          const s = tx.objectStore("entries");
          for (const [key, value] of Object.entries(data))
            s.put(JSON.stringify(value), "nook:" + key);
          for (const board of data.boards)
            s.put(JSON.stringify(board.scene), "scene:" + board.id);
          for (const [key, value] of Object.entries(files))
            s.put(value, "file:" + key);
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onabort = () => reject(tx.error);
        };
      }),
    { data, files },
  );
  await p.reload();
  await expect(p.locator(".dashboard")).toBeVisible();
}

async function stored(p: Page) {
  return p.evaluate(
    () =>
      new Promise<{ keys: IDBValidKey[]; trashDays: number }>(
        (resolve, reject) => {
          const req = indexedDB.open("nook", 1);
          req.onsuccess = () => {
            const db = req.result;
            const tx = db.transaction("entries");
            const store = tx.objectStore("entries");
            const keys = store.getAllKeys();
            const settings = store.get("nook:settings");
            tx.oncomplete = () => {
              db.close();
              resolve({
                keys: keys.result,
                trashDays: JSON.parse(settings.result).trashDays,
              });
            };
            tx.onabort = () => reject(tx.error);
          };
        },
      ),
  );
}

test("local midnight archives a late completion, preserving total, detail and restore", async ({
  page: p,
}) => {
  const data = initial();
  const start = Date.parse("2026-12-21T23:00:00-05:00");
  data.settings.archiveDays = 1;
  const row = task("午夜归档", "work");
  move(row, "done", start);
  data.tasks = [row];
  await p.clock.setFixedTime(start);
  await seed(p, data);
  await p.locator("nav").getByText("看板").click();
  await expect(p.locator(".nk-done")).toContainText(row.title);
  await p.clock.setFixedTime(start + 3600000);
  await p.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(p.locator(".nk-card")).toHaveCount(0);
  await p.getByTitle("历史").click();
  await expect(p.locator(".archive-title")).toContainText(row.title);
  await p.reload();
  await settings(p);
  await expect(p.getByLabel("自动归档").locator("option:checked")).toHaveText(
    "次日 00:00",
  );
  await p.getByText("归档与回收站").click();
  await expect(p.locator(".archive-window h3")).toContainText("2026-12-22");
  await p.locator(".archive-title").click();
  await expect(p.getByLabel("任务名称")).toHaveValue(row.title);
  await p.keyboard.press("Escape");
  await p.getByText("回到待办").click();
  await expect(p.locator(".history-list")).toContainText("暂无记录");
  await p.keyboard.press("Escape");
  await p.locator("nav").getByText("看板").click();
  await expect(p.locator(".nk-todo .nk-card")).toContainText(row.title);
});

test("archive windows a large day, scrolls to the oldest date, filters and searches", async ({
  page: p,
}) => {
  const data = initial();
  const now = Date.now();
  const count = 5000;
  data.tasks = Array.from({ length: count }, (_, i) => ({
    ...task("记录-" + i, i % 2 ? "work" : "life", "done"),
    done: now - 7 * 86400000 + i,
    archived: now - i - (i === count - 1 ? 86400000 : 0),
    body: i === count - 1 ? "Needle" : "",
  })).reverse();
  await p.setViewportSize({ width: 960, height: 600 });
  await seed(p, data);
  await settings(p);
  await p.getByText("归档与回收站").click();
  const rows = p.locator(".archive-entry");
  const list = p.locator(".history-list");
  await expect(rows.first().locator(".archive-title span")).toHaveText(
    "记录-0",
  );
  expect(await rows.count()).toBeLessThan(25);
  await list.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await expect(rows.last()).toContainText("记录-4999");
  await expect(rows.last()).toBeInViewport();
  expect(await rows.count()).toBeLessThan(25);
  await rows.last().locator(".archive-title").click();
  await expect(p.getByLabel("任务名称")).toHaveValue("记录-4999");
  await p.keyboard.press("Escape");
  await expect(rows.last()).toBeInViewport();
  await p.getByLabel("搜索归档").fill("needle");
  await expect(rows).toHaveCount(1);
  await p.locator(".archive-tools").getByText("生活").click();
  await expect(list).toContainText("没有匹配项");
  await p.locator(".archive-tools").getByText("工作").click();
  await expect(rows).toContainText("工作 · 完成");
  await p.getByLabel("搜索归档").clear();
  await expect(rows.first().locator(".archive-title span")).toHaveText(
    "记录-1",
  );
});

test("trash period changes preview all affected items, cancel, reconfirm and persist", async ({
  page: p,
}) => {
  const data = initial();
  const now = Date.parse("2026-12-22T12:00:00-05:00");
  const deleted = now - 4 * 86400000;
  const file = { id: uid(), name: "a", type: "text/plain", size: 1 };
  const shared = { ...file, id: uid() };
  const scene = board("草图");
  data.tasks = [
    { ...task("旧任务", "work"), deleted, files: [file, shared] },
    { ...task("保留", "life"), files: [shared] },
  ];
  data.notes = [{ ...note("旧随记"), deleted }];
  data.boards = [{ ...scene, deleted }];
  const plan = {
    kind: "event" as const,
    body: "",
    day: "2026-12-22",
    minutesBefore: [],
  };
  data.schedule = [
    {
      ...plan,
      id: uid(),
      title: "今天",
      created: deleted,
      deleted: now - 86400000 + 1000,
    },
    { ...plan, id: uid(), title: "保留日程", created: now, deleted: now },
  ];
  await p.clock.setFixedTime(now);
  await seed(p, data, { [file.id]: "YQ==", [shared.id]: "Yg==" });
  await settings(p);
  const period = p.getByLabel("回收站自动清理");
  await expect(period).toHaveValue("30");
  await expect(period.locator("option")).toHaveText([
    "1 天",
    "3 天",
    "7 天",
    "14 天",
    "30 天",
    "60 天",
    "90 天",
    "永不清理",
  ]);
  await period.selectOption("1");
  await expect(p.getByText("立即永久删除 3 项？")).toBeVisible();
  await p.getByRole("button", { name: "取消", exact: true }).click();
  await expect(period).toHaveValue("30");
  await period.selectOption("0");
  await expect(period).toHaveValue("0");
  // A raw browser reload bypasses the desktop app's close-and-flush handler.
  await expect.poll(async () => (await stored(p)).trashDays).toBe(0);
  await p.reload();
  await settings(p);
  await expect(period).toHaveValue("0");
  await period.selectOption("1");
  // Wait for the asynchronous retention preview before crossing the cutoff.
  await expect(p.getByText("立即永久删除 3 项？")).toBeVisible();
  await p.clock.setFixedTime(now + 1000);
  const confirm = p.getByRole("button", { name: "永久删除", exact: true });
  await confirm.click();
  await expect(p.getByText("立即永久删除 4 项？")).toBeVisible();
  await confirm.click();
  await expect(period).toHaveValue("1");
  await p.getByText("归档与回收站").click();
  await p.getByText("回收站 1").click();
  await expect(p.locator(".trash-list")).toContainText("保留日程");
  await expect(p.getByText("保留 1 天")).toBeVisible();
  const { keys } = await stored(p);
  expect(keys).toContain("file:" + shared.id);
  expect(keys).not.toContain("file:" + file.id);
  expect(keys).not.toContain("scene:" + scene.id);
  await p.reload();
  await settings(p);
  await expect(period).toHaveValue("1");
  await p.getByText("归档与回收站").click();
  await p.getByText("回收站 1").click();
  await p.getByText("恢复", { exact: true }).click();
  await expect(p.getByText("回收站为空")).toBeVisible();
});

test("English reminders wrap in pairs and keyboard menu labels fit", async ({
  page: p,
}, testInfo) => {
  const data = initial();
  data.settings.language = "en";
  data.settings.theme = "dark";
  data.tasks = [
    {
      ...task("Long title", "work"),
      due: Date.now() + 86400000,
      reminders: [10],
    },
  ];
  await p.setViewportSize({ width: 960, height: 600 });
  await seed(p, data);
  await p.locator("nav").getByText("Kanban").click();
  await p.locator(".nk-card").press("Shift+F10");
  const menu = p.locator(".nk-menu");
  await expect(menu.getByText("Add to whiteboard")).toBeVisible();
  await expect(menu.getByText("Archive")).toHaveCount(0);
  expect(
    await menu
      .locator("button")
      .evaluateAll((rows) =>
        rows.every(
          (row) =>
            row.scrollWidth <= row.clientWidth && row.clientHeight === 33,
        ),
      ),
  ).toBe(true);
  await menu.screenshot({
    path: testInfo.outputPath("menu.png"),
    animations: "disabled",
  });
  await p.keyboard.press("Escape");
  await p.locator(".nk-card").click();
  const labels = p.locator(".options label");
  await expect(labels).toHaveCount(4);
  const positions = () =>
    labels.evaluateAll((rows) =>
      rows.map((r) => r.getBoundingClientRect().top),
    );
  await expect(p.getByLabel("10 minutes before")).toBeChecked();
  await p.getByLabel("1 hour before").check();
  await expect(p.locator(".options input:checked")).toHaveCount(2);
  await p.locator("dialog").screenshot({
    path: testInfo.outputPath("reminders.png"),
    animations: "disabled",
  });
  expect(new Set(await positions()).size).toBe(1);
  await p.setViewportSize({ width: 510, height: 650 });
  await p.emulateMedia({ reducedMotion: "reduce" });
  const [a, b, c, d] = await positions();
  expect(a).toBe(b);
  expect(c).toBe(d);
  expect(c).toBeGreaterThan(a);
  expect(
    await p
      .locator(".options")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
});
