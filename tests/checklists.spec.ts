import { test, expect, type Page } from "@playwright/test";
import {
  board,
  initial,
  localDay,
  note,
  uid,
  type Data,
  type ScheduleEntry,
} from "../src/model";

async function seed(p: Page, d: Data) {
  await p.goto("/");
  await expect(p.locator(".daily")).toBeVisible();
  await p.evaluate(
    (d) =>
      new Promise<void>((yes, no) => {
        const req = indexedDB.open("nook", 1);
        req.onsuccess = () => {
          const tx = req.result.transaction("entries", "readwrite");
          for (const [k, v] of Object.entries(d))
            tx.objectStore("entries").put(JSON.stringify(v), "nook:" + k);
          for (const b of d.boards)
            tx.objectStore("entries").put(
              JSON.stringify(b.scene),
              "scene:" + b.id,
            );
          tx.oncomplete = () => {
            req.result.close();
            yes();
          };
          tx.onabort = () => no(tx.error);
        };
      }),
    d,
  );
  await p.reload();
  await expect(p.locator(".daily")).toBeVisible();
}
const stored = <K extends "notes" | "daily" | "tasks" | "schedule">(
  p: Page,
  key: K,
) =>
  p.evaluate(
    (key) =>
      new Promise<unknown>((yes) => {
        const req = indexedDB.open("nook", 1);
        req.onsuccess = () => {
          const get = req.result
            .transaction("entries")
            .objectStore("entries")
            .get("nook:" + key);
          get.onsuccess = () => {
            req.result.close();
            yes(JSON.parse(get.result ?? "[]"));
          };
        };
      }),
    key,
  ) as Promise<Data[K]>;
const nav = (p: Page, name: string) =>
  p.locator("nav").getByText(name, { exact: true }).click();
const rows = (p: Page) => p.locator(".nn-read .ck-row > .ck-box");
const adder = (p: Page) =>
  p.locator(".nn-read").getByLabel("添加清单项", { exact: true });
async function send(p: Page, row: string, item: string, group?: string) {
  await p.getByRole("button", { name: "移到… " + row, exact: true }).focus();
  await p.keyboard.press("Enter");
  const menu = p.getByRole("menu", { name: row });
  await (group ? menu.getByRole("group").filter({ hasText: group }) : menu)
    .getByRole("menuitem", { name: item, exact: true })
    .click();
}

test("check, keep adding and clear with undo, leaving the rest of the note alone", async ({
  page: p,
}) => {
  const body = [
    "## 周末",
    "",
    "- [ ] 牛奶",
    "  - [ ] 燕麦奶",
    "- [x] 鸡蛋",
    "",
    "```",
    "- [ ] 代码",
    "```",
    "",
    "记得带袋子",
  ].join("\n");
  const d = initial();
  d.notes = [note(body)];
  await seed(p, d);
  await nav(p, "随记");
  await expect(rows(p)).toHaveCount(3);
  await p.getByRole("checkbox", { name: "燕麦奶" }).press("Space");
  await expect(p.getByRole("checkbox", { name: "燕麦奶" })).toBeChecked();
  await expect(p.getByRole("checkbox", { name: "燕麦奶" })).toBeFocused();
  await expect(p.getByRole("checkbox", { name: "牛奶" })).not.toBeChecked();
  await p.getByRole("checkbox", { name: "鸡蛋" }).click();
  await p.getByRole("checkbox", { name: "鸡蛋" }).click();
  await adder(p).fill("面包");
  await adder(p).press("Enter");
  await expect(adder(p)).toBeFocused();
  await p.keyboard.type("5*3*2 电池");
  await p.keyboard.press("Enter");
  // Words left in the field are kept when attention moves on.
  await adder(p).fill("苹果");
  await p.getByRole("button", { name: "清除已勾选 2 项" }).click();
  await expect(rows(p)).toHaveCount(4);
  const [cleared] = await stored(p, "notes");
  expect(cleared.body).toBe(
    body
      .replace("\n  - [ ] 燕麦奶\n- [x] 鸡蛋", "\n- [ ] 面包")
      .replace("面包", "面包\n- [ ] 5*3*2 电池\n- [ ] 苹果"),
  );
  await p.locator(".ck-undo button").click();
  await expect(rows(p)).toHaveCount(6);
  await expect(p.locator(".ck-undo")).toHaveCount(0);
  await p.reload();
  await nav(p, "随记");
  await expect(p.getByRole("checkbox", { name: "鸡蛋" })).toBeChecked();
  await expect(p.locator(".nn-read pre")).toContainText("- [ ] 代码");
});

