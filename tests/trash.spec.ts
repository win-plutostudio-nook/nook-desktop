import { test, expect, type Page } from "@playwright/test";
import { initial, board, note, task, uid } from "../src/model";

async function storage(page: Page, write: Record<string, string> = {}) {
  return page.evaluate(
    (write) =>
      new Promise<Record<string, string>>((resolve, reject) => {
        const open = indexedDB.open("nook", 1);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction("entries", "readwrite");
          const entries = tx.objectStore("entries");
          for (const [id, value] of Object.entries(write))
            entries.put(value, id);
          const keys = entries.getAllKeys(),
            values = entries.getAll();
          tx.oncomplete = () => {
            db.close();
            resolve(
              Object.fromEntries(
                keys.result.map((id, i) => [id, values.result[i]]),
              ),
            );
          };
          tx.onabort = () => reject(tx.error);
        };
        open.onerror = () => reject(open.error);
      }),
    write,
  );
}
async function seed(page: Page, days: number) {
  const data = initial();
  data.settings.trashDays = days;
  data.settings.language = "en";
  const deleted = Date.now() - 2 * 86400000;
  data.tasks = [{ ...task("Work task", "work"), deleted }];
  data.notes = [{ ...note("First line\nneedle"), deleted }];
  data.schedule = [
    {
      id: uid(),
      created: deleted,
      deleted,
      kind: "reminder",
      title: "Water basil",
      body: "",
      day: "2026-12-01",
      minutesBefore: [0],
    },
  ];
  data.loans = [
    {
      id: uid(),
      created: deleted,
      deleted,
      platform: "Bank",
      title: "Car",
      currency: "USD",
      body: "",
      installments: [],
    },
  ];
  const b = board("Plan");
  data.boards = [{ ...b, deleted }];
  const id = uid(),
    file = uid();
  const meta = { id, title: "Recipe", updated: deleted };
  const chat = {
    ...meta,
    created: deleted,
    msgs: [
      {
        id: uid(),
        role: "user",
        at: deleted,
        text: "coriander",
        parts: [],
        files: [{ id: file, name: "recipe.txt", size: 1, type: "text/plain" }],
      },
    ],
  };
  await page.goto("/");
  await expect(page.locator(".dashboard")).toBeVisible();
  await storage(page, {
    ...Object.fromEntries(
      Object.entries(data).map(([k, v]) => ["nook:" + k, JSON.stringify(v)]),
    ),
    ["scene:" + b.id]: "null",
    "ai:chats": "[]",
    "ai:trash": JSON.stringify([{ ...meta, deleted }]),
    ["chat:" + id]: JSON.stringify(chat),
    ["aifile:" + file]: "YQ==",
  });
  await page.reload();
  await page.getByRole("button", { name: "Trash", exact: true }).click();
  await expect(page.locator(".trash-page")).toBeVisible();
  return { id, file, boardId: b.id };
}
test("trash filters and restores with AI off, then permanently removes only the confirmed board", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 640 });
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
  const { id, file, boardId } = await seed(page, 0);
  const rows = page.locator(".trash-list .result");
  await expect(rows).toHaveCount(6);
  await expect(page.getByText("Kept indefinitely")).toBeVisible();
  for (const label of [
    "Tasks",
    "Notes",
    "Boards",
    "Calendar",
    "Repayments",
    "AI chats",
  ]) {
    await page.getByRole("button", { name: label + " 1", exact: true }).click();
    await expect(rows).toHaveCount(1);
  }
  await page.getByRole("button", { name: "All 6", exact: true }).click();
  const search = page.getByLabel("Search trash");
  await search.fill("needle");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("First line");
  await rows.getByRole("button", { name: "Restore" }).click();
  await expect(rows).toHaveCount(0);
  await search.fill("coriander");
  await expect(rows).toContainText("Recipe");
  await rows.getByRole("button", { name: "Restore" }).click();
  await expect(rows).toHaveCount(0);
  await search.clear();
  await expect(rows).toHaveCount(4);
  const plan = rows.filter({ hasText: "Plan" });
  await plan.getByTitle("Delete permanently").click();
  await page.keyboard.press("Escape");
  await expect(plan.getByTitle("Delete permanently")).toBeVisible();
  await plan.getByTitle("Delete permanently").click();
  await plan.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(rows).toHaveCount(3);
  await expect
    .poll(async () => (await storage(page))["scene:" + boardId])
    .toBeUndefined();
  const stored = await storage(page);
  expect(JSON.parse(stored["ai:chats"])[0].id).toBe(id);
  expect(JSON.parse(stored["ai:trash"])).toEqual([]);
  expect(stored["aifile:" + file]).toBe("YQ==");
  expect(JSON.parse(stored["nook:notes"])[0].deleted).toBeUndefined();
});
test("one day retention expires all types including chats and unshared attachments", async ({
  page,
}) => {
  const { id, file } = await seed(page, 1);
  await expect
    .poll(async () =>
      Object.keys(await storage(page)).filter(
        (k) => k === "chat:" + id || k === "aifile:" + file,
      ),
    )
    .toEqual([]);
  await expect(page.getByText("Trash is empty")).toBeVisible();
});
test("backup restores a permanently removed chat, its trash index and its attachment", async ({
  page,
}) => {
  const { id, file } = await seed(page, 30);
  const recipe = page
    .locator(".trash-list .result")
    .filter({ hasText: "Recipe" });
  await expect(recipe).toBeVisible();
  const settings = page.getByRole("button", { name: "Settings", exact: true });
  await settings.click();
  const downloaded = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export backup" }).click();
  const path = await (await downloaded).path();
  await expect(page.getByText("Backup exported")).toBeVisible();
  await page.keyboard.press("Escape");
  await recipe.getByTitle("Delete permanently").click();
  await recipe.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(recipe).toHaveCount(0);
  const after = await storage(page);
  expect(after["chat:" + id]).toBeUndefined();
  expect(after["aifile:" + file]).toBeUndefined();
  await settings.click();
  const picked = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Import backup" }).click();
  page.once("dialog", (dialog) => dialog.accept());
  await (await picked).setFiles(path);
  await expect(page.locator(".dashboard")).toBeVisible();
  await page.getByRole("button", { name: "Trash", exact: true }).click();
  await expect(recipe).toBeVisible();
  expect((await storage(page))["aifile:" + file]).toBe("YQ==");
});
