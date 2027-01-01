import { expect, test, type Page } from "@playwright/test";
import { initial, task, uid, type Data } from "../src/model";
import type { Line, Meeting } from "../src/meetingTypes";

const now = new Date(2026, 11, 29, 16, 20).getTime();
const line = (at: number, speaker: string, text: string, more = {}): Line => ({
  id: uid(),
  at,
  speaker,
  text,
  ...more,
});
const meeting = (over: Partial<Meeting>): Meeting => ({
  id: uid(),
  created: now,
  updated: now,
  title: "",
  mode: "online",
  duration: 600000,
  speakers: { me: "我", s1: "发言人 1" },
  lines: [],
  notes: [],
  summary: "",
  actions: [],
  ...over,
});
function seeded() {
  const d = initial();
  const made = task("已有任务", "work");
  d.tasks = [made];
  d.schedule = [
    {
      id: uid(),
      created: 1,
      kind: "event",
      title: "产品周会",
      body: "",
      day: "2026-12-29",
      time: "16:30",
      minutesBefore: [],
    },
  ];
  d.meetings = [
    meeting({
      title: "发布评审",
      summary: "## 结论\n\n六号发布 [00:01:28]",
      lines: [
        line(4000, "me", "先过一下进度"),
        line(25000, "s1", "悬浮窗周五修好", {
          translation: "Float fixed by Friday",
          target: "en",
        }),
        line(88000, "me", "时间定在六号"),
      ],
      actions: [
        { id: uid(), title: "修复悬浮窗", due: "2027-01-01", at: 25000 },
        { id: uid(), title: "准备截图" },
        { id: uid(), title: "旧事项", taskId: made.id },
      ],
    }),
    meeting({
      title: "设计走查",
      created: now - 86400000,
      lines: [line(1000, "s1", "按钮再大一点")],
      notes: [{ id: uid(), at: 1000, text: "参考旧稿" }],
    }),
  ];
  return d;
}
async function seed(p: Page, d: Data, name = "会议") {
  await p.clock.setFixedTime(now);
  await p.goto("/");
  await expect(p.locator(".dashboard")).toBeVisible();
  await p.evaluate(
    (d) =>
      new Promise<void>((yes, no) => {
        const req = indexedDB.open("nook", 1);
        req.onsuccess = () => {
          const tx = req.result.transaction("entries", "readwrite");
          for (const [k, v] of Object.entries(d))
            tx.objectStore("entries").put(JSON.stringify(v), "nook:" + k);
          tx.oncomplete = () => {
            req.result.close();
            yes();
          };
          tx.onabort = () => no(tx.error);
        };
      }),
    d,
  );
  await p.reload();
  await nav(p, name);
  await expect(p.locator(".mt-page")).toBeVisible();
}
const nav = (p: Page, name: string) =>
  p.locator(".rail nav").getByRole("button", { name }).click();
const row = (p: Page, name: string) => p.getByRole("option", { name });
const tab = (p: Page, name: string) => p.getByRole("tab", { name }).click();