test("a plain note and a new note both become checklists without ceremony", async ({
  page: p,
}) => {
  const d = initial();
  d.notes = [note("想法")];
  await seed(p, d);
  await nav(p, "随记");
  await adder(p).click();
  await p.keyboard.type("第一");
  await p.keyboard.press("Enter");
  await expect(rows(p)).toHaveCount(1);
  await expect(adder(p)).toBeFocused();
  await p.keyboard.type("第二");
  await p.keyboard.press("Enter");
  expect((await stored(p, "notes"))[0].body).toBe(
    "想法\n\n- [ ] 第一\n- [ ] 第二",
  );
  const quick = p.locator("aside .nn-editor");
  await quick.getByTitle("清单", { exact: true }).click();
  await expect(quick.locator("textarea")).toHaveValue("- [ ] ");
  await p.keyboard.type("护照");
  await p.keyboard.press("Enter");
  await p.keyboard.type("车票");
  await p.keyboard.press("Enter");
  await p.keyboard.press("Enter");
  await p.keyboard.type("周五走");
  await expect(quick.locator("textarea")).toHaveValue(
    "- [ ] 护照\n- [ ] 车票\n周五走",
  );
  await p.keyboard.press("Control+Enter");
  await expect(p.getByRole("checkbox", { name: "护照" })).toBeVisible();
  // Reading in focus mode keeps the same working list.
  await p.getByTitle("专注阅读").click();
  const focus = p.locator("dialog");
  await focus.getByRole("checkbox", { name: "护照" }).click();
  await expect(focus.getByRole("checkbox", { name: "护照" })).toBeChecked();
  await p.keyboard.press("Escape");
  await expect(
    p.locator(".nn-read").getByRole("checkbox", { name: "护照" }),
  ).toBeChecked();
});

test("rows move to the daily list, a task or a reminder and never show twice", async ({
  page: p,
}) => {
  const d = initial();
  const n = note(
    "- [ ] 寄信\n- [ ] 报告\n  - [ ] 图表\n- [ ] 体检\n- [ ] 散步",
  );
  n.title = "本周";
  d.notes = [n];
  await seed(p, d);
  await nav(p, "随记");
  await send(p, "寄信", "明天", "清单");
  await expect(rows(p)).toHaveCount(4);
  await p.locator(".ck-undo button").click();
  await expect(rows(p)).toHaveCount(5);
  expect(await stored(p, "daily")).toHaveLength(0);
  expect((await stored(p, "notes"))[0].body).toBe(n.body);
  await send(p, "寄信", "今天", "清单");
  await send(p, "报告", "工作", "任务");
  await send(p, "体检", "提醒…");
  await p.getByRole("dialog").getByRole("button", { name: "保存" }).click();
  await expect(rows(p)).toHaveCount(1);
  await expect(p.locator(".nn-row")).not.toContainText("寄信");
  const [task] = await stored(p, "tasks");
  expect(task).toMatchObject({
    title: "报告",
    body: "- [ ] 图表",
    area: "work",
    noteIds: [n.id],
  });
  const [entry] = await stored(p, "schedule");
  expect(entry).toMatchObject({
    kind: "reminder",
    title: "体检",
    time: "09:00",
    minutesBefore: [0],
    noteIds: [n.id],
  });
  await expect(p.locator(".nn-links").getByTitle("体检")).toBeVisible();
  // The words are still in the note, and can come back.
  await p.locator(".ck-away summary").click();
  await expect(p.locator(".ck-away li")).toHaveText(["寄信", "报告", "体检"]);
  await p.getByRole("button", { name: "放回清单：报告" }).click();
  await expect(rows(p)).toHaveCount(3);
  expect((await stored(p, "tasks"))[0].deleted).toBeTruthy();
  await p.locator(".ck-to").first().click();
  await expect(p.locator(".dl-title")).toHaveText("寄信");
  // Sent back from the daily list, the row reappears instead of doubling.
  await p.locator(".dl-title").click({ button: "right" });
  await p.getByRole("menuitem", { name: "移到随记…" }).click();
  await p.getByRole("dialog").getByRole("button", { name: /本周/ }).click();
  await expect(p.locator(".dl-title")).toHaveCount(0);
  await p.locator(".dl-undo button").click();
  await expect(p.locator(".dl-title")).toHaveText("寄信");
  await p.locator(".dl-title").press("ContextMenu");
  await p.getByRole("menuitem", { name: "移到随记…" }).press("Enter");
  await expect(p.getByLabel("搜索随记")).toBeFocused();
  await p.keyboard.type("本周");
  await p.keyboard.press("Enter");
  await expect(p.locator(".dl-title")).toHaveCount(0);
  await nav(p, "随记");
  await expect(p.getByRole("checkbox", { name: "寄信" })).toHaveCount(1);
  await expect(p.locator(".ck-away summary")).toHaveText(/1/);
});

