import { test, expect, type Page } from "@playwright/test";
import { note } from "../src/model";

// A stand-in for src/cloud.ts with the same exports. State lives on window,
// so a test can play the server's side.
const stub = `
const s = (window.__cloud = Object.assign(
  {
    session: null, claims: [], calls: [], pending: [], devices: [],
    preview: null, remote: null, today: { text: "", at: 0 }, fail: null,
  },
  JSON.parse(sessionStorage.getItem("cloud") || "{}"),
));
const answers = {
  "/admin/pending": () => ({ requests: s.pending }),
  "/admin/devices": () => ({ devices: s.devices }),
  "/pair/invite": () => ({ url: "https://nook.test/#invite=abc", expires: Date.now() + 60000 }),
  "/admin/approve": (b) => {
    if (b.code !== "12345678") throw Error("HTTP 403");
    s.pending = [];
    s.devices.push({ id: b.id, name: "Phone", role: b.role, temporary: false, expires: 0, lastSeen: Date.now() });
    return {};
  },
  "/admin/deny": () => ((s.pending = []), {}),
  "/admin/revoke": (b) => ((s.devices = s.devices.filter((d) => d.id !== b.id)), {}),
};
export const connected = () => !!s.session;
export const connect = async (url, name) => {
  s.calls.push(["connect", url, name]);
  return { id: "r", secret: "x", code: "48291375", expires: Date.now() + 60000 };
};
export const claim = async () => {
  if (!s.grant) return false;
  s.session = s.grant;
  return true;
};
export const session = async () => {
  if (s.fail) throw Error(s.fail);
  return s.session;
};
export const disconnect = async () => { s.session = null; };
export const api = async (path, body) => {
  s.calls.push([path, body]);
  if (path === "/today") {
    if (body) s.today = { text: "Rewritten plan", at: Date.now() };
    return s.today;
  }
  return answers[path](body);
};
export const sync = async (data, apply, o = {}) => {
  s.calls.push(["sync", o]);
  if (s.preview && !o.confirm) return { preview: s.preview, conflicts: 0, at: 0 };
  const conflicts = s.preview?.conflicts ?? 0;
  s.preview = null;
  if (s.hold) await new Promise((yes) => (s.release = yes));
  await apply(s.remote ? { ...data, notes: [...data.notes, ...s.remote] } : data);
  s.remote = null;
  return { conflicts, at: Date.now() };
};
`;
const admin = {
  id: "me",
  name: "Linux",
  role: "admin",
  temporary: false,
  workspace: "w",
  expires: 0,
  todayEnabled: false,
};
type State = Record<string, any>;
const cloud = (p: Page, work: (s: State, arg: any) => unknown, arg?: unknown) =>
  p.evaluate(
    ([code, arg]) =>
      new Function("s", "arg", `return (${code})(s, arg)`)(
        (window as any).__cloud,
        arg,
      ),
    [work.toString(), arg] as const,
  );
const syncs = (p: Page) =>
  cloud(p, (s) => s.calls.filter((c: string[]) => c[0] === "sync").length);
async function open(p: Page, state: State = {}) {
  p.on("pageerror", (e) => {
    throw e;
  });
  await p.route("**/src/cloud.ts*", (route) =>
    route.fulfill({ contentType: "text/javascript", body: stub }),
  );
  await p.addInitScript((state) => {
    if (!sessionStorage.getItem("cloud"))
      sessionStorage.setItem("cloud", JSON.stringify(state));
  }, state);
  await p.goto("/");
  await expect(p.locator(".dashboard")).toBeVisible();
}
const settings = async (p: Page) => {
  await p.getByRole("button", { name: "设置", exact: true }).click();
  await p.getByRole("button", { name: "同步与设备" }).click();
};

test("without a server nothing changes and nothing is contacted", async ({
  page: p,
}) => {
  await open(p);
  await expect(p.locator(".sync-foot")).toHaveCount(0);
  expect(await cloud(p, (s) => s.calls)).toEqual([]);
});