test("meetings are grouped by day and found by title, minutes, words and notes", async ({
  page: p,
}) => {
  await seed(p, seeded());
  await expect(p.locator(".mt-list h2")).toHaveText(["今天周二", "昨天周一"]);
  const find = p.getByRole("searchbox", { name: "搜索会议" });
  for (const [words, name] of [
    ["走查", "设计走查"],
    ["六号发布", "发布评审"],
    ["fixed by", "发布评审"],
    ["参考旧稿", "设计走查"],
  ]) {
    await find.fill(words);
    await expect(p.getByRole("option")).toHaveCount(1);
    await expect(row(p, name)).toBeVisible();
  }
  // A result opens where its words are.
  await row(p, "设计走查").click();
  await expect(p.getByRole("tab", { name: "笔记" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await find.fill("没有的词");
  await expect(p.getByText("没有匹配项")).toBeVisible();
});

test("title, minutes, speakers, marks and notes can be changed and last", async ({
  page: p,
}) => {
  await seed(p, seeded());
  const title = p.getByRole("textbox", { name: "会议标题" });
  await title.fill("发布终审");
  await title.press("Enter");
  await expect(row(p, "发布终审")).toBeVisible();

  await p.getByTitle("编辑纪要").click();
  await p
    .getByRole("textbox", { name: "会议纪要" })
    .fill("改到七号 [00:01:28]");
  // Leaving the tab keeps what was typed.
  await tab(p, "逐字稿");
  await tab(p, "纪要");
  await p.getByRole("button", { name: "01:28" }).click();
  await expect(p.locator('.mt-line[aria-current="true"]')).toContainText(
    "时间定在六号",
  );

  const turns = p.locator(".mt-turn h3");
  await turns.nth(1).getByRole("button").click();
  await p.getByRole("textbox", { name: "发言人名称" }).fill("林越");
  await p.keyboard.press("Enter");
  await expect(turns).toHaveText(["我", "林越", "我"]);
  await turns.nth(2).getByRole("button").click();
  await p
    .getByRole("dialog", { name: "发言人" })
    .getByRole("button", { name: "林越" })
    .click();
  await expect(turns).toHaveText(["我", "林越"]);
  const first = p.locator(".mt-line").first();
  await first.hover();
  await first.getByTitle("标重点").click();
  await expect(first).toHaveAttribute("data-star", "true");
  await p.getByTitle("只看重点").click();
  await expect(p.locator(".mt-line")).toHaveCount(1);

  // Correcting what was heard drops the translation of the old words.
  await p.getByTitle("只看重点").click();
  const heard = p.locator(".mt-line").nth(1);
  await expect(heard).toContainText("Float fixed by Friday");
  await heard.hover();
  await heard.getByTitle("修改原文").click();
  await p.getByRole("textbox", { name: "原文" }).fill("不要这个");
  await p.keyboard.press("Escape");
  await expect(heard).toContainText("悬浮窗周五修好");
  await heard.getByText("悬浮窗周五修好").dblclick();
  await p.getByRole("textbox", { name: "原文" }).fill("悬浮窗周四修好");
  await p.keyboard.press("Enter");
  await expect(heard).toContainText("悬浮窗周四修好");
  await expect(heard).not.toContainText("Float fixed by Friday");
  await expect(p.getByRole("button", { name: "补全翻译" })).toBeVisible();

  await tab(p, "笔记");
  await p.getByRole("textbox", { name: "新笔记" }).fill("问截图");
  await p.keyboard.press("Enter");
  await expect(p.getByRole("textbox", { name: "个人笔记" })).toHaveValue(
    "问截图",
  );
  await p.waitForTimeout(200);
  await p.reload();
  await nav(p, "会议");
  await expect(p.locator(".mt-md")).toContainText("改到七号");
  await tab(p, "逐字稿");
  await expect(turns).toHaveText(["我", "林越"]);
});

test("chosen action items become tasks that lead back to the meeting", async ({
  page: p,
}) => {
  await seed(p, seeded());
  const actions = p.getByRole("region", { name: "行动项" });
  // The linked item opens its task instead of offering another.
  await expect(actions.getByRole("checkbox")).toHaveCount(2);
  await actions.getByRole("button", { name: "全选" }).click();
  const first = actions.locator("li").first();
  await first.getByRole("textbox", { name: "任务名称" }).fill("修好悬浮窗");
  await first.getByRole("button", { name: "生活" }).click();
  await first.getByLabel("优先级").selectOption("0");
  await expect(first.getByLabel("到期日期")).toHaveValue("2027-01-01");
  await actions.getByRole("button", { name: "创建 2 个任务" }).click();
  await expect(actions.getByTitle("打开任务")).toHaveCount(3);
  await expect(actions.getByRole("checkbox")).toHaveCount(0);
  await actions.getByRole("button", { name: "修好悬浮窗" }).click();
  const sheet = p.getByRole("dialog");
  await expect(sheet.getByLabel("区域")).toHaveValue("life");
  await expect(sheet.getByLabel("优先级")).toHaveValue("0");
  await sheet.getByRole("button", { name: "发布评审" }).click();
  await expect(sheet).toHaveCount(0);
  await expect(row(p, "发布评审")).toHaveAttribute("aria-selected", "true");
});

test("a meeting and a calendar event lead to each other; an event names a new recording", async ({
  page: p,
}) => {
  await seed(p, seeded());
  await p.getByTitle("关联日程").click();
  await p.getByRole("dialog").getByRole("button", { name: "产品周会" }).click();
  await p.locator(".mt-link").getByText("产品周会").click();
  const sheet = p.getByRole("dialog");
  await expect(sheet.getByRole("button", { name: "发布评审" })).toBeVisible();
  await sheet.getByRole("button", { name: "录音", exact: true }).click();
  await expect(p.getByRole("textbox", { name: "会议标题" })).toHaveValue(
    "产品周会",
  );
  await expect(
    p.getByRole("group", { name: "关联今天的日程" }).getByRole("button"),
  ).toHaveAttribute("aria-pressed", "true");
  // Without an AI service there is nothing to start yet.
  await expect(p.getByRole("button", { name: "开始录音" })).toHaveCount(0);
  await p.getByRole("button", { name: "配置 AI 服务" }).click();
  await expect(p.getByRole("dialog", { name: "设置" })).toBeVisible();
});

test("a deleted meeting waits in the trash and comes back whole", async ({
  page: p,
}) => {
  await seed(p, seeded());
  await p.getByTitle("移至回收站").click();
  await expect(row(p, "发布评审")).toHaveCount(0);
  await expect(row(p, "设计走查")).toHaveAttribute("aria-selected", "true");
  await nav(p, "回收站");
  await p.locator(".trash-list").getByRole("button", { name: "恢复" }).click();
  await nav(p, "会议");
  await row(p, "发布评审").click();
  await expect(p.locator(".mt-md")).toContainText("六号发布");
});

test("minutes and translation each take their own model, and recordings their own period", async ({
  page: p,
}) => {
  const d = seeded();
  d.settings.ai = {
    ...d.settings.ai,
    on: true,
    providers: [
      {
        id: uid(),
        kind: "deepseek",
        name: "DeepSeek",
        api: "chat",
        base: "https://mock.test",
        models: ["fast", "deep"],
        model: "fast",
        effort: "high",
        maxTokens: 0,
        system: "",
        search: false,
      },
    ],
  };
  await seed(p, d);
  await p.getByRole("button", { name: "设置" }).click();
  await p.getByLabel("会议录音保留").selectOption("30");
  await p.getByRole("button", { name: "AI 服务" }).click();
  await expect(p.getByLabel("纪要深度思考")).toHaveCount(0);
  await p.getByLabel("纪要模型").selectOption({ label: "DeepSeek · deep" });
  await p.getByLabel("纪要深度思考").selectOption({ label: "关闭" });
  await p.getByLabel("翻译模型").selectOption({ label: "DeepSeek · fast" });
  await p.waitForTimeout(200);
  await p.reload();
  await p.getByRole("button", { name: "设置" }).click();
  await expect(p.getByLabel("会议录音保留")).toHaveValue("30");
  await p.getByRole("button", { name: "AI 服务" }).click();
  await expect(p.getByLabel("纪要深度思考")).toHaveValue("none");
  await expect(p.getByLabel("翻译深度思考")).toHaveValue("none");
  await p.getByLabel("翻译模型").selectOption({ index: 0 });
  await expect(p.getByLabel("翻译深度思考")).toHaveCount(0);
});

test("the floating window follows the saved language and theme", async ({
  page: p,
}) => {
  const d = seeded();
  d.settings.language = "en";
  d.settings.theme = "dark";
  await seed(p, d, "Meetings");
  await p.setViewportSize({ width: 440, height: 294 });
  await p.goto("/?meeting=1");
  await expect(p.getByText("Recording ended")).toBeVisible();
  await expect(p.locator("html")).toHaveAttribute("data-theme", "dark");
});
