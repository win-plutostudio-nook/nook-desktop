import { test, expect, type Page } from "@playwright/test";

// Only the paired server is replaced: what it offers, and what it is asked.
const stub = `
const s = (window.__cloud = Object.assign(
  { session: null, config: null, calls: [], fail: false },
  JSON.parse(sessionStorage.getItem("server") || "{}"),
));
const device = { host: "https://nook.test", device: "me" };
export const cloudLink = () => (s.session ? device : undefined);
export const connected = () => !!s.session;
export const connect = async () => {};
export const claim = async () => false;
export const session = async () => s.session && { ...s.session };
export const disconnect = async () => { s.session = null; };
export const api = async (path, body) => {
  s.calls.push([path, body]);
  if (s.fail) throw Error("Cannot reach Nook server");
  if (path === "/ai") return structuredClone(s.config);
  return { text: "", at: 0 };
};
export const sync = async (data, apply) => {
  await apply(data);
  return { conflicts: 0, at: Date.now() };
};
`;
const session = {
  id: "me",
  name: "Linux",
  role: "write",
  temporary: false,
  workspace: "w",
  expires: 0,
  todayEnabled: false,
};
const deep = {
  id: "deep",
  name: "Team DeepSeek",
  kind: "deepseek",
  api: "chat",
  base: "https://api.deepseek.com",
  models: ["deepseek-flash", "deepseek-v4-pro"],
  model: "deepseek-flash",
  effort: "",
  maxTokens: 0,
  system: "",
  search: false,
  keySet: true,
};
const config = {
  providers: [deep],
  routes: {
    chat: { provider: "deep", model: "deepseek-v4-pro", effort: "high" },
    minutes: { provider: "deep", model: "deepseek-flash", effort: "" },
  },
  modules: ["work", "life", "daily", "notes", "calendar"],
  revision: "r1",
};
async function open(p: Page, state: object) {
  p.on("pageerror", (e) => {
    throw e;
  });
  await p.route("**/src/cloud.ts*", (route) =>
    route.fulfill({ contentType: "text/javascript", body: stub }),
  );
  await p.addInitScript(
    (state) => sessionStorage.setItem("server", JSON.stringify(state)),
    state,
  );
  await p.goto("/");
  await settings(p);
}
async function settings(p: Page) {
  await p.getByRole("button", { name: "设置" }).click();
  await p.getByRole("checkbox", { name: "AI" }).check();
  await p.getByRole("button", { name: "AI 服务" }).click();
}
const source = (p: Page, name: string) =>
  p.getByRole("radiogroup", { name: "AI 来源" }).getByRole("radio", { name });
const stored = (p: Page) =>
  p.evaluate(
    () =>
      new Promise<any>((resolve, reject) => {
        const db = indexedDB.open("nook", 1);
        db.onerror = () => reject(db.error);
        db.onsuccess = () => {
          const get = db.result
            .transaction("entries")
            .objectStore("entries")
            .get("nook:settings");
          get.onsuccess = () => resolve(JSON.parse(get.result ?? "{}").ai);
          db.result.close();
        };
      }),
  );

test("without a paired server AI stays on this device and asks before changes", async ({
  page: p,
}) => {
  await open(p, {});
  await expect(source(p, "本机")).toBeChecked();
  await expect(source(p, "服务器")).toBeDisabled();
  await expect(p.getByRole("radio", { name: "每次确认" })).toBeChecked();
  const meetings = p.getByRole("checkbox", { name: "会议记录 · 提问" });
  await expect(meetings).not.toBeChecked();
  await meetings.check();
  await p.getByRole("radio", { name: "自动新建" }).click();
  await expect(p.getByText("修改和删除仍需确认")).toBeVisible();
  await expect
    .poll(() => stored(p))
    .toMatchObject({ writeMode: "create", meetingAccess: true });
});

test("the server's models are fixed, its limits only narrow, and this device's setup survives", async ({
  page: p,
}) => {
  await open(p, { session, config });
  await p
    .getByRole("group", { name: "添加服务" })
    .getByRole("button", { name: "GLM" })
    .click();
  await p.getByRole("checkbox", { name: "会议记录 · 提问" }).check();
  await expect.poll(async () => (await stored(p)).providers?.length).toBe(1);
  const before = await stored(p);

  await source(p, "服务器").click();
  const routes = p.locator(".ai-routes dd");
  await expect(routes).toHaveText([
    "Team DeepSeek · deepseek-v4-pro · high",
    "未设置",
    "Team DeepSeek · deepseek-flash",
    "未设置",
  ]);
  await expect(p.getByRole("group", { name: "添加服务" })).toHaveCount(0);
  await expect(p.getByLabel("简报模型")).toHaveCount(0);
  await expect(p.getByLabel("纪要模型")).toHaveCount(0);
  for (const name of ["白板 · 提问", "还款 · 提问", "会议记录 · 提问"]) {
    await expect(p.getByRole("checkbox", { name })).toBeDisabled();
    await expect(p.getByRole("checkbox", { name })).not.toBeChecked();
  }
  await expect(p.getByRole("checkbox", { name: "工作 · 提问" })).toBeEnabled();
  await expect.poll(() => stored(p)).toEqual({ ...before, source: "server" });

  await p.keyboard.press("Escape");
  await p.keyboard.press("Escape");
  await p.locator("nav").getByText("AI", { exact: true }).click();
  await expect(p.locator(".ai-fixed")).toHaveText("服务器 · deepseek-v4-pro");
  await expect(p.getByLabel("思考强度")).toHaveCount(0);

  await settings(p);
  await source(p, "本机").click();
  await expect(p.locator(".ai-service-head")).toContainText("GLM");
  await expect(
    p.getByRole("checkbox", { name: "会议记录 · 提问" }),
  ).toBeChecked();
});

test("an unreachable server says so and can be tried again", async ({
  page: p,
}) => {
  await open(p, { session, config });
  await p.evaluate(() => void ((window as any).__cloud.fail = true));
  await source(p, "服务器").click();
  await expect(p.getByText("无法读取服务器 AI")).toBeVisible();
  await p.evaluate(() => void ((window as any).__cloud.fail = false));
  await p.getByRole("button", { name: "重试" }).click();
  await expect(p.locator(".ai-routes")).toBeVisible();
});

test("a server without a chat model points to its settings", async ({
  page: p,
}) => {
  await open(p, { session, config: { ...config, routes: {} } });
  await source(p, "服务器").click();
  await expect(p.locator(".ai-routes")).toBeVisible();
  await p.keyboard.press("Escape");
  await p.keyboard.press("Escape");
  await p.locator("nav").getByText("AI", { exact: true }).click();
  await p.getByRole("button", { name: "检查服务器 AI" }).click();
  await expect(source(p, "服务器")).toBeChecked();
});