test("pairing shows a code, then asks before the first merge", async ({
  page: p,
}) => {
  await open(p, { preview: { local: 3, remote: 5, conflicts: 2 } });
  await settings(p);
  await p.getByLabel("服务器或邀请链接").fill("https://nook.test/#invite=abc");
  await p.getByLabel("设备名称").fill("书房");
  await p.getByRole("button", { name: "连接", exact: true }).click();
  await expect(p.getByLabel("配对码")).toHaveText("48291375");
  expect(await cloud(p, (s) => s.calls[0])).toEqual([
    "connect",
    "https://nook.test/#invite=abc",
    "书房",
  ]);
  await cloud(p, (s, grant) => void (s.grant = grant), admin);
  const merge = p.getByRole("region", { name: "首次同步" });
  await expect(merge.locator("dd")).toHaveText(["3", "5"]);
  await expect(merge).toContainText("2 处冲突");
  // Nothing runs by itself until the user decides.
  const before = await syncs(p);
  await p.evaluate(() => window.dispatchEvent(new Event("online")));
  await p.waitForTimeout(3300);
  expect(await syncs(p)).toBe(before);
  await merge.getByRole("button", { name: "备份并合并" }).click();
  await expect(merge).toHaveCount(0);
  await expect(p.getByText("2 处冲突，两个版本均已保留")).toBeVisible();
  await p.getByTitle("知道了").click();
  await expect(p.getByText("2 处冲突，两个版本均已保留")).toHaveCount(0);
});

test("local edits sync by themselves and survive one in flight", async ({
  page: p,
}) => {
  await open(p, { session: admin });
  await expect.poll(() => syncs(p)).toBe(1);
  await p.locator("nav").getByText("随记", { exact: true }).click();
  const saved = (text: string) => p.locator(".nn-name", { hasText: text });
  const write = async (text: string) => {
    await p.getByPlaceholder("记下此刻…").fill(text);
    await p.getByTitle("保存随记").click();
    await expect(saved(text)).toBeVisible();
  };
  await cloud(
    p,
    (s, remote) => {
      s.hold = true;
      s.remote = remote;
    },
    [note("来自手机")],
  );
  await write("第一条");
  await expect.poll(() => cloud(p, (s) => !!s.release)).toBe(true);
  await write("同步途中");
  await cloud(p, (s) => {
    s.hold = false;
    s.release();
  });
  await expect(saved("来自手机")).toBeVisible();
  await expect(saved("同步途中")).toBeVisible();
  // The edit made meanwhile is sent, then it settles.
  await expect.poll(() => syncs(p), { timeout: 8000 }).toBe(3);
  await p.waitForTimeout(3500);
  expect(await syncs(p)).toBe(3);
  await p.reload();
  await p.locator("nav").getByText("随记", { exact: true }).click();
  await expect(saved("来自手机")).toBeVisible();
  await expect(saved("同步途中")).toBeVisible();
});

test("an admin approves, invites and removes devices", async ({ page: p }) => {
  await open(p, {
    session: admin,
    devices: [{ ...admin, lastSeen: 1 }],
    pending: [{ id: "phone", name: "Phone", temporary: false, expires: 0 }],
  });
  await settings(p);
  const request = p.getByRole("form", { name: "Phone" });
  await expect(request.getByRole("button", { name: "批准" })).toBeDisabled();
  await request.getByLabel("配对码").fill("0000 0000");
  await request.getByRole("button", { name: "批准" }).click();
  await expect(request).toContainText("配对码不正确或已过期");
  await request.getByLabel("配对码").fill("12345678");
  await request.getByRole("button", { name: "只读" }).click();
  await request.getByRole("button", { name: "批准" }).click();
  await expect(request).toHaveCount(0);
  const devices = p.getByRole("region", { name: "设备" });
  await expect(devices).toContainText("Phone");
  await expect(devices).toContainText("只读");
  await devices.getByRole("button", { name: "添加设备" }).click();
  await expect(p.getByRole("img", { name: "邀请二维码" })).toBeVisible();
  await devices.getByRole("button", { name: "移除" }).click();
  await expect(devices).toContainText("Phone");
  await devices.getByRole("button", { name: "确认移除" }).click();
  await expect(devices).not.toContainText("Phone");
});

