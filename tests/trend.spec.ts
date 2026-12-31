import { test, expect } from "@playwright/test";
import { task, initial, dayStart } from "../src/model";
test("dashboard shows only what is due, de-duplicates overdue tasks, and filters by area", async ({
  page: p,
}, testInfo) => {
  const data = initial(),
    now = Date.now();
  const due = task("归还图书", "life", "doing");
  due.due = dayStart(now, -1) + 18 * 3600000;
  const today = ["确认纸样", "整理票据", "预订车票"].map((name, i) => ({
    ...task(name, i ? "life" : "work"),
    due: now + Math.floor(((dayStart(now, 1) - now) * (i + 1)) / 4),
  }));
  data.tasks = [
    due,
    task("整理春季色板", "work", "doing"),
    task("剪辑旅行短片", "life", "doing"),
    ...today,
    ...["学习陶艺", "整理家庭相册", "搭建个人网站"].map((v) =>
      task(v, "life", "long"),
    ),
    task("翻阅杂志", "life"),
  ];
  await p.goto("/");
  await expect(p.locator(".dashboard")).toBeVisible();
  await p.evaluate(async (tasks) => {
    await new Promise<void>((resolve, reject) => {
      const db = indexedDB.open("nook", 1);
      db.onsuccess = () => {
        const tx = db.result.transaction("entries", "readwrite");
        tx.objectStore("entries").put(JSON.stringify(tasks), "nook:tasks");
        tx.oncomplete = () => {
          db.result.close();
          resolve();
        };
        tx.onabort = () => reject(tx.error);
      };
    });
  }, data.tasks);
  await p.reload();
  await expect(p.locator(".agenda .task-line")).toHaveCount(6);
  await expect(p.getByText("归还图书", { exact: true })).toHaveCount(1);
  for (const text of ["学习陶艺", "翻阅杂志"])
    await expect(p.locator(".dashboard")).not.toContainText(text);
  for (const theme of ["light", "dark"] as const) {
    await p.emulateMedia({ colorScheme: theme });
    await expect(p.locator("html")).toHaveAttribute("data-theme", theme);
    await p.screenshot({
      path: testInfo.outputPath(theme + ".png"),
      animations: "disabled",
    });
  }
  await p.getByLabel("筛选区域").selectOption("life");
  await expect(p.locator(".agenda")).not.toContainText("整理春季色板");
});
test("whiteboard exports embedded handwritten text and a raster", async ({
  page: p,
}) => {
  await p.goto("/");
  await p.locator("nav").getByText("白板").click();
  await p.getByText("新建白板").click();
  await p.getByLabel("白板名称").press("Enter");
  await p.getByTitle("文字", { exact: true }).click();
  await p.locator(".nb-surface").click({ position: { x: 255, y: 190 } });
  await p.getByLabel("文字", { exact: true }).fill("你好 Nook");
  await p.getByTitle("选择", { exact: true }).click();
  for (const format of ["SVG", "PNG"]) {
    await p.getByTitle("导出", { exact: true }).click();
    const [file] = await Promise.all([
      p.waitForEvent("download"),
      p.getByText("导出 " + format).click(),
    ]);
    const bytes = await (
      await import("node:fs/promises")
    ).readFile(await file.path());
    if (format === "SVG")
      expect(bytes.toString()).toContain("data:font/woff2;base64,");
    else expect(bytes.subarray(1, 4).toString()).toBe("PNG");
  }
});
