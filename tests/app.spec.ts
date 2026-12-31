import { test, expect, type Page } from "@playwright/test";
import { localDay } from "../src/model";
const tab = async (p: Page, name: string) => {
  const side = ["工作", "生活", "Work", "Life"].includes(name);
  await p
    .locator("nav")
    .getByText(side ? /^(看板|Kanban)$/ : name, { exact: true })
    .click();
  if (side) await p.getByRole("tab", { name, exact: true }).click();
};
async function add(p: Page, stage: string, title: string) {
  await p
    .locator('section[aria-label="' + stage + '"] .nk-list')
    .dblclick({ position: { x: 25, y: 82 } });
  const input = p.getByRole("textbox", { name: "新增" + stage });
  await input.fill(title);
  await input.press("Enter");
  await expect(
    p.locator(".nk-card").getByText(title, { exact: true }),
  ).toBeVisible();
}
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
// Drops a file the way the system does: dragover, then drop with the file attached.
async function drop(
  p: Page,
  selector: string,
  name: string,
  type: string,
  body: string,
) {
  const data = await p.evaluateHandle(
    ([name, type, body]) => {
      const bytes =
        type === "image/png"
          ? Uint8Array.from(atob(body), (c) => c.charCodeAt(0))
          : body;
      const d = new DataTransfer();
      d.items.add(new File([bytes], name, { type }));
      return d;
    },
    [name, type, body],
  );
  await p.dispatchEvent(selector, "dragover", { dataTransfer: data });
  await p.dispatchEvent(selector, "drop", { dataTransfer: data });
}
test.beforeEach(async ({ page }) => {
  page.on("pageerror", (e) => {
    throw e;
  });
  await page.goto("/");
  await expect(page.locator(".dashboard")).toBeVisible();
});
test("work and life stay independent, switch stages, clear deadlines, update history", async ({
  page: p,
}) => {
  await tab(p, "工作");
  await add(p, "待办", "校对插图");
  await p.getByText("校对插图").click();
  await p.getByText("添加截止日期").click();
  await p.getByLabel("截止日期").fill(localDay(Date.now()));
  await p.getByLabel("截止时间", { exact: true }).fill("23:59");
  await p.getByLabel("提前 10 分钟").check();
  await p.getByLabel("优先级").selectOption("1");
  await p.getByLabel("任务备注").fill("**一校**");
  await p.getByTitle("预览 Markdown").click();
  await expect(p.locator(".md strong")).toHaveText("一校");
  await p.getByRole("button", { name: "保存", exact: true }).click();
  await tab(p, "生活");
  await expect(p.locator(".nk-card")).toHaveCount(0);
  await tab(p, "今日");
  await expect(p.locator(".agenda")).toContainText("校对插图");
  await p.locator(".date").click();
  await expect(p.locator(".peek")).toContainText("校对插图");
  await p.locator(".peek .result").click();
  await p.getByLabel("任务状态").selectOption("long");
  await expect(p.getByLabel("截止日期")).toHaveCount(0);
  await p.getByLabel("任务状态").selectOption("doing");
  await expect(p.getByLabel("截止日期")).toHaveValue("");
  await p.getByRole("button", { name: "保存", exact: true }).click();
  await p.getByLabel("完成 校对插图").click();
  await expect(p.locator(".agenda")).not.toContainText("校对插图");
  await p.locator(".td-undo button").click();
  await expect(p.locator(".agenda")).toContainText("校对插图");
  await p.getByLabel("完成 校对插图").click();
  await expect(p.locator(".agenda")).not.toContainText("校对插图");
  await p.reload();
  await expect(p.locator(".agenda")).not.toContainText("校对插图");
  await tab(p, "工作");
  await p.getByText("校对插图").click();
  await p.getByTitle("更多操作").click();
  await p.getByTitle("归档", { exact: true }).click();
  await expect(p.locator(".nk-card")).toHaveCount(0);
  await p.getByTitle("历史").click();
  await expect(p.locator(".archive-title")).toContainText("校对插图");
});
test("quick note tools and reader actions stay accessible at minimum size", async ({
  page: p,
}) => {
  await p.setViewportSize({ width: 960, height: 600 });
  await p.emulateMedia({ colorScheme: "dark" });
  await tab(p, "随记");
  const editor = p.locator("aside .nn-editor");
  await editor.locator("textarea").fill("周末计划");
  const bar = editor.locator("footer");
  const tools = bar.getByRole("button");
  await expect(tools).toHaveCount(6);
  await expect(tools.nth(2)).toHaveAttribute("title", "添加附件");
  await expect(tools.nth(3)).toHaveAttribute("title", "清单");
  expect(await bar.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  for (const button of await tools.all()) {
    await p.keyboard.press("Tab");
    await expect(button).toBeFocused();
  }
  await p.keyboard.press("Enter");
  const card = p.locator(".nn-card");
  const actions = card.locator(".nn-actions");
  await p.mouse.move(0, 0);
  await expect(actions.getByRole("button")).toHaveCount(4);
  for (const button of await actions.getByRole("button").all())
    await expect(button).toBeInViewport({ ratio: 1 });
  await actions.getByTitle("更多操作").click();
  await expect(actions.getByTitle("移至回收站")).toBeInViewport({ ratio: 1 });
  await expect(actions.getByTitle("关联白板")).toBeVisible();
  await expect(actions.getByLabel("转为任务")).toBeVisible();
  await p.keyboard.press("Escape");
  await expect(actions.getByTitle("更多操作")).toBeFocused();
  await card.getByTitle("编辑随记").focus();
  await p.keyboard.press("Enter");
  await expect(
    p.locator(".nn-pane footer").getByTitle("添加附件"),
  ).toBeVisible();
});
test("notes save, render, attach, reference, export and restore", async ({
  page: p,
}) => {
  await tab(p, "随记");
  await p.getByLabel("新随记").fill("**明信片** #旅行");
  await p.locator("h1").click();
  await expect(p.locator(".nn-card strong")).toHaveText("明信片");
  const picker = p.waitForEvent("filechooser");
  await p.locator(".nn-editor footer").getByTitle("添加附件").click();
  await (
    await picker
  ).setFiles(
    ["remove.txt", "sample.txt"].map((name) => ({
      name,
      mimeType: "text/plain",
      buffer: Buffer.from("test"),
    })),
  );
  await p
    .locator(".file")
    .filter({ hasText: "remove.txt" })
    .getByTitle("移除附件")
    .click();
  await expect(p.locator(".file-name")).toHaveText("sample.txt");
  await p.getByTitle("保存随记").click();
  await p.getByRole("option", { name: /明信片/ }).click();
  await p.locator(".nn-card").getByTitle("更多操作").click();
  await p.locator(".nn-card").getByTitle("关联白板").click();
  await p.getByText("新建并关联").click();
  await expect(p.locator("g[data-shape]")).toHaveCount(1);
  await p.getByLabel("设置", { exact: true }).click();
  const [download] = await Promise.all([
    p.waitForEvent("download"),
    p.getByText("导出备份").click(),
  ]);
  const path = await download.path();
  await p.keyboard.press("Escape");
  await tab(p, "今日");
  await p.getByLabel("添加到今天").fill("橘子");
  await p.getByLabel("添加到今天").press("Enter");
  await expect(p.locator(".dl-title")).toHaveText("橘子");
  await p.getByLabel("设置", { exact: true }).click();
  p.on("dialog", (d) => d.accept());
  const chooser = p.waitForEvent("filechooser");
  await p.getByText("导入备份").click();
  await (await chooser).setFiles(path);
  await expect(p.locator(".dashboard")).toBeVisible();
  await expect(p.locator(".dl-title")).toHaveCount(0);
  await tab(p, "随记");
  await p.getByRole("option", { name: /sample.txt/ }).click();
  await expect(p.locator(".file-name")).toHaveText("sample.txt");
  await p.getByRole("option", { name: /明信片/ }).click();
  await expect(p.locator(".nn-card strong")).toHaveText("明信片");
});
test("dark mode, drag between columns, search, keyboard cancel, minimum window", async ({
  page: p,
}) => {
  await p.setViewportSize({ width: 960, height: 600 });
  await p.getByLabel("设置").click();
  await p.getByRole("button", { name: "深色" }).click();
  await p.keyboard.press("Escape");
  await tab(p, "工作");
  await add(p, "待办", "速写");
  await p.locator(".nk-card").dragTo(p.locator(".nk-long .nk-list"));
  await expect(p.locator(".nk-long .nk-card")).toHaveCount(1);
  await p.locator(".nk-doing .nk-list").dblclick();
  await p.keyboard.press("Escape");
  await expect(p.locator(".nk-compose")).toHaveCount(0);
  await p.keyboard.press("Control+k");
  await p.locator("dialog input").fill("速写");
  await p.keyboard.press("Enter");
  await expect(p.getByLabel("任务状态")).toHaveValue("long");
  await p.keyboard.press("Escape");
  await p.reload();
  await expect(p.locator("html")).toHaveAttribute("data-theme", "dark");
  for (const name of ["今日", "工作", "生活", "日历", "随记", "白板", "还款"]) {
    await tab(p, name);
    await expect(p.locator("main h1").first()).toBeVisible();
    expect(
      await p.locator("main").evaluate((m) => m.scrollWidth - m.clientWidth),
    ).toBeLessThan(2);
  }
});

test("column add opens a focused draft by click, Enter or Space", async ({
  page: p,
}) => {
  await tab(p, "工作");
  const plus = p.getByRole("button", { name: "新增待办" });
  const input = p.getByRole("textbox", { name: "新增待办" });
  await plus.click();
  await expect(input).toBeFocused();
  await input.fill("校对插图");
  await input.press("Enter");
  const saved = p.locator(".nk-todo button.nk-card");
  await expect(saved).toContainText("校对插图");
  await expect(saved).toBeFocused();

  await plus.click({ position: { x: 12, y: 12 } });
  await expect(input).toBeFocused();
  await input.press("Escape");
  await plus.press("Enter");
  await expect(input).toBeFocused();
  await input.fill("复核");

  // Open the next draft before the saved card's focus callback runs.
  const now = Date.now();
  await p.clock.install({ time: now });
  await p.clock.pauseAt(now + 1000);
  await input.press("Enter");
  await plus.press("Space");
  await p.clock.runFor(32);
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("");
});

test("column add is unavailable during multi-select and returns on exit", async ({
  page: p,
}) => {
  await tab(p, "生活");
  const buttons = p.getByRole("button", { name: /^新增/ });
  await expect(buttons).toHaveCount(6);
  await p.getByRole("button", { name: "多选" }).click();
  await expect(buttons).toHaveCount(0);
  await p.locator(".nk-hold .nk-list").dblclick();
  await expect(p.locator(".nk-compose")).toHaveCount(0);
  await p.keyboard.press("Escape");
  await expect(buttons).toHaveCount(6);
  await p.getByRole("button", { name: "新增暂放" }).click();
  await expect(p.getByRole("textbox", { name: "新增暂放" })).toBeFocused();
});

test("adjacent draft, explicit edits, discard and reopen", async ({
  page: p,
}) => {
  await p.setViewportSize({ width: 960, height: 600 });
  await tab(p, "工作");
  await add(p, "待办", "校对");
  await p.locator(".nk-todo .nk-list").dblclick();
  const draft = p.locator(".nk-compose");
  const gap = () =>
    draft.evaluate(
      (el) =>
        el.getBoundingClientRect().top -
        el.previousElementSibling!.getBoundingClientRect().bottom,
    );
  await expect.poll(gap).toBeCloseTo(7, 0);
  await draft.getByLabel("优先级").selectOption("1");
  await draft.locator("textarea").fill("整理资料");
  await p.locator(".page-head").click({ position: { x: 400, y: 20 } });
  await expect(draft).toBeVisible();
  await draft.locator("textarea").press("Enter");
  const card = p.locator("button.nk-card").filter({ hasText: "整理资料" });
  await expect(card).toContainText("P1");
  await card.click();
  const title = p.getByLabel("任务名称");
  await title.fill("改名");
  await p.keyboard.press("Escape");
  await p.getByText("继续编辑").click();
  await title.fill("整理资料");
  await expect(
    p.getByRole("button", { name: "保存", exact: true }),
  ).toBeDisabled();
  await p.getByLabel("任务备注").fill("暂存");
  await p.getByText("定位原卡").click();
  await p.getByText("放弃更改").click();
  await card.click();
  await expect(p.getByLabel("任务备注")).toHaveValue("");
  await p.locator("dialog input[type=file]").setInputFiles({
    name: "draft.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("demo"),
  });
  await expect(p.getByTitle("draft.txt")).toBeVisible();
  await p.getByLabel("任务状态").selectOption("done");
  await p.keyboard.press("Control+s");
  await expect(card.locator(".nk-title")).toHaveCSS(
    "text-decoration-line",
    "line-through",
  );
  await card.click();
  await expect(p.getByTitle("draft.txt")).toBeVisible();
  await p.getByTitle("移除附件").click();
  await expect(p.getByTitle("draft.txt")).toHaveCount(0);
  await p.getByLabel("任务状态").selectOption("todo");
  await p.getByRole("button", { name: "保存", exact: true }).click();
  await expect(card.locator(".nk-title")).toHaveCSS(
    "text-decoration-line",
    "none",
  );
});
test("long notes scroll independently and save from focus mode", async ({
  page: p,
}) => {
  await p.emulateMedia({ colorScheme: "dark" });
  await tab(p, "随记");
  const body = "周末的散步计划，沿着小路去湖边。\n\n".repeat(80);
  await p.getByLabel("新随记").fill(body);
  await p.locator("h1").click();
  const read = p.locator(".nn-read");
  await expect(read.locator("p")).toHaveCount(80);
  await read.evaluate((el) => (el.scrollTop = 1500));
  expect(await read.evaluate((el) => el.scrollTop)).toBeGreaterThan(1400);
  await expect(p.getByLabel("新随记")).toBeInViewport();
  await p.getByTitle("专注阅读").click();
  await p.getByTitle("继续编辑").click();
  await expect(p.locator("dialog footer").getByTitle("添加附件")).toBeVisible();
  await p
    .getByRole("dialog")
    .locator("textarea")
    .fill(body + "结束");
  await p.keyboard.press("Escape");
  await expect(p.getByRole("dialog")).toHaveCount(0);
  await p.reload();
  await tab(p, "随记");
  await expect(p.locator(".nn-card")).toContainText("结束");
});
test("quick capture sends the chosen priority", async ({ page: p }) => {
  await p.setViewportSize({ width: 490, height: 232 });
  await p.addInitScript(() =>
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        transformCallback: () => 1,
        async invoke(command: string, args: { payload: unknown }) {
          if (command === "plugin:event|emit_to")
            localStorage.setItem("capture", JSON.stringify(args.payload));
        },
      },
    }),
  );
  await p.goto("/?capture=task");
  await expect(p.getByLabel("优先级")).toHaveValue("2");
  await p.getByLabel("优先级").selectOption("0");
  await p.locator("textarea").fill("紧急校对");
  await p.locator("textarea").press("Enter");
  await expect
    .poll(() => p.evaluate(() => localStorage.getItem("capture")))
    .toContain('"priority":0');
});

