import { test, expect } from "@playwright/test";
import { initial } from "../src/model";

test("quick windows load the saved font and follow live changes without losing drafts", async ({
  page,
}) => {
  await page.addInitScript(
    (settings) => {
      const listeners: ((e: { payload: string }) => void)[] = [];
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          metadata: {
            currentWindow: {
              label: location.search.includes("ask&") ? "ask" : "capture",
            },
          },
          transformCallback: (cb: (typeof listeners)[number]) =>
            listeners.push(cb) - 1,
          async invoke(
            cmd: string,
            args: { id: string; event: string; handler: number },
          ) {
            if (cmd === "load" && args.id === "nook:settings")
              return JSON.stringify(settings);
            if (cmd === "plugin:event|listen" && args.event === "font-changed")
              window.addEventListener("test-switch", () =>
                listeners[args.handler]({ payload: "hand" }),
              );
          },
        },
      });
    },
    { ...initial().settings, font: "system" },
  );
  for (const query of ["capture=task", "capture=note", "ask"]) {
    await page.goto("/?" + query + "&lang=en");
    // Without AI the quick window opens on today's list.
    const field =
      query === "ask"
        ? page.getByRole("textbox", { name: "Today" })
        : page.locator("textarea");
    await expect(page.locator("html")).toHaveAttribute("data-font", "system");
    await expect(field).toBeVisible();
    await expect(field).not.toHaveCSS("font-family", /Excalifont/);
    await field.fill("Draft");
    await page.evaluate(() => window.dispatchEvent(new Event("test-switch")));
    await expect(field).toHaveCSS("font-family", /Excalifont/);
    await expect(field).toHaveValue("Draft");
  }
});

// Mock only the native IPC boundary. Check actual platform packages in CI.
test("Mac layout, persisted menu bar toggle and explicit update retry", async ({
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 600 });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "platform", { value: "MacIntel" });
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "main" } },
        transformCallback: () => 1,
        async invoke(
          cmd: string,
          args: {
            id: string;
            visible: boolean;
            changes: { id: string; content: string }[];
          },
        ) {
          if (cmd === "index") return [];
          if (cmd === "load") return localStorage.getItem(args.id);
          if (cmd === "store")
            for (const c of args.changes) localStorage.setItem(c.id, c.content);
          if (cmd === "menu_bar")
            localStorage.setItem("visible", String(args.visible));
          if (cmd === "plugin:autostart|is_enabled") return false;
          if (cmd.endsWith("_update")) {
            localStorage.setItem(
              "actions",
              (localStorage.getItem("actions") || "") + cmd + " ",
            );
            if (cmd === "check_update") return localStorage.getItem("release");
            if (cmd === "download_update" && !localStorage.getItem("valid"))
              throw "下载或签名校验失败";
          }
        },
      },
    });
  });
  await page.goto("/");
  const actions = () => page.evaluate(() => localStorage.getItem("actions"));
  await expect(page.locator(".rail")).toHaveAttribute("data-tauri-drag-region");
  const bounds = await page.locator(".brand").boundingBox();
  expect(bounds!.y).toBeGreaterThanOrEqual(38);
  await page.getByLabel("设置").click();
  const menu = page.getByLabel("在菜单栏显示图标");
  await expect(menu).not.toBeChecked();
  await menu.check();
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("visible")))
    .toBe("true");
  await page.reload();
  await page.getByLabel("设置").click();
  await expect(menu).toBeChecked();
  await menu.uncheck();
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("visible")))
    .toBe("false");
  expect(await actions()).toBeNull();
  await page.getByText("检查更新").click();
  await expect(page.getByText("已是最新版本")).toBeVisible();
  await page.evaluate(() => localStorage.setItem("release", "1.2.0"));
  await page.getByText("已是最新版本").click();
  expect(await actions()).toBe("check_update check_update ");
  await page.getByText("下载并更新到 1.2.0").click();
  await expect(page.getByText("下载或签名校验失败")).toBeVisible();
  expect(await actions()).not.toContain("install_update");
  await page.evaluate(() => localStorage.setItem("valid", "true"));
  await page.getByText("检查更新").click();
  await page.getByText("下载并更新到 1.2.0").click();
  await expect.poll(actions).toContain("download_update install_update");
});
