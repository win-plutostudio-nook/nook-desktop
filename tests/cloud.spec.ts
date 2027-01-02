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
  "/admin/config": () => ({ todayEnabled: false, time: "07:00", timezone: "America/Toronto", language: "en", modules: [], todayModel: "", chatModel: "", todayKeySet: false, chatKeySet: false, provider: "" }),
  "/admin/audit": () => ({ events: [] }),
  "/admin/revoke": (b) => ((s.devices = s.devices.filter((d) => d.id !== b.id)), {}),
};
const device = { host: "https://nook.test", device: "me" };
export const cloudLink = () => (s.session ? device : undefined);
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
  s.sessions = (s.sessions ?? 0) + 1;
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
  s.calls.push(["sync", { confirm: o.confirm, chats: o.chats }]);
  const { signal, onProgress } = o;
  const halt = () => {
    if (signal?.aborted) throw Error("Sync interrupted");
  };
  onProgress?.({ stage: "checking" });
  // Tests walk through the stages by hand, and a stop ends the wait.
  if (s.steps)
    await new Promise((yes, no) => {
      s.step = (progress) => onProgress?.(progress);
      s.finish = yes;
      s.break = (text) => no(Error(text));
      signal?.addEventListener("abort", () => no(Error("Sync interrupted")));
    });
  halt();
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

const progress = (p: Page) => p.getByRole("region", { name: "同步进度" });
const stepping = (p: Page) => expect.poll(() => cloud(p, (s) => !!s.step));
const step = (p: Page, value: object) =>
  cloud(p, (s, value) => s.step(value), value);

test("a first merge shows real stages and counts, then its result", async ({
  page: p,
}) => {
  await open(p, {
    session: admin,
    preview: { local: 101, remote: 0, conflicts: 0 },
  });
  await settings(p);
  const merge = p.getByRole("region", { name: "首次同步" });
  await expect(merge.locator("dd")).toHaveText(["101", "0"]);
  await cloud(p, (s) => void (s.steps = true));
  await merge.getByRole("button", { name: "备份并合并" }).click();
  // The counts from before the merge must not linger.
  await expect(merge).toHaveCount(0);
  const run = progress(p);
  const stop = run.getByRole("button", { name: "停止" });
  const bar = run.getByRole("progressbar");
  await stepping(p).toBe(true);
  for (const [stage, label] of [
    ["preparing", "正在整理"],
    ["downloading", "正在下载"],
    ["backup", "保存备份"],
    ["uploading", "正在上传"],
    ["verifying", "正在核对"],
  ]) {
    await step(p, { stage });
    await expect(run.getByRole("status")).toHaveText(label);
    await expect(stop).toBeEnabled();
    await expect(bar).not.toHaveAttribute("aria-valuenow");
  }
  await step(p, { stage: "uploading", done: 40, total: 101 });
  await expect(run).toContainText("40 / 101 条");
  await expect(bar).toHaveAttribute("aria-valuenow", "40");
  // Closing the dialog leaves the merge running.
  await p.getByTitle("关闭", { exact: true }).click();
  await p.keyboard.press("Escape");
  await p.locator(".sync-foot").click();
  await expect(run).toContainText("40 / 101 条");
  await step(p, { stage: "applying" });
  await expect(run.getByRole("status")).toHaveText("正在写入此设备");
  await expect(stop).toBeDisabled();
  await cloud(p, (s) => s.finish());
  await expect(p.getByText("合并完成")).toBeVisible();
  await expect(run).toHaveCount(0);
  await expect(merge).toHaveCount(0);
  // Asked once, merged once.
  expect(
    await cloud(
      p,
      (s) => s.calls.filter((c: any) => c[0] === "sync" && c[1].confirm).length,
    ),
  ).toBe(1);
});

test("a stopped merge says what is uncertain and can resume", async ({
  page: p,
}) => {
  await open(p, {
    session: admin,
    preview: { local: 101, remote: 0, conflicts: 0 },
  });
  await settings(p);
  await cloud(p, (s) => void (s.steps = true));
  await p.getByRole("button", { name: "备份并合并" }).click();
  await stepping(p).toBe(true);
  await step(p, { stage: "uploading", done: 40, total: 101 });
  await progress(p).getByRole("button", { name: "停止" }).click();
  await expect(progress(p)).toHaveCount(0);
  await expect(p.getByText("部分内容可能已上传")).toBeVisible();
  await expect(p.getByText("自动同步已暂停")).toBeVisible();
  await expect(p.getByRole("checkbox", { name: "自动同步" })).not.toBeChecked();
  await expect(p.getByRole("region", { name: "首次同步" })).toHaveCount(0);
  await cloud(p, (s) => void (s.steps = false));
  await p.getByRole("button", { name: "继续合并" }).click();
  await expect(p.getByText("合并完成")).toBeVisible();
  const runs = await cloud(p, (s) =>
    s.calls.filter((c: string[]) => c[0] === "sync").map((c: any) => c[1]),
  );
  expect(runs.at(-1)).toMatchObject({ confirm: true });
});

