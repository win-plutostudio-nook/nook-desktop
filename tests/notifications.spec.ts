import { test, expect, type Page } from "@playwright/test";
import { initial, task } from "../src/model";

// Exercise the desktop storage and timer paths without contacting the host OS.
async function desktop(page: Page, platform: string, permission: string) {
  const data = initial();
  data.settings.language = platform === "MacIntel" ? "zh" : "en";
  data.tasks = [
    {
      ...task("Read", "work"),
      due: new Date(2032, 4, 20, 23, 59, 59, 999).getTime(),
      dateOnly: true,
      reminders: [0, 10, 60, 1440],
      alarmTimes: [{ daysBefore: 1, time: "08:00" }],
    },
  ];
  await page.addInitScript(
    ({ data, platform, permission }) => {
      Object.defineProperty(navigator, "platform", { value: platform });
      localStorage.permission ??= permission;
      localStorage["nook:settings"] ??= JSON.stringify(data.settings);
      localStorage["nook:tasks"] ??= JSON.stringify(data.tasks);
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          metadata: { currentWindow: { label: "main" } },
          transformCallback: () => 1,
          async invoke(
            cmd: string,
            args: {
              id: string;
              request: boolean;
              alarms: unknown[];
              changes: { id: string; content: string }[];
            },
          ) {
            if (cmd === "index") return [];
            if (cmd === "load") return localStorage.getItem(args.id);
            if (cmd === "store")
              for (const c of args.changes)
                localStorage.setItem(c.id, c.content);
            if (cmd === "schedule")
              localStorage.alarms = JSON.stringify(args.alarms);
            if (cmd === "notification_status") {
              if (args.request && localStorage.permission === "prompt") {
                localStorage.prompts = (localStorage.prompts || "") + "!";
                localStorage.atPrompt = localStorage["nook:tasks"];
                localStorage.permission = localStorage.answer || "denied";
              }
              return localStorage.permission;
            }
            if (cmd === "notification_settings") localStorage.opened = "yes";
            if (cmd === "test_notification") {
              if (localStorage.fail) throw Error("Unavailable");
              localStorage.tested = "yes";
            }
            if (cmd === "plugin:autostart|is_enabled") return false;
          },
        },
      });
    },
    { data, platform, permission },
  );
  await page.goto("/");
  await expect(page.locator(".dashboard")).toBeVisible();
}
const read = (page: Page, key: string) =>
  page.evaluate((key) => localStorage.getItem(key), key);

test("Mac requests only on save, keeps reminders after denial and refreshes on return", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 960, height: 600 });
  await desktop(page, "MacIntel", "prompt");
  await expect.poll(() => read(page, "alarms")).toContain("2032-05-20");
  expect(JSON.parse((await read(page, "nook:tasks"))!)[0].reminders).toEqual(
    [],
  );
  expect(await read(page, "prompts")).toBeNull();
  await page.locator("nav").getByText("看板", { exact: true }).click();
  const card = page.locator(".nk-card");
  await card.click();
  await page.getByTitle("添加提醒").click();
  await page.getByRole("button", { name: "添加", exact: true }).click();
  expect(await read(page, "prompts")).toBeNull();
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => read(page, "prompts")).toBe("!");
  expect(JSON.parse((await read(page, "atPrompt"))!)[0].alarmTimes).toEqual([
    { daysBefore: 1, time: "08:00" },
    { daysBefore: 0, time: "09:00" },
  ]);
  await page.reload();
  await page.locator("nav").getByText("看板", { exact: true }).click();
  await card.click();
  await page.getByRole("button", { name: "移除提醒 当天 09:00" }).click();
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect
    .poll(async () => JSON.parse((await read(page, "alarms"))!).length)
    .toBe(1);
  expect(await read(page, "prompts")).toBe("!");
  await page.getByLabel("设置", { exact: true }).click();
  const row = page.locator(".notification-row");
  await row.getByText("打开系统设置").click();
  expect(await read(page, "opened")).toBe("yes");
  await page.evaluate(() => {
    localStorage.permission = "allowed";
    window.dispatchEvent(new Event("focus"));
  });
  await row.getByText("发送测试通知").click();
  expect(await read(page, "tested")).toBe("yes");
  await page.locator("dialog").screenshot({
    path: info.outputPath("notifications.png"),
    animations: "disabled",
  });
});

test("Mac settings can request early and send a test only on demand", async ({
  page,
}) => {
  await desktop(page, "MacIntel", "prompt");
  await page.evaluate(() => {
    localStorage.answer = "allowed";
  });
  await page.getByLabel("设置", { exact: true }).click();
  const row = page.locator(".notification-row");
  await row.getByText("允许通知").click();
  await expect(row.getByText("已允许")).toBeVisible();
  expect(await read(page, "prompts")).toBe("!");
  expect(await read(page, "tested")).toBeNull();
  await page.evaluate(() => {
    localStorage.fail = "yes";
  });
  await row.getByText("发送测试通知").click();
  await expect(row.getByText("发送失败")).toBeVisible();
  await page.evaluate(() => localStorage.removeItem("fail"));
  await row.getByText("发送测试通知").click();
  await expect(row.getByText("发送失败")).toHaveCount(0);
  expect(await read(page, "tested")).toBe("yes");
});

test("Windows can open settings when blocked", async ({ page }, info) => {
  await page.setViewportSize({ width: 960, height: 600 });
  await desktop(page, "Win32", "denied");
  await page.getByLabel("Settings", { exact: true }).click();
  const row = page.locator(".notification-row");
  await row.getByText("Open system settings").click();
  await row.screenshot({
    path: info.outputPath("windows-notifications.png"),
    animations: "disabled",
  });
  expect(await read(page, "opened")).toBe("yes");
  await page.evaluate(() => {
    localStorage.permission = "allowed";
    window.dispatchEvent(new Event("focus"));
  });
  await expect(row.getByText("Allowed")).toBeVisible();
  await row.getByText("Send test notification").click();
  expect(await read(page, "tested")).toBe("yes");
});
test("Linux can test without a permission claim", async ({ page }) => {
  await desktop(page, "Linux", "unknown");
  await page.getByLabel("Settings", { exact: true }).click();
  const testRow = page.locator(".notification-row");
  await testRow.getByText("Send test notification").click();
  expect(await read(page, "tested")).toBe("yes");
  await expect(testRow.locator("small")).toBeEmpty();
  expect(await read(page, "prompts")).toBeNull();
});
