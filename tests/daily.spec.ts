import { test, expect, type Page } from "@playwright/test";
test.use({ timezoneId: "America/Toronto" });
const start = Date.parse("2026-12-31T23:59:50-05:00");
async function begin(p: Page) {
  await p.clock.setFixedTime(start);
  await p.goto("/");
  await expect(p.locator(".daily")).toBeVisible();
}
async function add(p: Page, text: string, tomorrow = false) {
  const entry = p.getByLabel(tomorrow ? "添加到明天" : "添加到今天");
  await entry.fill(text);
  await entry.press("Enter");
  await expect(entry).toHaveValue("");
}
async function tomorrow(p: Page, delta = 1) {
  await p.clock.setFixedTime(start + delta * 86400000);
  await p.evaluate(() => window.dispatchEvent(new Event("focus")));
}
test("midnight keeps draft date, retires yesterday and moves only requested rows", async ({
  page: p,
}) => {
  await begin(p);
  const left = p.locator(".dl-day").first(),
    right = p.locator(".dl-day").last();
  await add(p, "老电影");
  await add(p, "打球");
  await add(p, "洗衣服");
  await left.getByRole("checkbox", { name: "洗衣服" }).click();
  await add(p, "去图书馆", true);
  const entry = p.getByLabel("添加到明天");
  await entry.fill("买车票");
  await tomorrow(p);
  await expect(left).toHaveAttribute("data-day", "2027-01-01");
  await expect(entry).toHaveValue("买车票");
  await entry.press("Enter");
  await expect(left.locator(".dl-title")).toHaveText(["去图书馆", "买车票"]);
  await expect(right.locator(".dl-row")).toHaveCount(0);
  await expect(p.locator(".dl-late-toggle")).toContainText("2");
  await p.locator(".dl-late-toggle").click();
  await expect(p.locator(".dl-late")).not.toContainText("洗衣服");
  await p
    .locator(".dl-late-row")
    .filter({ hasText: "打球" })
    .getByRole("button")
    .click();
  await expect(left.locator(".dl-row")).toHaveCount(3);
  await p.reload();
  await expect(left.locator(".dl-late-toggle")).toContainText("1");
  await p.locator(".dl-history").click();
  await expect(p.locator(".dl-past")).toContainText("移到今天");
  await expect(p.locator(".dl-past .done")).toContainText("洗衣服");
  await p.keyboard.press("Escape");
  await tomorrow(p, 2);
  await expect(left.locator(".dl-late-toggle")).toContainText("3");
  await p.locator(".dl-late-toggle").click();
  await expect(p.locator(".dl-late")).not.toContainText("老电影");
  await p.locator(".dl-late-all").click();
  await expect(left.locator(".dl-row")).toHaveCount(3);
  await expect(p.locator(".dl-late-toggle")).toHaveCount(0);
});
test("paste, rename, reorder, drag between days, count and undo", async ({
  page: p,
}) => {
  await begin(p);
  await p.setViewportSize({ width: 960, height: 600 });
  await p.getByLabel("添加到今天").evaluate((el) => {
    const transfer = new DataTransfer();
    transfer.setData("text/plain", "- A\n* B\n\n3. C");
    el.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: transfer,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  const left = p.locator(".dl-day").first(),
    right = p.locator(".dl-day").last();
  const rows = left.locator(".dl-title");
  await expect(rows).toHaveText(["A", "B", "C"]);
  await rows.last().press("Alt+ArrowUp");
  await expect(rows).toHaveText(["A", "C", "B"]);
  await rows.first().dblclick();
  await p.getByLabel("修改内容").fill("Test A");
  await p.getByLabel("修改内容").press("Enter");
  await rows.first().dragTo(right.locator(".dl-head"));
  await expect(right.locator(".dl-title")).toHaveText("Test A");
  await right.locator(".dl-row").hover();
  await right.locator(".dl-send").click();
  await expect(rows).toHaveText(["C", "B", "Test A"]);
  await p.locator(".dl-undo button").click();
  await expect(rows).toHaveText(["C", "B"]);
  await left.getByRole("checkbox", { name: "C" }).click();
  await expect(left.locator(".dl-count")).toHaveText("1/2");
  await p.getByLabel("筛选区域").selectOption("work");
  await expect(p.locator(".daily")).toHaveCount(0);
});
test("convert only by choice, restore deleted daily item", async ({
  page: p,
}) => {
  await begin(p);
  await add(p, "预约体检");
  await add(p, "寄信");
  await p.getByTitle("预约体检").click({ button: "right" });
  await p.getByRole("menuitem", { name: "转为生活任务" }).click();
  await expect(p.locator(".dl-row")).toHaveCount(1);
  await p.getByTitle("寄信").click({ button: "right" });
  await p.getByRole("menuitem", { name: "移至回收站" }).click();
  const nav = (name: string) =>
    p.locator("nav").getByText(name, { exact: true }).click();
  await nav("看板");
  await p.getByRole("tab", { name: "生活" }).click();
  await expect(p.locator(".nk-card")).toHaveCount(1);
  await expect(p.locator(".nk-card")).toContainText("预约体检");
  await nav("回收站");
  await p.getByRole("button", { name: "清单 1" }).click();
  await p.locator(".trash-list").getByText("恢复", { exact: true }).click();
  await nav("今日");
  await expect(p.locator(".dl-title")).toHaveText("寄信");
});