test("each way a merge can fail is named and offers the right way on", async ({
  page: p,
}) => {
  await open(p, {
    session: admin,
    preview: { local: 3, remote: 1, conflicts: 0 },
  });
  await settings(p);
  await cloud(p, (s) => void (s.steps = true));
  const card = p.locator(".sync-run");
  let next = "备份并合并";
  for (const [error, text, action] of [
    ["Backup cancelled", "备份已取消，尚未合并", "备份并合并"],
    ["Sync timeout", "服务器响应超时", "继续合并"],
    ["HTTP 503", "服务器出错（503）", "继续合并"],
    ["Cannot reach Nook server", "无法连接服务器", "继续合并"],
    ["Invalid sync data", "数据校验失败", "继续合并"],
    ["Sync confirmation required", "合并前需要重新确认", "重新检查"],
  ]) {
    await cloud(p, (s) => void (s.step = null));
    await p.getByRole("button", { name: next }).click();
    await stepping(p).toBe(true);
    await cloud(p, (s, error) => s.break(error), error);
    await expect(card).toContainText(text);
    await expect(card).not.toContainText("未做更改");
    await expect(card.getByRole("button", { name: action })).toBeVisible();
    next = action;
  }
  // Checking again brings fresh counts, and nothing merges by itself.
  await cloud(p, (s) => {
    s.steps = false;
    s.preview = { local: 3, remote: 2, conflicts: 0 };
  });
  await card.getByRole("button", { name: "重新检查" }).click();
  const merge = p.getByRole("region", { name: "首次同步" });
  await expect(merge.locator("dd")).toHaveText(["3", "2"]);
  await expect(card).toHaveCount(0);
});

const unmerged = {
  session: admin,
  preview: { local: 101, remote: 0, conflicts: 0 },
};
const later = (p: Page, ms: number) =>
  p.evaluate((ms) => {
    const now = Date.now;
    Date.now = () => now() + ms;
  }, ms);
const breaks = async (p: Page, button: string, stage: string, text: string) => {
  await cloud(p, (s) => {
    s.steps = true;
    s.step = null;
  });
  await p.getByRole("button", { name: button }).click();
  await stepping(p).toBe(true);
  await step(p, { stage });
  await cloud(p, (s, text) => s.break(text), text);
};

test("waiting on one large upload keeps moving and tells the real time", async ({
  page: p,
}) => {
  await open(p, unmerged);
  await settings(p);
  await cloud(p, (s) => void (s.steps = true));
  await p.getByRole("button", { name: "备份并合并" }).click();
  // No waiting for progress or the Stop button.
  expect(await progress(p).count()).toBe(1);
  await stepping(p).toBe(true);
  await step(p, { stage: "uploading", done: 0, total: 101 });
  const run = progress(p);
  await expect(run).toContainText("0 / 101 条");
  await expect(run).not.toContainText("已等待");
  const bar = run.getByRole("progressbar");
  await expect(bar).not.toHaveAttribute("aria-valuenow");
  await expect(bar.locator("i")).toHaveCSS("animation-name", "sync-sweep");
  await expect(run).toContainText(/0 \/ 101 条 · 已等待 [2-4] 秒/);
  // Reopening shows the whole wait. The count never moves by itself.
  await later(p, 63_000);
  await p.getByTitle("关闭", { exact: true }).click();
  await p.keyboard.press("Escape");
  await p.locator(".sync-foot").click();
  await expect(run).toContainText(/0 \/ 101 条 · 已等待 1:\d\d/);
  await expect(run.getByRole("button", { name: "停止" })).toBeEnabled();
  await step(p, { stage: "uploading", done: 60, total: 101 });
  await expect(bar).toHaveAttribute("aria-valuenow", "60");
  await expect(run).not.toContainText("已等待 1:");
});

test("a failed first merge keeps its error through a session check", async ({
  page: p,
}) => {
  await open(p, unmerged);
  await settings(p);
  await breaks(p, "备份并合并", "uploading", "Sync timeout");
  const card = p.locator(".sync-run");
  await expect(card).toContainText("服务器响应超时");
  await expect(card).toContainText("停在：正在上传");
  await expect(card).toContainText("部分内容可能已上传");
  const [checks, runs] = await cloud(p, (s) => [s.sessions, s.calls.length]);
  await later(p, 20_000);
  await p.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => cloud(p, (s) => s.sessions)).toBe(checks + 1);
  await p.waitForTimeout(600);
  await expect(card).toContainText("服务器响应超时");
  await expect(card).toContainText("停在：正在上传");
  await expect(p.getByText(/已同步|合并完成/)).toHaveCount(0);
  await expect(p.getByRole("region", { name: "首次同步" })).toHaveCount(0);
  const since = await cloud(
    p,
    (s, n) => s.calls.slice(n).filter((c: string[]) => c[0] === "sync").length,
    runs,
  );
  expect(since).toBe(0);
  // Resuming shows progress at once.
  await cloud(p, (s) => void (s.step = null));
  await p.getByRole("button", { name: "继续合并" }).click();
  expect(await progress(p).count()).toBe(1);
});

