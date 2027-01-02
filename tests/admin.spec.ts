import { test, expect, type Page } from "@playwright/test";

// A stand-in for src/cloud.ts. Its admin routes follow server/business.mjs:
// keys go in and never come out, and the provider cannot be changed from here.
const stub = `
const s = (window.__cloud = Object.assign(
  { session: null, calls: [], fail: {}, hold: "", events: [], devices: [], keys: {}, config: null, turn: 1 },
  JSON.parse(sessionStorage.getItem("admin") || "{}"),
));
const refuse = (status) => { throw Error("HTTP " + status); };
const shown = () => ({ ...s.config, todayKeySet: !!s.keys.todayKey, chatKeySet: !!s.keys.chatKey });
const answers = {
  "/admin/pending": () => ({ requests: [] }),
  "/admin/devices": () => ({ devices: s.devices }),
  "/admin/audit": () => ({ events: s.events }),
  "/admin/backup": () => {
    s.events = [{ at: Date.now(), event: "backup", device: "me" }, ...s.events];
    return { ok: true };
  },
  "/admin/config": (b) => {
    if (!b) return shown();
    if (b.ai) {
      if (b.ai.revision !== s.config.ai.revision) refuse(409);
      const old = s.config.ai.providers;
      s.config.ai = {
        ...b.ai,
        revision: "r" + ++s.turn,
        providers: b.ai.providers.map(({ key, ...p }) => {
          const was = old.find((x) => x.id === p.id && x.base === p.base);
          return { ...p, keySet: key === undefined ? !!was?.keySet : !!key };
        }),
      };
      delete b.ai;
    }
    for (const [k, v] of Object.entries(b)) {
      if (k === "provider") refuse(403);
      if (k.endsWith("Set") || !(k in s.config || k.endsWith("Key"))) refuse(400);
      if (k.endsWith("Model") && !/^[!-~]{1,256}$/.test(v)) refuse(400);
      if (k.endsWith("Key")) s.keys[k] = v;
      else s.config[k] = v;
    }
    s.session.todayEnabled = s.config.todayEnabled;
    return shown();
  },
};
const device = { host: "https://nook.test", device: "me" };
export const cloudLink = () => (s.session ? device : undefined);
export const connected = () => !!s.session;
export const connect = async () => {};
export const claim = async () => false;
export const session = async () => {
  s.calls.push(["session"]);
  return s.session && { ...s.session };
};
export const disconnect = async () => { s.session = null; };
export const api = async (path, body) => {
  s.calls.push([path, body && structuredClone(body)]);
  if (s.hold === path && body) await new Promise((yes) => (s.release = yes));
  if (s.fail[path]) throw Error(s.fail[path]);
  if (path === "/today") return { text: "", at: 0 };
  return structuredClone(answers[path](body));
};
export const sync = async (data, apply) => {
  await apply(data);
  return { conflicts: 0, at: Date.now() };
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
const config = {
  todayEnabled: false,
  time: "07:00",
  timezone: "America/Toronto",
  language: "zh",
  modules: ["daily", "tasks", "schedule"],
  provider: "https://ai.example/v1",
  todayModel: "small-model",
  chatModel: "large-model",
};
const limited = { ...config, todayMaxTokens: null, chatMaxTokens: 8192 };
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
/** Every body sent to change the server's settings. */
const sent = (p: Page) =>
  cloud(p, (s) =>
    s.calls
      .filter((c: any[]) => c[0] === "/admin/config" && c[1])
      .map((c: any[]) => c[1]),
  );
async function open(p: Page, state: State = {}) {
  p.on("pageerror", (e) => {
    throw e;
  });
  await p.route("**/src/cloud.ts*", (route) =>
    route.fulfill({ contentType: "text/javascript", body: stub }),
  );
  await p.addInitScript(
    (state) => sessionStorage.setItem("admin", JSON.stringify(state)),
    { session: admin, config, ...state },
  );
  await p.goto("/");
  await p.getByRole("button", { name: /^(设置|Settings)$/ }).click();
  await p.getByRole("button", { name: /同步与设备|Sync and devices/ }).click();
  await expect(p.locator(".sync-status")).toBeVisible();
}
const ai = (p: Page) => p.getByRole("button", { name: /服务器今日与 AI/ });
const activity = (p: Page) =>
  p.getByRole("button", { name: /服务器记录与备份/ });
const save = (p: Page) => p.getByRole("button", { name: "保存", exact: true });

for (const [name, patch] of [
  ["an editor", { role: "write" }],
  ["a viewer", { role: "read" }],
  ["a temporary device", { temporary: true }],
] as const)
  test(`${name} sees no server administration and asks for none`, async ({
    page: p,
  }) => {
    await open(p, { session: { ...admin, ...patch } });
    await p.waitForTimeout(300);
    await expect(p.locator(".admin")).toHaveCount(0);
    const paths = await cloud(p, (s) => s.calls.map((c: string[]) => c[0]));
    expect(paths).not.toContain("/admin/config");
    expect(paths).not.toContain("/admin/audit");
  });

test("nothing is fetched until opened; only what changed is saved", async ({
  page: p,
}) => {
  await open(p);
  await expect(ai(p)).toContainText("用于网页和选择服务器 AI 的设备");
  expect(
    await cloud(p, (s) =>
      s.calls.some((c: string[]) => /config|audit/.test(c[0])),
    ),
  ).toBe(false);
  await ai(p).click();
  const brief = p.getByRole("group", { name: "服务器今日简报" });
  await expect(brief.getByLabel("简报模型")).toHaveValue("small-model");
  await expect(save(p)).toHaveCount(0);

  await brief.getByLabel("每天自动生成").check();
  await brief.getByLabel("简报时间").fill("06:30");
  await brief.getByLabel("时区").selectOption("Asia/Shanghai");
  await brief.getByRole("button", { name: "English" }).click();
  await brief.getByRole("button", { name: "还款" }).click();
  await brief.getByRole("button", { name: "任务" }).click();
  // On and off again is not a change.
  await brief.getByRole("button", { name: "随记" }).click();
  await brief.getByRole("button", { name: "随记" }).click();
  await p.getByLabel("对话模型").fill("  larger-model ");
  await expect(ai(p)).toContainText("有未保存的更改");
  const asked = await cloud(
    p,
    (s) => s.calls.filter((c: string[]) => c[0] === "session").length,
  );
  await save(p).click();
  await expect(p.getByText("已保存", { exact: true })).toBeVisible();
  await expect(save(p)).toHaveCount(0);
  expect(await sent(p)).toEqual([
    {
      todayEnabled: true,
      time: "06:30",
      timezone: "Asia/Shanghai",
      language: "en",
      modules: ["daily", "schedule", "loans"],
      chatModel: "larger-model",
    },
  ]);
  // Today appears or goes with the session.
  await expect
    .poll(() =>
      cloud(
        p,
        (s) => s.calls.filter((c: string[]) => c[0] === "session").length,
      ),
    )
    .toBeGreaterThan(asked as number);
  await expect(p.getByLabel("对话模型")).toHaveValue("larger-model");
});

test("keys are write-only, separate, and cleared one at a time", async ({
  page: p,
}) => {
  await open(p, { keys: { chatKey: "old-chat-secret" } });
  await ai(p).click();
  const brief = p.getByLabel("简报密钥", { exact: true });
  const chat = p.getByLabel("对话密钥", { exact: true });
  await expect(brief).toHaveAttribute("type", "password");
  await expect(brief).toHaveAttribute("placeholder", "未设置");
  await expect(chat).toHaveAttribute("placeholder", "已设置，输入以更换");
  await expect(chat).toHaveValue("");
  await brief.fill("sk-brief-secret");
  await save(p).click();
  await expect(p.getByText("已保存", { exact: true })).toBeVisible();
  await expect(brief).toHaveValue("");
  await expect(brief).toHaveAttribute("placeholder", "已设置，输入以更换");
  expect(await sent(p)).toEqual([{ todayKey: "sk-brief-secret" }]);

  // Clearing takes two presses, touches one key, and leaves other edits alone.
  await p.getByLabel("简报模型").fill("another-model");
  await p.getByRole("button", { name: "清除对话密钥" }).click();
  expect(await sent(p)).toHaveLength(1);
  await p.getByRole("button", { name: "确认清除" }).click();
  await expect(p.getByText("已清除密钥")).toBeVisible();
  expect(((await sent(p)) as object[])[1]).toEqual({ chatKey: "" });
  await expect(chat).toHaveAttribute("placeholder", "未设置");
  await expect(p.getByLabel("简报模型")).toHaveValue("another-model");
  await expect(save(p)).toBeVisible();
  const kept = await p.evaluate(
    () => JSON.stringify(localStorage) + document.body.innerHTML,
  );
  expect(kept).not.toMatch(/sk-brief-secret|old-chat-secret/);
});

test("the provider is shown, never sent, and a typed key waits if it moved", async ({
  page: p,
}) => {
  await open(p, { keys: { todayKey: "a", chatKey: "b" } });
  await ai(p).click();
  await expect(p.getByText("https://ai.example/v1")).toBeVisible();
  await expect(p.getByText("在服务器上修改，密钥会随之清除")).toBeVisible();
  const key = p.getByLabel("对话密钥", { exact: true });
  await key.fill("for-the-old-address");
  await cloud(p, (s) => {
    s.config.provider = "https://other.example/v1";
    s.keys = {};
  });
  await save(p).click();
  await expect(p.getByText("服务地址已变化，确认后再保存")).toBeVisible();
  await expect(p.getByText("https://other.example/v1")).toBeVisible();
  await expect(p.getByLabel("简报密钥", { exact: true })).toHaveAttribute(
    "placeholder",
    "未设置",
  );
  expect(await sent(p)).toEqual([]);
  await expect(key).toHaveValue("for-the-old-address");
  await save(p).click();
  await expect(p.getByText("已保存", { exact: true })).toBeVisible();
  expect(await sent(p)).toEqual([{ chatKey: "for-the-old-address" }]);
});

test("a failed save, folding, and typing meanwhile all keep the edits", async ({
  page: p,
}) => {
  await open(p);
  await ai(p).click();
  const model = p.getByLabel("简报模型");
  const key = p.getByLabel("简报密钥", { exact: true });
  await model.fill("new-model");
  await key.fill("typed-key");
  await cloud(
    p,
    (s) => void (s.fail["/admin/config"] = "Cannot reach Nook server"),
  );
  await save(p).click();
  await expect(p.getByText("无法连接服务器")).toBeVisible();
  await expect(model).toHaveValue("new-model");
  await expect(key).toHaveValue("typed-key");
  await ai(p).click();
  await expect(model).toBeHidden();
  await ai(p).click();
  await expect(model).toHaveValue("new-model");

  await cloud(p, (s) => {
    s.fail = {};
    s.hold = "/admin/config";
  });
  await save(p).click();
  await expect.poll(() => cloud(p, (s) => !!s.release)).toBe(true);
  await model.fill("newer-model");
  await p.getByLabel("对话模型").fill("other-model");
  await cloud(p, (s) => {
    s.hold = "";
    s.release();
  });
  await expect(p.getByText("已保存", { exact: true })).toBeVisible();
  await expect(key).toHaveValue("");
  await expect(model).toHaveValue("newer-model");
  await expect(p.getByLabel("对话模型")).toHaveValue("other-model");
  await save(p).click();
  await expect(save(p)).toHaveCount(0);
  expect(await sent(p)).toEqual([
    { todayModel: "new-model", todayKey: "typed-key" },
    { todayModel: "newer-model", chatModel: "other-model" },
  ]);
});

test("values the server would refuse cannot be saved; reset restores", async ({
  page: p,
}) => {
  await open(p);
  await ai(p).click();
  const model = p.getByLabel("对话模型");
  await model.fill("two words");
  await expect(model).toHaveAttribute("aria-invalid", "true");
  await expect(save(p)).toBeDisabled();
  await p.getByRole("button", { name: "还原" }).click();
  await expect(model).toHaveValue("large-model");
  await expect(save(p)).toHaveCount(0);
  await p.getByLabel("每天自动生成").check();
  await p.getByLabel("简报时间").fill("6:");
  await expect(save(p)).toBeDisabled();
  await p.getByRole("button", { name: "还原" }).click();
  await expect(p.getByLabel("简报时间")).toHaveValue("07:00");
  expect(await sent(p)).toEqual([]);
});

test("access lost while open removes the whole section", async ({
  page: p,
}) => {
  await open(p);
  await ai(p).click();
  await p.getByLabel("简报密钥", { exact: true }).fill("typed-key");
  await cloud(p, (s) => {
    s.session.role = "read";
    s.fail["/admin/config"] = "HTTP 403";
  });
  await save(p).click();
  await expect(p.locator(".admin")).toHaveCount(0);
});

test("activity names people and events; a backup shows up in it", async ({
  page: p,
}) => {
  const phone = "11111111-1111-4111-8111-111111111111";
  const gone = "22222222-2222-4222-8222-222222222222";
  const at = Date.now() - 60000;
  await open(p, {
    devices: [
      { ...admin, lastSeen: at },
      { ...admin, id: phone, name: "Phone", role: "write", lastSeen: at },
    ],
    events: [
      { at, event: "today.failed", device: "server" },
      { at, event: `approve:${phone}:write`, device: "me" },
      { at, event: `revoke:${gone}`, device: "cli" },
      { at, event: "sync.push", device: gone },
      { at, event: "something.new", device: "" },
    ],
  });
  await activity(p).click();
  const rows = p.getByRole("list", { name: "服务器记录" }).locator("li");
  await expect(rows).toHaveCount(5);
  await expect(rows.nth(0)).toContainText("简报生成失败");
  await expect(rows.nth(1)).toContainText("批准设备：Phone (读写)");
  await expect(rows.nth(1)).toContainText("Linux");
  await expect(rows.nth(2)).toContainText("移除设备");
  await expect(rows.nth(3)).toContainText("其他设备");
  await expect(rows.nth(4)).toContainText("something.new");
  await expect(p.locator(".admin")).not.toContainText("22222222");

  await cloud(p, (s) => void (s.fail["/admin/backup"] = "HTTP 500"));
  await p.getByRole("button", { name: "立即备份" }).click();
  await expect(p.getByText("服务器出错", { exact: true })).toBeVisible();
  await cloud(p, (s) => void (s.fail = {}));
  await p.getByRole("button", { name: "立即备份" }).click();
  await expect(p.getByText("备份完成")).toBeVisible();
  await expect(rows).toHaveCount(6);
  await expect(p.locator(".admin")).toContainText("上次");
});

test.describe("in English, in a small window", () => {
  test.use({ locale: "en-US", viewport: { width: 900, height: 620 } });
  test("everything is translated and fits", async ({ page: p }) => {
    await open(p, {
      config: limited,
      events: [{ at: 1, event: "init", device: "" }],
    });
    await p.getByRole("button", { name: /Server Today and AI/ }).click();
    await p.getByLabel("Chat output limit").fill("0");
    await expect(p.getByText("Enter a whole number above 0")).toBeVisible();
    await p.getByLabel("Chat output limit").fill("2048");
    await expect(p.getByLabel("Brief model")).toBeVisible();
    await p.getByLabel("Chat API key", { exact: true }).fill("abc");
    await expect(
      p.getByRole("button", { name: "Save", exact: true }),
    ).toBeVisible();
    await p.getByRole("button", { name: /Server activity/ }).click();
    await expect(p.getByRole("button", { name: "Back up now" })).toBeVisible();
    await expect(p.locator(".admin-log")).toContainText("Server set up");
    const box = p.locator(".admin");
    expect(await box.innerText()).not.toMatch(
      /[\u4e00-\u9fff](?<!中文|[中文])/,
    );
    expect(
      await p
        .locator(".modal-body")
        .evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
  });
});

test("output limits: blank is the API default, and only a change is sent", async ({
  page: p,
}) => {
  await open(p, { config: limited });
  await ai(p).click();
  const brief = p.getByLabel("简报输出上限");
  const chat = p.getByLabel("对话输出上限");
  await expect(brief).toHaveValue("");
  await expect(brief).toHaveAttribute("placeholder", "API 默认");
  await expect(chat).toHaveValue("8192");
  await brief.fill("4096");
  await save(p).click();
  await expect(p.getByText("已保存", { exact: true })).toBeVisible();
  await expect(brief).toHaveValue("4096");
  await chat.fill("");
  await save(p).click();
  await expect(save(p)).toHaveCount(0);
  await expect(chat).toHaveValue("");
  // No cap of our own: the largest whole number JSON carries exactly is fine.
  await chat.fill(String(Number.MAX_SAFE_INTEGER));
  await save(p).click();
  await expect(save(p)).toHaveCount(0);
  // Back to what is saved is no change.
  await brief.fill("1");
  await brief.fill("4096");
  await expect(save(p)).toHaveCount(0);
  expect(await sent(p)).toEqual([
    { todayMaxTokens: 4096 },
    { chatMaxTokens: null },
    { chatMaxTokens: Number.MAX_SAFE_INTEGER },
  ]);
});

test("an output limit that is no whole number above 0 cannot be saved", async ({
  page: p,
}) => {
  await open(p, { config: limited });
  await ai(p).click();
  const chat = p.getByLabel("对话输出上限");
  await p.getByLabel("简报模型").fill("new-model");
  for (const bad of ["0", "-5", "1.5", "1e3", "many", "9007199254740992"]) {
    await chat.fill(bad);
    await expect(chat, bad).toHaveValue(bad);
    await expect(chat).toHaveAttribute("aria-invalid", "true");
    await expect(p.getByText("请输入正整数")).toBeVisible();
    await expect(save(p)).toBeDisabled();
    await chat.press("Enter");
  }
  expect(await sent(p)).toEqual([]);
  await p.getByRole("button", { name: "还原" }).click();
  await expect(chat).toHaveValue("8192");
  await expect(chat).toHaveAttribute("aria-invalid", "false");
  await expect(save(p)).toHaveCount(0);
});

test("a limit typed while saving stays, and a failed save keeps it", async ({
  page: p,
}) => {
  await open(p, { config: limited });
  await ai(p).click();
  const brief = p.getByLabel("简报输出上限");
  await brief.fill("100");
  await cloud(p, (s) => void (s.hold = "/admin/config"));
  await save(p).click();
  await expect.poll(() => cloud(p, (s) => !!s.release)).toBe(true);
  await brief.fill("200");
  await cloud(p, (s) => {
    s.hold = "";
    s.release();
  });
  await expect(p.getByText("已保存", { exact: true })).toBeVisible();
  await expect(brief).toHaveValue("200");
  await cloud(p, (s) => void (s.fail["/admin/config"] = "HTTP 400"));
  await save(p).click();
  await expect(p.getByText("服务器没有接受，请检查内容")).toBeVisible();
  await expect(brief).toHaveValue("200");
  expect(await sent(p)).toEqual([
    { todayMaxTokens: 100 },
    { todayMaxTokens: 200 },
  ]);
});

test("a server without output limits shows none and is sent none", async ({
  page: p,
}) => {
  await open(p);
  await ai(p).click();
  await p.getByLabel("简报模型").fill("new-model");
  await expect(p.getByText("输出上限")).toHaveCount(0);
  await save(p).click();
  await expect(save(p)).toHaveCount(0);
  expect(await sent(p)).toEqual([{ todayModel: "new-model" }]);
});

const legacy = {
  id: "legacy-chat",
  name: "Chat",
  kind: "custom",
  api: "chat",
  base: "https://ai.example/v1",
  models: ["large-model"],
  model: "large-model",
  effort: "",
  maxTokens: 0,
  system: "",
  search: false,
  keySet: true,
};
const shared = {
  ...config,
  ai: {
    providers: [legacy],
    routes: { chat: { provider: legacy.id, model: "large-model", effort: "" } },
    modules: ["work", "life", "daily", "notes", "boards", "calendar"],
    revision: "r1",
  },
};
test("services, models per job and permissions are saved together", async ({
  page: p,
}) => {
  await open(p, { config: shared });
  await ai(p).click();
  // One place for models and keys: the single-service fields are gone.
  await expect(p.getByLabel("对话密钥", { exact: true })).toHaveCount(0);
  await expect(p.getByLabel("简报模型")).toHaveCount(0);
  await expect(p.getByLabel("提问 · 模型")).toHaveValue(
    "legacy-chat\nlarge-model",
  );
  const add = p.getByRole("group", { name: "添加服务" });
  await expect(add.getByRole("button", { name: "自定义" })).toHaveCount(0);
  await add.getByRole("button", { name: "DeepSeek" }).click();
  await p.getByLabel("服务密钥").fill("sk-deep");
  await p
    .getByLabel("会议纪要 · 模型")
    .selectOption({ label: "DeepSeek · deepseek-flash" });
  await p.getByLabel("会议纪要 · 思考强度").selectOption("high");
  const may = p.getByRole("group", { name: "提问可以使用" });
  await may.getByRole("button", { name: "会议记录" }).click();
  await may.getByRole("button", { name: "白板" }).click();
  await save(p).click();
  await expect(p.getByText("已保存", { exact: true })).toBeVisible();
  await expect(save(p)).toHaveCount(0);
  const [body] = (await sent(p)) as any[];
  expect(Object.keys(body)).toEqual(["ai"]);
  expect(body.ai.revision).toBe("r1");
  expect(body.ai.modules).toEqual([
    "work",
    "life",
    "daily",
    "notes",
    "calendar",
    "meetings",
  ]);
  const [kept, added] = body.ai.providers;
  expect(kept).not.toHaveProperty("key");
  expect(added).toMatchObject({ kind: "deepseek", key: "sk-deep" });
  expect(body.ai.routes.minutes).toEqual({
    provider: added.id,
    model: "deepseek-flash",
    effort: "high",
  });
  await expect(p.getByLabel("服务密钥")).toHaveValue("");
  await expect(p.getByLabel("服务密钥")).toHaveAttribute(
    "placeholder",
    "已设置，输入以更换",
  );
  // The next save carries the new revision and never the old key.
  await p.getByLabel("服务名称").fill("Deep");
  await save(p).click();
  await expect(save(p)).toHaveCount(0);
  const last = ((await sent(p)) as any[])[1].ai;
  expect(last.revision).toBe("r2");
  expect(JSON.stringify(last)).not.toMatch(/sk-deep|keySet/);
});
test("a removed service must be replaced, and a newer server copy is not overwritten silently", async ({
  page: p,
}) => {
  await open(p, { config: shared });
  await ai(p).click();
  await p.locator(".ai-service-head").click();
  await expect(p.getByText("只能在服务器上修改")).toBeVisible();
  await p.getByRole("button", { name: "清除", exact: true }).click();
  await expect(p.getByLabel("服务密钥")).toHaveAttribute(
    "placeholder",
    "保存后清除",
  );
  await p.getByRole("button", { name: "保留" }).click();
  await expect(save(p)).toHaveCount(0);
  await p.getByRole("button", { name: "删除服务" }).click();
  await p.getByRole("button", { name: "确认删除" }).click();
  await expect(p.getByText("请重新选择模型")).toBeVisible();
  await expect(save(p)).toBeDisabled();
  await p.getByLabel("提问 · 模型").selectOption({ label: "未设置" });
  await expect(save(p)).toBeEnabled();
  await cloud(p, (s) => void (s.config.ai.revision = "theirs"));
  await save(p).click();
  await expect(p.getByText("已在别处修改。再次保存会覆盖")).toBeVisible();
  await expect(p.locator(".ai-service")).toHaveCount(0);
  await p.getByRole("button", { name: "还原" }).click();
  await expect(p.locator(".ai-service")).toHaveCount(1);
});