test("a daily item starts a new note checklist", async ({ page: p }) => {
  await p.goto("/");
  await p.getByLabel("添加到今天").fill("买 [灯泡] 1~2个");
  await p.getByLabel("添加到今天").press("Enter");
  await p.locator(".dl-title").press("ContextMenu");
  await p.getByRole("menuitem", { name: "移到随记…" }).click();
  await p.getByLabel("搜索随记").fill("家");
  await p.getByLabel("搜索随记").press("Enter");
  await expect(p.locator(".dl-title")).toHaveCount(0);
  await nav(p, "随记");
  await expect(p.locator(".nn-read .nn-title")).toHaveText("家");
  await expect(
    p.getByRole("checkbox", { name: "买 [灯泡] 1~2个" }),
  ).toBeVisible();
});

test("notes and boards link to events and reminders", async ({ page: p }) => {
  const d = initial();
  const day = localDay(Date.now());
  const entry = (title: string, kind: ScheduleEntry["kind"]) => ({
    id: uid(),
    created: 1,
    kind,
    title,
    body: "",
    day,
    minutesBefore: [],
  });
  d.notes = [note("资料")];
  d.schedule = [entry("开会", "event"), entry("浇花", "reminder")];
  d.boards = [board("计划")];
  await seed(p, d);
  await nav(p, "随记");
  await p.locator(".nn-links").getByTitle("关联任务和日程").click();
  await p.getByRole("dialog").getByRole("button", { name: /开会/ }).click();
  await p.keyboard.press("Escape");
  await expect(p.locator(".nn-links").getByTitle("开会")).toBeVisible();
  await expect
    .poll(async () => (await stored(p, "schedule"))[0].noteIds)
    .toEqual([d.notes[0].id]);
  await nav(p, "白板");
  for (const name of ["浇花", "开会"]) {
    await p.getByTitle("添加引用").click();
    await p.locator(".nb-links").getByRole("button", { name }).click();
  }
  const cards = p.locator("g[data-shape]");
  await expect(cards).toHaveCount(2);
  await expect(cards.first()).toContainText("提醒 · 今天");
  await expect(cards.last()).toContainText("日程 · 今天");
  // Cards overlap a little; lift the second one clear of the first.
  await cards.last().locator("text").last().hover();
  await p.mouse.down();
  await p.mouse.move(700, 620, { steps: 5 });
  await p.mouse.up();
  await cards.first().locator("[data-act=check]").click();
  await expect
    .poll(async () => (await stored(p, "schedule"))[1].completed)
    .toBeTruthy();
  await cards.last().locator("[data-act=open]").click();
  await expect(p.locator("nav [aria-current]")).toHaveText("日历");
  await expect(p.getByLabel("名称")).toHaveValue("开会");
});

test("checklists fit the smallest window in dark mode and English", async ({
  page: p,
}) => {
  await p.setViewportSize({ width: 960, height: 600 });
  const d = initial();
  d.settings.theme = "dark";
  d.settings.language = "en";
  d.notes = [
    note(
      "- [ ] " +
        "a long line that wraps ".repeat(8) +
        "\n- [x] Eggs\n- [ ] Tea",
    ),
  ];
  await seed(p, d);
  await nav(p, "Notes");
  expect(
    await p
      .locator(".nn-read")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
  await p.getByRole("checkbox", { name: "Tea" }).focus();
  await p.keyboard.press("Shift+F10");
  const menu = p.getByRole("menu", { name: "Tea" });
  await expect(menu).toBeInViewport({ ratio: 1 });
  await expect(menu.getByRole("menuitem").first()).toBeFocused();
  await p.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem").nth(1)).toBeFocused();
  await p.keyboard.press("Escape");
  await expect(p.getByRole("checkbox", { name: "Tea" })).toBeFocused();
});
