import { test, expect, type Page } from "@playwright/test";
import {
  initial,
  task,
  note,
  dayStart,
  localDay,
  type Data,
} from "../src/model";
import releases from "../src/changelog.json" with { type: "json" };
import pkg from "../package.json" with { type: "json" };
async function seed(p: Page, d: Data) {
  await p.goto("/");
  await expect(p.locator(".dashboard")).toBeVisible();
  await p.evaluate(
    (d) =>
      new Promise<void>((yes, no) => {
        const req = indexedDB.open("nook", 1);
        req.onsuccess = () => {
          const tx = req.result.transaction("entries", "readwrite");
          for (const [k, v] of Object.entries(d))
            tx.objectStore("entries").put(JSON.stringify(v), "nook:" + k);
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
  await expect(p.locator(".dashboard")).toBeVisible();
}
const nav = async (p: Page, name: string) => {
  const side = ["工作", "生活", "Work", "Life"].includes(name);
  await p
    .locator("nav")
    .getByText(side ? /^(看板|Kanban)$/ : name, { exact: true })
    .click();
  if (side) await p.getByRole("tab", { name, exact: true }).click();
};

test("pick dates, edit hours alone and save a custom reminder at minimum size", async ({
  page: p,
}) => {
  await p.setViewportSize({ width: 960, height: 600 });
  const d = initial();
  d.settings.theme = "dark";
  d.tasks = [task("Plan", "work")];
  await seed(p, d);
  await nav(p, "工作");
  await p.locator(".nk-card").click();
  await p.getByText("添加截止日期").click();
  const date = p.getByLabel("截止日期", { exact: true });
  const time = p.getByLabel("截止时间", { exact: true });
  const cal = p.getByRole("dialog", { name: "选择日期" });
  const clock = p.getByRole("dialog", { name: "选择时间" });
  const hour = clock.getByRole("listbox", { name: "时" });
  const minute = clock.getByRole("listbox", { name: "分" });
  await date.click();
  await expect(cal).toBeInViewport({ ratio: 1 });
  await cal.getByText("明天").click();
  await expect(date).toHaveValue(localDay(dayStart(Date.now(), 1)));
  await date.fill("2027-01-31");
  await date.press("Enter");
  await date.click();
  await cal.getByText("2027年1月").click();
  await cal.getByRole("option", { name: "2028" }).click();
  await cal.getByRole("button", { name: "2月", exact: true }).click();
  await cal.getByRole("button", { name: "2028-02-29" }).click();
  await expect(date).toHaveValue("2028-02-29");
  await time.click();
  await expect(hour.getByRole("option")).toHaveCount(24);
  await expect(minute.getByRole("option")).toHaveCount(60);
  await hour.getByText("18", { exact: true }).click();
  await expect(clock).toBeVisible();
  await minute.getByText("05", { exact: true }).click();
  await expect(clock).toHaveCount(0);
  await expect(time).toHaveValue("18:05");
  await time.click();
  await hour.getByText("23", { exact: true }).click();
  await p.getByLabel("提前 10 分钟").check();
  await expect(time).toHaveValue("23:05");
  await expect(clock).toHaveCount(0);
  await expect(p.getByLabel("重复", { exact: true })).toHaveCount(0);
  await p.getByTitle("添加提醒").click();
  const reminder = p.getByLabel("提醒时间", { exact: true });
  await reminder.click();
  await expect(clock).toBeInViewport({ ratio: 1 });
  await reminder.fill("0807");
  await reminder.press("Enter");
  await p.getByRole("button", { name: "添加", exact: true }).click();
  await expect(p.getByText("当天 08:07")).toBeVisible();
  await date.fill("2028-02-30");
  await date.press("Enter");
  await expect(date).toHaveAttribute("aria-invalid", "true");
  await date.press("Escape");
  await expect(date).toHaveValue("2028-02-29");
  await time.fill("1805");
  await time.press("Control+s");
  await expect(p.locator("dialog")).toHaveCount(0);
  await p.reload();
  await nav(p, "工作");
  await p.locator(".nk-card").first().click();
  await expect(time).toHaveValue("18:05");
  await expect(p.getByLabel("提前 10 分钟")).toBeChecked();
  await expect(p.getByText("当天 08:07")).toBeVisible();
  await p.getByText("仅日期").click();
  await expect(time).toHaveValue("");
  await expect(date).toHaveValue("2028-02-29");
  await expect(p.locator(".reminder-group .options")).toHaveCount(0);
  await expect(p.getByText("当天 08:07")).toBeVisible();
  await time.fill("1815");
  await time.press("Enter");
  await expect(p.getByLabel("提前 10 分钟")).not.toBeChecked();
  await expect(p.getByText("当天 08:07")).toBeVisible();
  await p.getByTitle("清除截止日期").click();
  await expect(date).toHaveValue("");
  await expect(p.getByLabel("提前 10 分钟")).toHaveCount(0);
  await expect(p.getByText("当天 08:07")).toHaveCount(0);
});
test("date-only reminders offer calendar days and a time with no offset controls", async ({
  page: p,
}, info) => {
  await p.setViewportSize({ width: 960, height: 600 });
  const d = initial();
  d.settings.language = "en";
  d.tasks = [task("Review", "life")];
  await seed(p, d);
  await nav(p, "Life");
  await p.locator(".nk-card").click();
  await p.getByText("Add due date").click();
  const date = p.getByLabel("Due date", { exact: true });
  await date.fill("2032-02-29");
  await date.press("Enter");
  const plus = p.getByTitle("Add reminder");
  await plus.click();
  const group = p.locator(".reminder-group");
  await expect(
    group.locator("select, input[type=checkbox], .ns-pill"),
  ).toHaveCount(0);
  const days = group.getByRole("spinbutton", { name: "Days before" });
  const clock = group.getByLabel("Reminder time");
  await expect(days).toHaveValue("0");
  await expect(clock).toHaveValue("09:00");
  const add = group.getByRole("button", { name: "Add", exact: true });
  await add.click();
  await expect(plus).toBeFocused();
  await plus.click();
  await expect(group.getByText("Added", { exact: true })).toBeDisabled();
  await days.fill("5");
  await clock.fill("0825");
  await clock.press("Enter");
  await add.click();
  await plus.click();
  await p.locator("dialog").screenshot({
    path: info.outputPath("calendar-only.png"),
    animations: "disabled",
  });
  await days.press("Escape");
  await expect(plus).toBeFocused();
  await p.keyboard.press("Control+s");
  await expect(p.locator("dialog")).toHaveCount(0);
  await p.reload();
  await nav(p, "Life");
  await p.locator(".nk-card").click();
  await expect(group.locator(".ns-pill")).toHaveText([
    "5 days before at 08:25",
    "On due day 09:00",
  ]);
  await group
    .getByRole("button", { name: "Remove reminder On due day 09:00" })
    .click();
  await expect(group.locator(".ns-pill")).toHaveCount(1);
});
test("keyboard calendar crosses a year and Escape dismisses only the current picker", async ({
  page: p,
}) => {
  const d = initial();
  d.tasks = [task("Review", "work")];
  d.settings.font = "system";
  await seed(p, d);
  await nav(p, "工作");
  await p.locator(".nk-card").click();
  await p.getByText("添加截止日期").click();
  const date = p.getByLabel("截止日期", { exact: true });
  const time = p.getByLabel("截止时间", { exact: true });
  await date.fill("2028-12-31");
  await date.press("Enter");
  await date.press("ArrowDown");
  await date.press("ArrowDown");
  await p.keyboard.press("ArrowRight");
  await p.keyboard.press("Enter");
  await expect(date).toHaveValue("2029-01-01");
  await time.fill("18:05");
  await time.press("Enter");
  await time.click();
  await time.press("ArrowDown");
  await p.keyboard.press("ArrowDown");
  await p.keyboard.press("Enter");
  await p.keyboard.press("ArrowDown");
  await p.keyboard.press("Enter");
  await expect(time).toHaveValue("19:06");
  await time.click();
  await time.press("Escape");
  await expect(time).toHaveAttribute("aria-expanded", "false");
  await date.click();
  await p.mouse.click(8, 8);
  await expect(date).toHaveAttribute("aria-expanded", "false");
  await expect(p.locator(".task-sheet")).toBeVisible();
  await expect(p.getByText("有未保存的更改")).toHaveCount(0);
});

test("schedule, link, reschedule and restore a task from the rail", async ({
  page: p,
}) => {
  const d = initial(),
    n = note("reference body");
  n.title = "Project";
  d.notes = [n];
  d.tasks = [task("Print", "work")];
  await seed(p, d);
  await nav(p, "工作");
  await p.locator(".nk-card").click();
  await p.getByText("添加截止日期").click();
  await p.getByLabel("截止日期", { exact: true }).fill("2028-01-31");
  await p.getByTitle("添加提醒").click();
  await p.getByLabel("提前天数").fill("1");
  await p.getByRole("button", { name: "添加", exact: true }).click();
  await p.getByTitle("关联随记").click();
  await p.locator("dialog dialog").getByText("Project").click();
  await p.keyboard.press("Escape");
  await p.getByRole("button", { name: "保存", exact: true }).click();
  await expect(p.locator(".nk-card")).toHaveCount(1);
  await p.locator(".nk-card").click();
  await expect(p.getByText("提前 1 天 09:00")).toBeVisible();
  await p.getByLabel("截止日期", { exact: true }).fill("2028-01-30");
  await p.getByRole("button", { name: "保存", exact: true }).click();
  await p.locator(".nk-card").click();
  await expect(p.getByLabel("截止日期", { exact: true })).toHaveValue(
    "2028-01-30",
  );
  await expect(p.getByText("提前 1 天 09:00")).toBeVisible();
  await p.locator(".related").getByTitle("Project").click();
  await expect(p.locator(".nn-title").getByText("Project")).toBeVisible();
  await p.locator(".nn-card .related").getByTitle("Print").first().click();
  await expect(p.getByLabel("任务名称")).toHaveValue("Print");
  await p.locator(".task-sheet").getByTitle("更多操作").click();
  await p.getByTitle("移至回收站").last().click();
  await nav(p, "回收站");
  await p.locator(".trash-list").getByText("恢复").click();
  await nav(p, "工作");
  await expect(p.locator(".nk-card")).toHaveCount(1);
});
test("startup retires old open tasks once and a restored task stays independent", async ({
  page: p,
}) => {
  const d = initial();
  const today = Date.now();
  const first = task("Finished", "work", "done");
  const open = task("Read", "work");
  const later = task("Later", "work");
  d.tasks = [first, open, later].map((t, i) => ({
    ...t,
    due: dayStart(today, i + 1) - 1,
    dateOnly: true,
    reminders: [10],
    alarmTimes: [{ daysBefore: 0, time: "09:00" }],
    recurrence: { freq: "daily", interval: 1 },
    seriesId: first.id,
    seriesStart: 0,
    seriesAnchor: dayStart(today, 1) - 1,
    occurrence: i,
    seriesTail: i === 2,
  }));
  await seed(p, d);
  await nav(p, "工作");
  await expect(p.locator(".nk-card")).toHaveCount(1);
  await expect(p.locator(".nk-done")).toContainText("Finished");
  await nav(p, "回收站");
  const trash = p.locator(".trash-list .result");
  await expect(trash).toHaveCount(2);
  await trash.filter({ hasText: "Read" }).getByText("恢复").click();
  await expect(trash).toHaveCount(1);
  await nav(p, "工作");
  await p.reload();
  await nav(p, "工作");
  const card = p.locator(".nk-todo .nk-card");
  await expect(card).toHaveCount(1);
  await expect(card).toContainText("Read");
  await card.click();
  await expect(p.getByLabel("提前 10 分钟")).toHaveCount(0);
  await expect(p.getByText("当天 09:00")).toBeVisible();
  await expect(p.getByLabel("重复", { exact: true })).toHaveCount(0);
  await p.getByLabel("任务状态").selectOption("done");
  await p.getByRole("button", { name: "保存", exact: true }).click();
  await expect(card).toHaveCount(0);
  await expect(p.locator(".nk-done .nk-card")).toHaveCount(2);
  await nav(p, "回收站");
  await expect(trash).toHaveCount(1);
  await expect(trash).toContainText("Later");
});
test("bulk actions only target visible records and archive completed tasks", async ({
  page: p,
}) => {
  const d = initial();
  d.tasks = [
    task("Finished A", "work", "done"),
    task("Finished B", "work", "done"),
    task("Other", "life"),
    { ...task("Today", "work"), due: dayStart(Date.now(), 1) - 1 },
  ];
  await seed(p, d);
  await nav(p, "工作");
  await p.getByTitle("多选").click();
  await p.getByText("Finished A").click();
  await p.getByText("Finished B").click();
  await p.locator(".bulk-bar").getByText("归档").click();
  await expect(p.locator(".nk-card")).toHaveCount(1);
  await p.getByTitle("历史").click();
  await expect(p.locator(".archive-entry")).toHaveCount(2);
  await p.keyboard.press("Escape");
  await nav(p, "今日");
  await p.getByLabel("筛选区域").selectOption("work");
  await p.getByTitle("多选").click();
  await p.locator(".bulk-bar").getByText("全选").click();
  await p.locator(".bulk-bar").getByText("移至回收站").click();
  await nav(p, "回收站");
  await expect(p.locator(".trash-list .result")).toHaveCount(1);
  await nav(p, "生活");
  await expect(p.locator(".nk-card")).toContainText("Other");
});
test("notes optional title, filtered list, shared changelog and typefaces", async ({
  page: p,
}) => {
  const d = initial();
  d.notes = [note("First"), note("Second")];
  await seed(p, d);
  await nav(p, "随记");
  await p.getByTitle("添加标题").click();
  await p.getByLabel("标题", { exact: true }).fill("New title");
  await p.getByLabel("新随记").fill("New body");
  await p.getByTitle("保存随记").click();
  await p.getByLabel("搜索随记").fill("New title");
  await expect(p.locator(".nn-card")).toHaveCount(1);
  await expect(p.locator(".nn-row")).toHaveCount(1);
  await expect(p.locator(".nn-row")).toHaveAttribute("aria-selected", "true");
  await expect(p.locator(".nn-card")).toContainText("New body");
  const card = await p.locator(".nn-card").boundingBox();
  const list = await p.locator(".nn-list").boundingBox();
  expect(card!.width).toBeGreaterThan(list!.width);
  expect(card!.x).toBeGreaterThanOrEqual(list!.x + list!.width);
  await p.evaluate(() => document.fonts.ready.then(() => true));
  expect(
    await p.evaluate(
      () =>
        document.fonts.check("16px Excalifont") &&
        document.fonts.check("16px Xiaolai"),
    ),
  ).toBeTruthy();
  await p.getByTitle("设置").click();
  await p.getByText("更新日志", { exact: true }).click();
  await expect(p.locator(".changelog details")).toHaveCount(releases.length);
  await expect(p.locator(".changelog details").first()).toContainText(
    pkg.version,
  );
});

test("notes keep edits when changing rows, searching and switching pages", async ({
  page: p,
}) => {
  const d = initial();
  const other = note("不改这条 #日常");
  const first = note("日程 #日常");
  first.pinned = true;
  d.notes = [first, other];
  await seed(p, d);
  await nav(p, "随记");
  const rows = p.locator(".nn-list").getByRole("option");
  const editor = p.locator(".nn-pane textarea");
  const body = p.locator(".nn-read");
  await expect(body).toContainText("日程");
  await p.getByTitle("编辑随记").click();
  await editor.fill("新的日程 #更新");
  await rows.nth(1).click();
  await expect(body).toHaveText("不改这条 #日常");
  await expect(rows.first()).toContainText("新的日程");
  await p.keyboard.press("ArrowUp");
  await expect(body).toContainText("新的日程");
  await p.keyboard.press("Enter");
  await editor.fill("下周一去开会 #更新");
  await p.getByLabel("搜索随记").fill("不改");
  await expect(rows).toHaveCount(1);
  await expect(body).toContainText("不改这条");
  await p.getByLabel("搜索随记").clear();
  await p.getByTitle("#更新").click();
  await expect(rows).toHaveCount(1);
  await expect(body).toHaveText("下周一去开会 #更新");
  await p.getByTitle("编辑随记").click();
  await editor.fill("最后修改");
  await nav(p, "今日");
  await nav(p, "随记");
  await expect(rows).toHaveCount(2);
  await expect(body).toHaveText("最后修改");
  await p.reload();
  await nav(p, "随记");
  await expect(body).toHaveText("最后修改");
  await expect(rows.nth(1)).toContainText("不改这条");
});

test("wide Markdown tables scroll inside the reader and leave the quick composer accessible", async ({
  page: p,
}) => {
  await p.setViewportSize({ width: 960, height: 600 });
  const d = initial();
  d.settings.font = "system";
  const header = Array.from({ length: 14 }, (_, i) => "Column " + i);
  const table = [header, header.map(() => "---"), header.map(() => "value")]
    .map((row) => row.join("|"))
    .join("\n");
  d.notes = [note("## 会议记录\n\n" + table), note("Second note")];
  d.notes[0].pinned = true;
  await seed(p, d);
  await nav(p, "随记");
  const t = p.locator(".nn-read table");
  await expect(t).toBeVisible();
  expect(
    await t.evaluate((el) => {
      el.scrollLeft = 400;
      return el.scrollLeft;
    }),
  ).toBeGreaterThan(0);
  for (const selector of [".nn-read", ".nn-page", ".nn-list"])
    expect(
      await p
        .locator(selector)
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBeTruthy();
  const input = p.getByLabel("新随记");
  await input.fill("速记内容");
  await p.locator(".nn-row").nth(1).click();
  await expect(p.locator(".nn-read")).toContainText("Second note");
  await expect(p.locator(".nn-row")).toHaveCount(3);
  await expect(
    p.locator(".nn-row").filter({ hasText: "速记内容" }),
  ).toHaveCount(1);
});

test("quick notes leave room for results with tags, long text and multiple attachments", async ({
  page: p,
}) => {
  await p.setViewportSize({ width: 960, height: 600 });
  const d = initial();
  d.notes = [
    note("#one #two #three #four #five #six #seven #eight #nine #ten"),
  ];
  await seed(p, d);
  await nav(p, "随记");
  const editor = p.locator("aside .nn-editor");
  await expect(editor).toBeVisible();
  expect((await editor.boundingBox())!.height).toBeLessThan(55);
  await editor.getByTitle("添加标题").click();
  await editor.getByLabel("标题", { exact: true }).fill("Meeting");
  await editor.locator("textarea").fill("Agenda\n".repeat(60));
  const files = p.waitForEvent("filechooser");
  await editor.getByTitle("添加附件").click();
  await (
    await files
  ).setFiles(
    [1, 2, 3, 4].map((i) => ({
      name: "notes-" + i + ".txt",
      mimeType: "text/plain",
      buffer: Buffer.from("hi"),
    })),
  );
  await expect(editor.locator(".file")).toHaveCount(4);
  await expect(editor.getByTitle("保存随记")).toBeInViewport({ ratio: 1 });
  await expect(p.locator(".nn-row").first()).toBeInViewport({ ratio: 1 });
  await editor.getByTitle("专注编辑").click();
  await expect(p.locator("dialog textarea")).toHaveValue("Agenda\n".repeat(60));
  await p.keyboard.press("Escape");
  await editor.getByTitle("保存随记").click();
  await expect(p.locator(".nn-card .file")).toHaveCount(4);
  await expect(p.locator(".nn-row")).toHaveCount(2);
});

test("legacy preferences keep handwriting and the two font previews stay distinct", async ({
  page: p,
}) => {
  const data = initial();
  Reflect.deleteProperty(data.settings, "font");
  await seed(p, data);
  await p.setViewportSize({ width: 960, height: 600 });
  await p.getByTitle("设置").click();
  const fonts = p.getByRole("group", { name: "字体" });
  const hand = fonts.getByRole("button", { name: "手写" });
  const system = fonts.getByRole("button", { name: "系统" });
  await expect(hand).toHaveAttribute("aria-pressed", "true");
  await expect(p.locator("body")).toHaveCSS("font-family", /Excalifont/);
  await expect(system).not.toHaveCSS("font-family", /Excalifont/);
  await system.click();
  await expect(hand).toHaveCSS("font-family", /Excalifont/);
  await expect(p.locator(".brand")).not.toHaveCSS("font-family", /Excalifont/);
  await expect(p.locator("body")).not.toHaveCSS("font-family", /Excalifont/);
  await p.reload();
  await expect(p.locator("html")).toHaveAttribute("data-font", "system");
  await nav(p, "随记");
  await expect(p.getByLabel("新随记")).not.toHaveCSS(
    "font-family",
    /Excalifont/,
  );
  await p.getByTitle("设置").click();
  await hand.click();
  await expect(p.getByLabel("新随记")).toHaveCSS("font-family", /Excalifont/);
});