test("the server's Today replaces the local brief and refreshes", async ({
  page: p,
}) => {
  await open(p, {
    session: { ...admin, todayEnabled: true },
    today: { text: "先交报告。\n\n- 准备周会", at: Date.now() },
  });
  const today = p.locator(".today-server");
  await expect(today).toContainText("先交报告");
  await expect(p.locator(".today-brief")).toHaveCount(1);
  await p.getByRole("button", { name: "刷新简报" }).click();
  await expect(today).toContainText("Rewritten plan");
  // Offline keeps the last text.
  await p.evaluate(() => {
    const s = JSON.parse(sessionStorage.getItem("cloud")!);
    sessionStorage.setItem(
      "cloud",
      JSON.stringify({ ...s, fail: "Nook connection failed" }),
    );
  });
  await p.reload();
  await expect(today).toContainText("Rewritten plan");
  await expect(p.locator(".sync-foot[data-alert]")).toBeVisible();
});

test("a revoked device keeps its data and asks to pair again", async ({
  page: p,
}) => {
  await open(p, { session: admin });
  await expect.poll(() => syncs(p)).toBe(1);
  await cloud(p, (s) => void (s.session = null));
  await settings(p);
  await p.getByRole("button", { name: "立即同步" }).click();
  await expect(p.getByText("此设备的授权已结束")).toBeVisible();
  await expect(p.getByLabel("服务器或邀请链接")).toBeVisible();
});

test("the app lock covers the page at launch and on demand", async ({
  page: p,
}) => {
  await open(p);
  await p.getByRole("button", { name: "设置", exact: true }).click();
  await p.getByRole("checkbox", { name: "应用锁" }).click();
  await p.getByLabel("密码", { exact: true }).fill("2468");
  await p.getByLabel("再次输入").fill("2469");
  await p.getByRole("button", { name: "启用" }).click();
  await expect(p.getByText("两次输入不一致")).toBeVisible();
  await p.getByLabel("再次输入").fill("2468");
  await p.getByRole("button", { name: "启用" }).click();
  await p.getByRole("button", { name: "立即锁定" }).click();
  const lock = p.getByRole("dialog", { name: "已锁定" });
  await expect(lock).toBeVisible();
  // Escape and shortcuts don't reach past it.
  for (const key of ["Escape", "Escape", "Escape", "Control+k"])
    await p.keyboard.press(key);
  await p.waitForTimeout(100);
  await expect(lock).toBeVisible();
  await expect(p.getByPlaceholder("搜索间白")).toHaveCount(0);
  await p.reload();
  await expect(lock).toBeVisible();
  await lock.getByLabel("密码").fill("1111");
  await p.keyboard.press("Enter");
  await expect(lock).toContainText("密码错误");
  await lock.getByLabel("密码").fill("2468");
  await p.keyboard.press("Enter");
  await expect(lock).toHaveCount(0);
  await expect(p.locator(".dashboard")).toBeVisible();
  // Turning it off takes the passcode again.
  await p.getByRole("button", { name: "设置", exact: true }).click();
  await p.getByRole("checkbox", { name: "应用锁" }).click();
  await p.getByLabel("密码", { exact: true }).fill("2468");
  await p.getByRole("button", { name: "关闭", exact: true }).last().click();
  await expect(p.getByLabel("密码", { exact: true })).toHaveCount(0);
  await expect(p.getByRole("checkbox", { name: "应用锁" })).not.toBeChecked();
  await p.reload();
  await expect(p.locator(".dashboard")).toBeVisible();
  await expect(lock).toHaveCount(0);
});

test.describe("English", () => {
  test.use({ locale: "en-US" });
  test("the sync and lock screens have no Chinese left", async ({
    page: p,
  }) => {
    await open(p, {
      session: admin,
      preview: { local: 1, remote: 1, conflicts: 1 },
      pending: [{ id: "a", name: "Phone", temporary: true, expires: 0 }],
      devices: [{ ...admin, lastSeen: 1 }],
    });
    await p.getByRole("button", { name: "Settings", exact: true }).click();
    await p.getByRole("button", { name: "Sync and devices" }).click();
    await p.getByRole("button", { name: "Add a device" }).click();
    await expect(p.getByRole("form", { name: "Phone" })).toBeVisible();
    const cjk = /[\u4e00-\u9fff]/;
    expect(await p.locator("dialog[open]").last().innerHTML()).not.toMatch(cjk);
    await p.getByRole("button", { name: "Disconnect" }).click();
    await p.getByRole("button", { name: "Confirm disconnect" }).click();
    await expect(p.getByLabel("Server or invite link")).toBeVisible();
    expect(await p.locator("dialog[open]").last().innerHTML()).not.toMatch(cjk);
  });
});
