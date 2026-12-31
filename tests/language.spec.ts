import { test, expect, type Page } from "@playwright/test";
import { localDay } from "../src/model";
test.use({ locale: "en-US" });
// Text, tooltips, labels and placeholders, except the deliberate "中文" choice.
async function chinese(p: Page) {
  return p.evaluate(() => {
    const cjk = /[\u4e00-\u9fff\u3000-\u303f\uff01-\uff5e]/;
    const found: string[] = [];
    const root = document.body.cloneNode(true) as HTMLElement;
    root.querySelectorAll('[lang="zh-CN"]').forEach((el) => el.remove());
    if (cjk.test(root.textContent || "")) found.push(root.textContent!);
    for (const el of root.querySelectorAll("*"))
      for (const name of ["title", "aria-label", "placeholder"]) {
        const value = el.getAttribute(name);
        if (value && cjk.test(value)) found.push(name + ": " + value);
      }
    if (cjk.test(document.title)) found.push("document: " + document.title);
    return found;
  });
}
const nav = async (p: Page, name: string) => {
  const side = ["工作", "生活", "Work", "Life"].includes(name);
  await p
    .locator("nav")
    .getByText(side ? /^(看板|Kanban)$/ : name, { exact: true })
    .click();
  if (side) await p.getByRole("tab", { name, exact: true }).click();
};
test.beforeEach(async ({ page }) => {
  page.on("pageerror", (e) => {
    throw e;
  });
  await page.goto("/");
  await expect(page.locator(".dashboard")).toBeVisible();
});
test("an English system gets an English app with no Chinese left", async ({
  page: p,
}) => {
  await expect(p.locator("html")).toHaveAttribute("lang", "en");
  await expect(p).toHaveTitle("Nook");
  expect(await chinese(p)).toEqual([]);
  await nav(p, "Work");
  await p
    .locator('section[aria-label="To do"] .nk-list')
    .dblclick({ position: { x: 25, y: 82 } });
  await p.getByRole("textbox", { name: "Add to To do" }).fill("Proofread");
  await p.getByRole("textbox", { name: "Add to To do" }).press("Enter");
  await p.getByText("Proofread", { exact: true }).click();
  await p.getByText("Add due date").click();
  await p.getByLabel("Due date").fill(localDay(Date.now()));
  await p.getByTitle("Add reminder").click();
  await p.getByRole("button", { name: "Add", exact: true }).click();
  await expect(p.getByText("On due day 09:00")).toBeVisible();
  expect(await chinese(p)).toEqual([]);
  await p.getByRole("button", { name: "Save", exact: true }).click();
  expect(await chinese(p)).toEqual([]);
  await nav(p, "Today");
  await expect(p.locator(".agenda")).toContainText("Due today");
  await p.locator(".date").click();
  expect(await chinese(p)).toEqual([]);
  await p.keyboard.press("Escape");
  await nav(p, "Notes");
  await p.getByPlaceholder("Write it down…").fill("Seed catalog #garden");
  await p.getByTitle("Save note").click();
  await expect(p.locator(".nn-card time")).toHaveText(/^Today \d\d:\d\d$/);
  await p.mouse.move(5, 5);
  await expect(p.getByTitle("Read in focus")).toHaveCSS("opacity", "1");
  expect(await chinese(p)).toEqual([]);
  for (const name of ["Calendar", "Repayments"]) {
    await nav(p, name);
    await expect(p.locator("main h1").first()).toBeVisible();
    expect(await chinese(p)).toEqual([]);
  }
  await nav(p, "Whiteboard");
  await p.getByRole("button", { name: "New whiteboard" }).click();
  await p.keyboard.press("Enter");
  expect(await chinese(p)).toEqual([]);
  await p.keyboard.press("Control+k");
  await expect(p.getByPlaceholder("Search Nook")).toBeVisible();
  expect(await chinese(p)).toEqual([]);
  await p.keyboard.press("Escape");
  await p.getByRole("button", { name: "Settings" }).click();
  expect(await chinese(p)).toEqual([]);
  await p.getByText("Archive and trash").click();
  expect(await chinese(p)).toEqual([]);
  await p.keyboard.press("Escape");
  await p.getByRole("button", { name: "Settings" }).click();
  await p.getByRole("checkbox", { name: "AI" }).check();
  await p.getByRole("button", { name: "AI services" }).click();
  await p.getByRole("button", { name: "Custom" }).click();
  expect(await chinese(p)).toEqual([]);
  await p.locator(".ai-service-head").click();
  await p.getByRole("button", { name: "Kimi" }).click();
  await expect(p.getByRole("radio", { name: "China" })).toBeVisible();
  expect(await chinese(p)).toEqual([]);
  await p.keyboard.press("Escape");
  await p.keyboard.press("Escape");
  await nav(p, "AI");
  await expect(p.getByPlaceholder("Ask anything")).toBeVisible();
  await p.getByRole("button", { name: "Add context" }).click();
  expect(await chinese(p)).toEqual([]);
});
test("the language setting switches at once and persists", async ({
  page: p,
}) => {
  await p.getByRole("button", { name: "Settings" }).click();
  await p.getByRole("button", { name: "中文" }).click();
  await expect(p.locator("nav")).toContainText("今日");
  await expect(p.getByRole("heading", { name: "设置" })).toBeVisible();
  await expect(p.locator("html")).toHaveAttribute("lang", "zh-CN");
  await p.reload();
  await expect(p.locator("nav")).toContainText("随记");
  await p.getByRole("button", { name: "设置" }).click();
  await p
    .getByRole("group", { name: "语言" })
    .getByRole("button", { name: "跟随系统" })
    .click();
  await expect(p.locator("nav")).toContainText("Notes");
  await expect(
    p.getByRole("group", { name: "Language" }).getByRole("button", {
      name: "System",
    }),
  ).toHaveAttribute("aria-pressed", "true");
});