test("changing automatic sync or chats after a failed merge asks afresh", async ({
  page: p,
}) => {
  await open(p, unmerged);
  await settings(p);
  const merge = p.getByRole("region", { name: "首次同步" });
  const auto = p.getByRole("checkbox", { name: "自动同步" });
  await auto.click();
  for (const box of [auto, p.getByRole("checkbox", { name: "同步 AI 对话" })]) {
    await breaks(p, "备份并合并", "downloading", "HTTP 503");
    await expect(p.locator(".sync-run")).toContainText("停在：正在下载");
    await expect(p.locator(".sync-run")).not.toContainText("可能已上传");
    await cloud(p, (s) => void (s.steps = false));
    await box.click();
    await expect(merge.locator("dd")).toHaveText(["101", "0"]);
    await expect(p.locator(".sync-run")).toHaveCount(0);
  }
});

test("local save failures are precise, and a lost marker is checked, not merged", async ({
  page: p,
}) => {
  await open(p, unmerged);
  await settings(p);
  const card = p.locator(".sync-run");
  await breaks(p, "备份并合并", "applying", "Sync local write failed");
  await expect(card).toContainText("未能将数据保存到此设备");
  await breaks(p, "继续合并", "applying", "Sync marker failed");
  await expect(card).toContainText("同步进度未能保存到此设备，请重新检查");
  await cloud(p, (s) => {
    s.steps = false;
    s.preview = null;
  });
  await card.getByRole("button", { name: "重新检查" }).click();
  await expect(card).toContainText("已同步");
  const last = await cloud(
    p,
    (s) => s.calls.filter((c: any) => c[0] === "sync").at(-1)[1],
  );
  expect(last.confirm).toBeFalsy();
});

test("after a restart a stopped merge starts from a new check", async ({
  page: p,
}) => {
  await open(p, unmerged);
  await settings(p);
  await cloud(p, (s) => void (s.steps = true));
  await p.getByRole("button", { name: "备份并合并" }).click();
  await stepping(p).toBe(true);
  await progress(p).getByRole("button", { name: "停止" }).click();
  await expect(p.getByText("同步已停止")).toBeVisible();
  await p.reload();
  await settings(p);
  await expect(p.getByText("尚未同步")).toBeVisible();
  expect(await syncs(p)).toBe(0);
  await p.getByRole("button", { name: "开始检查" }).click();
  await expect(
    p.getByRole("region", { name: "首次同步" }).locator("dd"),
  ).toHaveText(["101", "0"]);
});

test("a failed manual sync never turns into a success", async ({ page: p }) => {
  await open(p, { session: admin });
  await expect.poll(() => syncs(p)).toBe(1);
  await settings(p);
  await breaks(p, "立即同步", "downloading", "Cannot reach Nook server");
  const card = p.locator(".sync-run");
  await expect(card).toContainText("无法连接服务器");
  await expect(p.getByText("已同步")).toHaveCount(0);
  await cloud(p, (s) => void (s.step = null));
  await card.getByRole("button", { name: "重试" }).click();
  expect(await progress(p).count()).toBe(1);
  await stepping(p).toBe(true);
  await cloud(p, (s) => s.finish());
  await expect(card).toContainText("已同步");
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
    const box = p.locator("dialog[open]").last();
    await cloud(p, (s) => void (s.steps = true));
    await p.getByRole("button", { name: "Back up and merge" }).click();
    await stepping(p).toBe(true);
    await step(p, { stage: "uploading", done: 1, total: 2 });
    await expect(box).toContainText("1 of 2 records");
    expect(await box.innerHTML()).not.toMatch(cjk);
    await p.getByRole("button", { name: "Stop", exact: true }).click();
    await expect(box).toContainText("Some records may already be uploaded");
    expect(await box.innerHTML()).not.toMatch(cjk);
    await p.getByRole("button", { name: "Disconnect" }).click();
    await p.getByRole("button", { name: "Confirm disconnect" }).click();
    await expect(p.getByLabel("Server or invite link")).toBeVisible();
    expect(await p.locator("dialog[open]").last().innerHTML()).not.toMatch(cjk);
  });
});