test("a dropped file never replaces the page; notes, tasks and whiteboards take it", async ({
  page: p,
}) => {
  const blocked = await p.evaluate(() => {
    const d = new DataTransfer();
    d.items.add(new File(["%PDF-1.7"], "a.pdf", { type: "application/pdf" }));
    return ["dragover", "drop"].map((type) => {
      const e = new DragEvent(type, {
        dataTransfer: d,
        bubbles: true,
        cancelable: true,
      });
      document.querySelector(".dashboard")!.dispatchEvent(e);
      return e.defaultPrevented && d.dropEffect;
    });
  });
  expect(blocked).toEqual(["none", "none"]);
  await tab(p, "随记");
  await drop(p, ".nn-editor", "dropped.txt", "text/plain", "hi");
  await expect(p.locator(".nn-editor .file-name")).toHaveText("dropped.txt");
  await tab(p, "工作");
  await add(p, "待办", "带附件");
  await p.getByText("带附件").click();
  await drop(p, ".task-sheet", "spec.pdf", "application/pdf", "%PDF-1.7");
  await expect(p.locator(".task-sheet .file-name")).toHaveText("spec.pdf");
  await p.getByRole("button", { name: "保存", exact: true }).click();
  await tab(p, "白板");
  await p.getByText("新建白板").click();
  await p.getByLabel("白板名称").press("Enter");
  await drop(p, ".nb-surface", "a.txt", "text/plain", "no");
  await drop(p, ".nb-surface", "dot.png", "image/png", png);
  await expect(p.locator(".nb-surface [data-shape] image")).toHaveCount(1);
});
