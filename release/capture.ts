// Captures the website screenshots from the real app with fixed, fictional data.
// Run `npx tsx release/capture.ts`. It serves the app itself on a free local port,
// answers AI requests inside the script and blocks every other host.
// CHROMIUM_PATH picks the browser. SHOTS picks another output directory.
// ONLY=today,ask limits which images are written.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Locator, type Page } from "@playwright/test";
import { createServer } from "vite";
import {
  board,
  dayStart,
  initial,
  localDay,
  note,
  task,
  uid,
  type Data,
  type Installment,
  type Loan,
  type Provider,
  type QuickRef,
  type Repeat,
  type ScheduleEntry,
  type Task,
} from "../src/model";
import { shift } from "../src/planner";

// Wednesday, 16 December 2026.
const T = new Date(2026, 11, 16, 10, 24).getTime();
const at = (day: number, hour: number, min = 0) =>
  dayStart(T, day) + (hour * 60 + min) * 60000;
const date = (day: number) => localDay(at(day, 12));
const app = resolve(import.meta.dirname, "..");
const out = resolve(process.env.SHOTS ?? join(app, "../official/public/shots"));
const only = process.env.ONLY?.split(",");
type Lang = "zh" | "en";

const copy = {
  zh: {
    tasks: [
      "准备周五评审的演示稿",
      "整理第四季度用户访谈",
      "更新设计规范的色板",
      "回复印刷厂的报价",
      "重写首页文案",
      "核对十一月报销单",
      "导出图标资源",
      "确认新办公室网络",
      "搭建组件库文档",
      "迁移旧版博客",
      "归还图书",
      "预约牙医复诊",
      "整理冬季衣物",
      "学习陶艺",
    ],
    body: "**语气**：短句，少形容词\n\n- [x] 首屏\n- [ ] 下载区",
    daily: ["傍晚去游泳", "取修好的相机", "给阳台的薄荷换盆", "寄明信片"],
    notes: [
      "咖啡豆换成埃塞俄比亚水洗，**92℃**、1:15，口感更干净。 #生活",
      "## 周五评审 · 首页改版\n\n从第一次来访的读者出发，看看从打开首页到找到下载按钮要花多久。\n\n### 评审前\n\n- [x] 首屏只留一个主要操作\n- [x] 下载按钮按系统自动选择\n- [ ] 换上新的中英文截图\n- [ ] 打印两份走查表\n\n### 走查安排\n\n| 时间 | 页面 | 重点 |\n| --- | --- | --- |\n| 10:00 | 首页 | 标题和首屏截图 |\n| 10:15 | 下载区 | 三个平台的安装包 |\n| 10:30 | 更新日志 | 版本号和日期 |\n\n#工作 #设计",
      "### 周末采购\n\n- [x] 燕麦奶\n- [ ] 番茄罐头\n- [ ] 洗碗海绵\n- [ ] 猫粮 #清单",
      "> 留白不是空，是给要紧的事腾出位置。\n\n#摘录",
      "### 读书\n\n1. 《设计心理学》第 4 章\n2. 《写给大家看的设计书》\n3. 《字体排印》复读 #阅读",
    ],
    board: [
      "首页改版",
      "首屏：一句话\n加下载按钮",
      "自动识别系统",
      "哪个系统",
      "其他平台\n列在下方",
    ],
    events: {
      standup: "晨会",
      call: "与印刷厂通话",
      review: "首页评审",
      trip: "去杭州",
      class: "陶艺体验课",
      dinner: "和阿宁吃饭",
    },
    reminders: {
      filter: "更换净水器滤芯",
      plants: "给绿萝浇水",
      birthday: "妈妈生日",
      rent: "交房租",
    },
    loans: {
      bank: "青禾银行",
      shop: "山雀分期",
      school: "Birch Bank",
      car: "车贷",
      card: "信用卡账单",
      camera: "相机",
      course: "语言课程",
      sofa: "沙发",
    },
    currency: ["CNY", "USD"],
    nav: {
      kanban: "看板",
      calendar: "日历",
      repayments: "还款",
      notes: "随记",
      boards: "白板",
      settings: "设置",
      services: "AI 服务",
    },
    brief: [
      "上午先收尾首页文案，14:00 电话会后做演示稿。",
      "图书和滤芯昨天到期，今天记得还书、换滤芯。",
    ],
    bill: {
      name: "账单.png",
      title: "分期账单",
      head: ["期数", "还款日", "应还"],
      row: (i: number, day: string, amount: string) => [`${i}/3`, day, amount],
    },
    billAsk: "把这张账单整理成还款计划，提前 1 天提醒我",
    billThink: "截图里有 3 期，每月 28 日，每期 799.00 元。",
    billText:
      "截图里是山雀分期的沙发，共 3 期，每月 28 日还款，每期 ¥799.00。我整理成了一份计划，核对后再保存。",
    ask: "下午怎么安排比较稳妥？",
    askThink: "查看今天的任务和日程，留意时间冲突。",
    askQuery: "今天",
    answer: (link: (i: number) => string, call: string) =>
      `14:00 的${call}会打断下午，建议这样排：\n\n1. **现在到中午**：${link(4)}，15:30 截止\n2. **14:30 之后**：${link(0)}，17:00 前交\n3. **回家路上**：${link(10)}，昨天到期\n\n${link(11)} 可以留到晚上。`,
    history: [
      "咖啡豆的冲煮比例怎么算",
      "把访谈要点整理成随记",
      "Rust 里 Mutex 和 RwLock 的区别",
    ],
    draft: "下班顺路买番茄罐头",
  },
  en: {
    tasks: [
      "Prepare slides for Friday's review",
      "Sort the Q4 user interviews",
      "Update the design system palette",
      "Reply to the printer's quote",
      "Rewrite the homepage copy",
      "Check November expenses",
      "Export icon assets",
      "Confirm the new office network",
      "Write component library docs",
      "Migrate the old blog",
      "Return library books",
      "Book a dental checkup",
      "Sort winter clothes",
      "Learn pottery",
    ],
    body: "**Tone**: short sentences, few adjectives\n\n- [x] Hero\n- [ ] Downloads",
    daily: [
      "Swim after work",
      "Pick up the camera",
      "Repot the mint",
      "Mail the postcards",
    ],
    notes: [
      "Switched to washed Ethiopian beans, **92°C**, 1:15. A much cleaner cup. #life",
      "## Friday review · Homepage\n\nWatch someone open the site for the first time. How long does it take them to find the download?\n\n### Before the review\n\n- [x] Keep one main action above the fold\n- [x] Match the download to the operating system\n- [ ] Swap in the new screenshots\n- [ ] Print two walkthrough sheets\n\n### Walkthrough\n\n| Time | Page | Check |\n| --- | --- | --- |\n| 10:00 | Homepage | Headline and first screenshot |\n| 10:15 | Downloads | Installers for all three platforms |\n| 10:30 | Changelog | Version numbers and dates |\n\n#work #design",
      "### Weekend groceries\n\n- [x] Oat milk\n- [ ] Tinned tomatoes\n- [ ] Dish sponges\n- [ ] Cat food #list",
      "> White space isn't empty. It makes room for what matters.\n\n#quotes",
      "### Reading\n\n1. *The Design of Everyday Things*, ch. 4\n2. *The Non-Designer's Design Book*\n3. *The Elements of Typographic Style*, again #reading",
    ],
    board: [
      "Homepage redesign",
      "Hero: one line\n+ download",
      "Detect the OS",
      "Which OS?",
      "Other OSes\nlisted below",
    ],
    events: {
      standup: "Stand-up",
      call: "Call the printer",
      review: "Homepage review",
      trip: "Trip to Bath",
      class: "Pottery class",
      dinner: "Dinner with Robin",
    },
    reminders: {
      filter: "Change the water filter",
      plants: "Water the pothos",
      birthday: "Mum's birthday",
      rent: "Pay the rent",
    },
    loans: {
      bank: "Birch Bank",
      shop: "Wren Pay",
      school: "Lingua Haus",
      car: "Car loan",
      card: "Credit card",
      camera: "Camera",
      course: "Language course",
      sofa: "Sofa",
    },
    currency: ["USD", "EUR"],
    nav: {
      kanban: "Kanban",
      calendar: "Calendar",
      repayments: "Repayments",
      notes: "Notes",
      boards: "Whiteboard",
      settings: "Settings",
      services: "AI services",
    },
    brief: [
      "Finish the homepage copy by noon, before the call and slides.",
      "Library books and the water filter were due yesterday. Do both today.",
    ],
    bill: {
      name: "statement.png",
      title: "Payment plan",
      head: ["No.", "Due", "Amount"],
      row: (i: number, day: string, amount: string) => [
        `${i} of 3`,
        day,
        amount,
      ],
    },
    billAsk:
      "Turn this statement into a repayment plan. Remind me a day before",
    billThink: "Three installments on the 28th of each month, 799.00 each.",
    billText:
      "This is the sofa plan from Wren Pay: three installments of $799.00, due on the 28th of each month. Check the plan before it's saved.",
    ask: "What's a safe order for this afternoon?",
    askThink: "Checking today's tasks and calendar for clashes.",
    askQuery: "today",
    answer: (link: (i: number) => string, _call: string) =>
      `The 14:00 call splits your afternoon, so I'd go with:\n\n1. **Until noon**: ${link(4)}, due 15:30\n2. **After 14:30**: ${link(0)}, due 17:00\n3. **On the way home**: ${link(10)}, due yesterday\n\n${link(11)} can wait until the evening.`,
    history: [
      "How much coffee per cup of water?",
      "Turn the interview points into a note",
      "Mutex vs RwLock in Rust",
    ],
    draft: "Buy tinned tomatoes on the way home",
  },
};

function make(
  title: string,
  area: Task["area"],
  stage: Task["stage"],
  extra: Partial<Task> = {},
) {
  const t = task(title, area, stage);
  t.created = at(-9, 9);
  if (stage === "done") t.done = at(-1, 16);
  return Object.assign(t, extra);
}
function entry(
  kind: ScheduleEntry["kind"],
  title: string,
  day: string,
  extra: Partial<ScheduleEntry> = {},
): ScheduleEntry {
  return {
    id: uid(),
    created: at(-60, 9),
    kind,
    title,
    body: "",
    day,
    minutesBefore: kind === "reminder" ? [0] : [],
    ...extra,
  };
}
const monthly: Repeat = { unit: "month", interval: 1 };
const weekly: Repeat = { unit: "week", interval: 1 };
/** Rows due before today count as paid on their due date. */
function plan(
  first: string,
  count: number,
  amount: number,
  extra: Partial<Installment> = {},
  rule = monthly,
): Installment[] {
  return Array.from({ length: count }, (_, i) => {
    const day = shift(first, rule, i);
    return {
      id: uid(),
      day,
      amount,
      ...(day < date(0)
        ? { paid: amount, paidAt: new Date(day + "T12:00").getTime() }
        : extra),
    };
  });
}

function meetingExamples(lang: Lang): Data["meetings"] {
  const local = (zh: string, en: string) => (lang === "zh" ? zh : en);
  const turns = [
    [12, "Mia", "Which cover should we print?", "我们印哪一版封面？"],
    [
      21,
      "Lin",
      "The green one. It works better on paper.",
      "选绿色那版，印出来效果更好。",
    ],
    [38, "Mia", "How many copies do we need?", "需要印多少份？"],
    [51, "Lin", "Let’s start with 200 copies.", "首批先印 200 份。"],
    [65, "Mia", "Can we see a proof on Friday?", "周五能看到打样吗？"],
    [
      74,
      "Lin",
      "Yes. I’ll send the artwork today.",
      "可以。我今天把印刷文件发过去。",
    ],
    [201, "Mia", "I’ll check the proof on Friday.", "周五我来确认打样效果。"],
  ] as const;
  const rows = [
    [0, 9, 30, 18, "新年手册印前确认", "New Year guide · Print review"],
    [-1, 16, 0, 32, "用户访谈复盘", "Interview debrief"],
    [-1, 10, 30, 24, "首页改版评审", "Homepage design review"],
    [-2, 14, 0, 45, "设计组周会", "Weekly design sync"],
    [-4, 11, 0, 15, "印刷厂报价沟通", "Printing estimates"],
  ] as const;
  return rows.map(([day, hour, minute, length, zh, en], i) => {
    const created = at(day, hour, minute);
    const duration = length * 60000;
    return {
      id: uid(),
      title: local(zh, en),
      created,
      updated: created + duration,
      duration,
      mode: i % 2 ? "room" : "online",
      speakers: { Mia: "Mia", Lin: "Lin" },
      lines: i
        ? []
        : turns.map(([seconds, speaker, english, chinese]) => ({
            id: uid(),
            at: seconds * 1000,
            speaker,
            text: local(english, chinese),
            translation: local(chinese, english),
            target: lang,
            star: seconds === 51,
          })),
      notes: i
        ? []
        : [
            {
              id: uid(),
              at: 51000,
              text: local("留 20 份给书店", "Keep 20 copies for the bookshop"),
            },
          ],
      summary: i
        ? ""
        : local(
            "## 印刷方案\n\n选用**绿色封面**，纸面效果更好。[00:00:21]\n\n首批印 **200 份**，先看打样再付印。[00:00:51]\n\n## 时间安排\n\nLin 今天发送印刷文件。Mia 周五确认打样。[00:03:21]",
            "## Print decisions\n\nUse the **green cover**. It looks better on paper. [00:00:21]\n\nStart with **200 copies** after proof approval. [00:00:51]\n\n## Schedule\n\nLin will send the artwork today. Mia will review the proof on Friday. [00:03:21]",
          ),
      actions: i
        ? []
        : [
            {
              id: uid(),
              at: 74000,
              title: local(
                "发送手册印刷文件",
                "Send the artwork to the printer",
              ),
              owner: "Lin",
              due: date(0),
            },
            {
              id: uid(),
              at: 201000,
              title: local("确认封面打样效果", "Review the cover proof"),
              owner: "Mia",
              due: date(2),
            },
          ],
    };
  });
}

function sample(lang: Lang, origin: string) {
  const c = copy[lang];
  const data = initial();
  data.settings.theme = "light";
  data.settings.language = lang;
  data.meetings = meetingExamples(lang);
  data.daily = c.daily.map((title, i) => ({
    id: uid(),
    title,
    day: date(i < 2 ? 0 : 1),
    created: at(0, 8),
    done: i === 1 ? at(0, 10) : undefined,
  }));
  const n = c.tasks;
  data.tasks = [
    make(n[0], "work", "todo", {
      priority: 1,
      due: at(0, 17),
      reminders: [30],
    }),
    make(n[1], "work", "todo", { due: at(5, 0), dateOnly: true }),
    make(n[2], "work", "todo", { priority: 3 }),
    make(n[3], "work", "todo"),
    make(n[4], "work", "doing", {
      priority: 0,
      due: at(0, 15, 30),
      body: c.body,
    }),
    make(n[5], "work", "doing", { due: at(1, 12) }),
    make(n[6], "work", "done"),
    make(n[7], "work", "done", { priority: 3 }),
    make(n[8], "work", "long"),
    make(n[9], "work", "hold", { priority: 3 }),
    make(n[10], "life", "todo", { priority: 1, due: at(-1, 18) }),
    make(n[11], "life", "todo", { due: at(0, 20) }),
    make(n[12], "life", "todo", { priority: 3 }),
    make(n[13], "life", "long"),
  ];
  data.notes = c.notes.map((body, i) => ({
    ...note(body),
    created: at([-4, 0, -1, -2, -3][i], 9 + i),
    updated: at([-4, 0, -1, -2, -3][i], 9 + i),
    pinned: i === 1,
  }));
  const { events: e, reminders: r, loans: l } = c;
  const call = entry("event", e.call, date(0), {
    time: "14:00",
    endTime: "14:30",
    minutesBefore: [10],
  });
  data.schedule = [
    entry("event", e.standup, "2026-11-04", {
      time: "09:30",
      endTime: "09:50",
      repeat: weekly,
    }),
    call,
    entry("event", e.review, date(2), {
      time: "10:00",
      endTime: "11:30",
      minutesBefore: [60, 1440],
      noteIds: [data.notes[1].id],
    }),
    entry("event", e.trip, "2026-12-25", { endDay: "2026-12-27" }),
    entry("event", e.class, "2026-12-05", { time: "14:00", endTime: "16:00" }),
    entry("event", e.dinner, "2026-12-10", { time: "19:00", endTime: "21:00" }),
    // Due yesterday, so finishing it today asks which date to count from.
    entry("reminder", r.filter, "2026-09-15", {
      repeat: { unit: "month", interval: 3 },
      next: "2026-12-15",
    }),
    entry("reminder", r.plants, "2026-12-01", {
      time: "19:00",
      repeat: { unit: "day", interval: 5 },
      next: "2026-12-16",
    }),
    entry("reminder", r.birthday, "2026-12-22", {
      repeat: { unit: "year", interval: 1 },
      minutesBefore: [0, 4320],
    }),
    entry("reminder", r.rent, "2026-12-30", {
      time: "10:00",
      repeat: monthly,
      minutesBefore: [1440],
    }),
  ];
  const loan = (
    platform: string,
    title: string,
    currency: string,
    installments: Installment[],
  ): Loan => ({
    id: uid(),
    created: at(-200, 9),
    platform,
    title,
    currency,
    body: "",
    installments,
    alarm: { daysBefore: 1, time: "09:00" },
  });
  const card = plan("2026-10-22", 5, 321600, { estimated: true });
  card[1].amount = card[1].paid = 287450;
  card[2].amount = 320000;
  card[3].amount = 280000;
  card[4].amount = 280000;
  const [main, other] = c.currency;
  data.loans = [
    loan(l.bank, l.car, main, plan("2025-08-18", 24, 235000)),
    loan(l.bank, l.card, main, card),
    loan(l.shop, l.camera, main, plan("2026-04-20", 12, 45825)),
    loan(l.school, l.course, other, plan("2026-11-06", 10, 8500, {}, weekly)),
  ];
  const [title, hero, detect, which, rest] = c.board;
  const b = board(title);
  b.created = b.updated = at(-1, 10);
  const text = { zh: 180, en: 330 }[lang];
  b.scene = {
    view: { x: 470, y: 250, z: 1 },
    items: [
      { id: "t1", kind: "text", x: 70, y: 40, w: text, h: 40, value: title },
      { id: "r1", kind: "rect", x: 60, y: 120, w: 190, h: 90, value: hero },
      {
        id: "e1",
        kind: "ellipse",
        x: 380,
        y: 110,
        w: 190,
        h: 110,
        value: detect,
      },
      {
        id: "d1",
        kind: "diamond",
        x: 675,
        y: 95,
        w: 250,
        h: 140,
        value: which,
      },
      { id: "a1", kind: "arrow", x: 255, y: 165, w: 118, h: 0 },
      { id: "a2", kind: "arrow", x: 575, y: 165, w: 95, h: 0 },
      { id: "a3", kind: "arrow", x: 800, y: 240, w: 0, h: 90 },
      { id: "r2", kind: "rect", x: 700, y: 340, w: 200, h: 70, value: rest },
      {
        id: "k1",
        kind: "task",
        x: 60,
        y: 290,
        w: 230,
        h: 88,
        value: data.tasks[4].id,
      },
      {
        id: "k2",
        kind: "note",
        x: 340,
        y: 290,
        w: 230,
        h: 88,
        value: data.notes[1].id,
      },
      {
        id: "k3",
        kind: "schedule",
        x: 200,
        y: 410,
        w: 230,
        h: 88,
        value: data.schedule[2].id,
      },
    ],
  };
  data.boards = [b];
  const provider: Provider = {
    id: "5b0f4c1e-2f6a-4d39-9a57-0c4e8e1d7a21",
    name: "Claude",
    api: "anthropic",
    // Answered by reply() below, never by a real service.
    base: origin + "/sample-ai",
    models: ["claude-opus-5-6", "claude-sonnet-5-6"],
    model: "claude-opus-5-6",
    effort: "high",
    maxTokens: 32000,
    system: "",
    search: false,
  };
  data.settings.ai = {
    ...data.settings.ai,
    on: true,
    providers: [provider],
    access: { repayments: { chat: true, brief: false } },
  };
  return { data, provider, call };
}
type Sample = ReturnType<typeof sample>;

/* A local stand-in for the AI service, in the Anthropic stream format. */
const stream = (blocks: object[], stop = "end_turn") =>
  [
    {
      type: "message_start",
      message: { usage: { input_tokens: 3180, output_tokens: 1 } },
    },
    ...blocks.flatMap((block, index) => {
      const { deltas, ...content_block } = block as { deltas: object[] };
      return [
        { type: "content_block_start", index, content_block },
        ...deltas.map((delta) => ({
          type: "content_block_delta",
          index,
          delta,
        })),
        { type: "content_block_stop", index },
      ];
    }),
    {
      type: "message_delta",
      delta: { stop_reason: stop },
      usage: { output_tokens: 420 },
    },
    { type: "message_stop" },
  ]
    .map((e) => "event: x\ndata: " + JSON.stringify(e) + "\n\n")
    .join("");
const says = (text: string) => ({
  type: "text",
  text: "",
  deltas: [{ type: "text_delta", text }],
});
const thinks = (thinking: string) => ({
  type: "thinking",
  thinking: "",
  signature: "",
  deltas: [
    { type: "thinking_delta", thinking },
    { type: "signature_delta", signature: "sample" },
  ],
});
const uses = (name: string, input: object) => ({
  type: "tool_use",
  id: "tool_" + name,
  name,
  input: {},
  deltas: [{ type: "input_json_delta", partial_json: JSON.stringify(input) }],
});
/** Source numbers by record title, wherever the request nests its rows. */
function numbered(value: unknown, found = new Map<string, number>()) {
  if (value && typeof value === "object") {
    const { source, title } = value as { source?: unknown; title?: unknown };
    if (typeof source === "number" && typeof title === "string")
      found.set(title, source);
    for (const x of Object.values(value)) numbered(x, found);
  }
  return found;
}
function reply(body: any, lang: Lang, { data, call }: Sample) {
  const c = copy[lang];
  const last = body.messages.at(-1);
  const content: { type: string; text?: string }[] =
    typeof last.content === "string"
      ? [{ type: "text", text: last.content }]
      : last.content;
  const text = content.map((x) => x.text ?? "").join("");
  if (JSON.stringify(body.system).includes("planning digest")) {
    const found = numbered(JSON.parse(text));
    const { tasks, events, reminders } = c;
    const about = [
      [tasks[4], events.call, tasks[0]],
      [tasks[10], reminders.filter],
    ];
    return stream([
      says(
        c.brief
          .map((line, i) => {
            const cites = about[i].map((title) => {
              const n = found.get(title);
              if (!n) throw Error("Brief source missing: " + title);
              return `[${n}]`;
            });
            return cites.join("") + " " + line;
          })
          .join("\n"),
      ),
    ]);
  }
  if (text.includes(c.billAsk))
    return stream(
      [
        thinks(c.billThink),
        says(c.billText),
        uses("mutate_nook", {
          actions: [
            {
              action: "create",
              kind: "loan",
              platform: c.loans.shop,
              title: c.loans.sofa,
              currency: c.currency[0],
              alarm: { daysBefore: 1, time: "09:00" },
              installments: [{ day: "2026-12-28", amount: 79900, count: 3 }],
            },
          ],
        }),
      ],
      "tool_use",
    );
  if (content.some((x) => x.type === "tool_result")) {
    const link = (i: number) =>
      `[${data.tasks[i].title}](nook://task/${data.tasks[i].id})`;
    return stream([
      says(c.answer(link, `[${call.title}](nook://schedule/${call.id})`)),
    ]);
  }
  return stream(
    [
      thinks(c.askThink),
      uses("search_nook", {
        kind: "task",
        status: "open",
        to: date(0),
      }),
    ],
    "tool_use",
  );
}

async function seed(p: Page, { data, provider }: Sample, lang: Lang) {
  const entries: Record<string, string> = {
    "ai:chats": JSON.stringify(
      copy[lang].history.map((title, i) => ({
        id: "00000000-0000-4000-8000-00000000000" + i,
        title,
        updated: at(-1 - i * 2, 21 - i * 3),
      })),
    ),
  };
  for (const key of Object.keys(data) as (keyof Data)[])
    if (key !== "boards")
      entries["nook:" + key] = JSON.stringify(data[key] ?? []);
  entries["nook:boards"] = JSON.stringify(
    data.boards.map((b) => ({ ...b, scene: null })),
  );
  for (const b of data.boards)
    entries["scene:" + b.id] = JSON.stringify(b.scene);
  await p.evaluate(
    async ([entries, id]) => {
      const db: IDBDatabase = await new Promise((res, rej) => {
        const r = indexedDB.open("nook", 1);
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      const tx = db.transaction("entries", "readwrite");
      const store = tx.objectStore("entries");
      store.clear();
      for (const [k, v] of Object.entries(entries)) store.put(v, k);
      await new Promise((res, rej) => {
        tx.oncomplete = res;
        tx.onabort = () => rej(tx.error);
      });
      db.close();
      localStorage.setItem("nook-ai-key:" + id, "sample");
    },
    [entries, provider.id] as const,
  );
}

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
});
const cacheDir = mkdtempSync(join(tmpdir(), "nook-capture-"));
const server = await createServer({
  root: app,
  cacheDir,
  logLevel: "error",
  // No reloads while other files are being edited.
  server: { host: "127.0.0.1", port: 0, hmr: false, watch: null },
});
try {
  await server.listen();
  const { port } = server.httpServer!.address() as AddressInfo;
  const origin = "http://127.0.0.1:" + port;
  mkdirSync(out, { recursive: true });
  const encoder = await browser.newPage();
  async function store(name: string, png: Buffer) {
    // Encode with Chromium so the script needs no image library.
    const webp = await encoder.evaluate(async (b64) => {
      const img = new Image();
      img.src = "data:image/png;base64," + b64;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      c.getContext("2d")!.drawImage(img, 0, 0);
      return {
        data: c.toDataURL("image/webp", 0.86).split(",")[1],
        size: c.width + " x " + c.height,
      };
    }, png.toString("base64"));
    writeFileSync(join(out, name + ".webp"), Buffer.from(webp.data, "base64"));
    // index.html reserves space with these numbers.
    console.log(name, webp.size);
  }
  async function capture(lang: Lang) {
    const c = copy[lang];
    const s = sample(lang, origin);
    const ctx = await browser.newContext({
      viewport: { width: 1240, height: 798 },
      deviceScaleFactor: 2,
      colorScheme: "light",
      locale: lang === "zh" ? "zh-CN" : "en-GB",
      timezoneId: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    ctx.setDefaultTimeout(6000);
    await ctx.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith("/sample-ai/")) return route.continue();
      return route.fulfill({
        contentType: "text/event-stream",
        body: reply(route.request().postDataJSON(), lang, s),
      });
    });
    const p = await ctx.newPage();
    p.on("pageerror", (e) => {
      throw e;
    });
    await p.clock.setFixedTime(T);
    const wanted = (name: string) => !only || only.includes(name);
    const suffix = lang === "zh" ? "" : "-en";
    async function settle(page: Page) {
      const { width, height } = page.viewportSize()!;
      await page.mouse.move(width - 1, height - 1);
      await page.evaluate(() => {
        (document.activeElement as HTMLElement | null)?.blur();
        return document.fonts.ready.then(() => true);
      });
      await page.waitForTimeout(400);
    }
    async function shot(name: string, page = p) {
      if (!wanted(name)) return;
      await settle(page);
      await store(
        name + suffix,
        await page.screenshot({ animations: "disabled" }),
      );
    }
    /** One panel or dialog, optionally only down to where `end` starts. */
    async function detail(name: string, part: Locator, pad = 0, end?: Locator) {
      if (!wanted(name)) return;
      const page = part.page();
      await settle(page);
      const { x, y, width, height } = (await part.boundingBox())!;
      const bottom = end ? (await end.boundingBox())!.y : y + height + pad;
      const left = Math.ceil(x - pad);
      const top = Math.ceil(y - pad);
      const clip = {
        x: left,
        y: top,
        width: Math.floor(x + width + pad) - left,
        height: Math.floor(bottom) - top,
      };
      await store(
        name + suffix,
        await page.screenshot({ animations: "disabled", clip }),
      );
    }
    /** For phones: a narrow window, cropped from a panel's corner. */
    async function small(name: string, part: Locator, inset = 0) {
      if (!wanted(name)) return;
      const full = p.viewportSize()!;
      // Keep the whole agenda in frame, including wrapped brief lines and due dates.
      const viewport = name === "today" ? 850 : 935;
      await p.setViewportSize({ width: viewport, height: 900 });
      await settle(p);
      const box = (await part.boundingBox())!;
      const width = 440;
      const height = 520;
      const clip = {
        x: Math.max(0, Math.min(box.x + inset, viewport - width)),
        y: Math.max(0, Math.min(box.y + inset, 900 - height)),
        width,
        height,
      };
      await store(
        name + "-m" + suffix,
        await p.screenshot({ animations: "disabled", clip }),
      );
      await p.setViewportSize(full);
    }
    const nav = (name: string) =>
      p.locator("nav").getByText(name, { exact: true }).click();
    const open = async (theme: "light" | "dark") => {
      s.data.settings.theme = theme;
      await seed(p, s, lang);
      await p.reload();
      await p.locator(".dashboard").waitFor();
    };

    await p.goto(origin);
    await p.locator(".dashboard").waitFor();
    await open("light");
    // Written while Today is open, so stay here until its last line is in.
    await p.locator(".today-brief", { hasText: c.brief[1] }).waitFor();
    await shot("today");
    await small("today", p.locator(".agenda"));
    if (wanted("meetings")) {
      await nav(lang === "zh" ? "会议" : "Meetings");
      await p.locator(".mt-actions input").first().check();
      await shot("meetings");
      await p.locator("#mt-tab-transcript").click();
      await p.locator(".mt-translation").first().waitFor();
      await small("meetings", p.locator(".mt-detail"));
      if (only?.length === 1) {
        await ctx.close();
        return;
      }
    }
    await nav(c.nav.kanban);
    await p.getByText(c.tasks[4]).first().waitFor();
    await shot("kanban");
    await small("kanban", p.locator("main"));
    await nav(c.nav.notes);
    await p.getByText(c.notes[1].split("\n")[0].slice(3)).last().waitFor();
    await shot("notes");
    await small("notes", p.locator(".nn-card"));
    await nav(c.nav.boards);
    await p.locator("[data-shape]").first().waitFor();
    await shot("board");
    await small("board", p.locator("main"));
    await nav(c.nav.repayments);
    await p.locator(".pay-ledger").waitFor();
    await shot("repayments");
    await small("repayments", p.locator(".pay-due"));
    await nav(c.nav.calendar);
    await p.locator(".cal-grid").waitFor();
    await shot("calendar");
    await small("calendar", p.locator("main"));
    // Late by a day: count from the plan or from today?
    await p
      .locator(".cal-agenda li", { hasText: c.reminders.filter })
      .getByRole("button")
      .first()
      .click();
    await detail("complete", p.locator("dialog[open]"));
    await p.keyboard.press("Escape");
    await p.locator("dialog[open]").waitFor({ state: "detached" });
    await p
      .locator(".cal-agenda li", { hasText: c.reminders.filter })
      .getByText(c.reminders.filter)
      .click();
    const sheet = p.locator("dialog[open]");
    await detail("reminder", sheet, 0, sheet.locator(".task-notes"));

    // The assistant is shown in the dark theme.
    // Non-default brief choices, so the settings image shows every control.
    s.data.settings.ai.briefFrequency = "three";
    s.data.settings.ai.briefModel = {
      provider: s.provider.id,
      model: s.provider.models[1],
      effort: "low",
    };
    await open("dark");
    const bill = await ctx.newPage();
    await bill.setViewportSize({ width: 360, height: 280 });
    await bill.setContent(
      `<body style="margin:0;padding:28px;font:16px sans-serif;background:#fff;color:#222"><h2 style="margin:0 0 4px">${c.loans.shop}</h2><p style="margin:0 0 18px;color:#777">${c.bill.title} · ${c.loans.sofa}</p><table style="width:100%;border-spacing:0 14px;text-align:left"><tr style="color:#777"><td>${c.bill.head.join("<td>")}</tr>${Array.from(
        { length: 3 },
        (_, i) =>
          "<tr><td>" +
          c.bill
            .row(i + 1, shift("2026-12-28", monthly, i), "799.00")
            .join("<td>") +
          "</tr>",
      ).join("")}</table>`,
    );
    const picture = await bill.screenshot();
    await bill.close();
    await nav("AI");
    await p.locator('.ai-thread input[type="file"]').setInputFiles({
      name: c.bill.name,
      mimeType: "image/png",
      buffer: picture,
    });
    await p.locator(".ai-compose .ai-file img").waitFor();
    await p.locator(".ai-compose textarea").fill(c.billAsk);
    await p.keyboard.press("Enter");
    const review = p.locator(".ai-confirm");
    await review.waitFor();
    // Taller, so the statement and the plan made from it are both in view.
    await p.setViewportSize({ width: 1240, height: 930 });
    await p.locator(".ai-scroll").evaluate((el) => (el.scrollTop = 0));
    await shot("ai");
    await p.setViewportSize({ width: 800, height: 1200 });
    await detail("review", review);
    // Leave no unfinished request behind for the quick window.
    await review
      .getByRole("button", { name: lang === "zh" ? "取消" : "Cancel" })
      .click();
    await review.waitFor({ state: "detached" });
    await p.getByRole("button", { name: c.nav.settings, exact: true }).click();
    await p.getByRole("button", { name: c.nav.services, exact: true }).click();
    // Everything about the brief and what it may read, without the services
    // above or the shortcut below.
    await p.setViewportSize({ width: 640, height: 1000 });
    const table = p.locator(".ai-access");
    await table.waitFor();
    await table.evaluate((el) => {
      const rows = [...el.parentElement!.children];
      const first = rows.findIndex((x) => x.matches(".ai-services")) + 1;
      const about = rows
        .slice(first)
        .filter((x) => x === el || /简报|brief/i.test(x.textContent!));
      const box = document.createElement("div");
      box.id = "capture-access";
      box.style.cssText = "display:grid;gap:18px";
      about[0].before(box);
      box.append(...about);
      // The dialog would scroll. Show the whole table instead.
      rows[first - 1].setAttribute("style", "display:none");
      for (let x: HTMLElement | null = box.parentElement; x;) {
        x.style.maxHeight = "none";
        x.style.overflow = "visible";
        x = x.matches("dialog") ? null : x.parentElement;
      }
    });
    await detail("access", p.locator("#capture-access"), 14);

    // The quick window runs apart from the main one. Only its selection and
    // window calls come from the desktop shell, so those are stubbed here.
    await p.goto("about:blank");
    const ask = await ctx.newPage();
    await ask.setViewportSize({ width: 560, height: 600 });
    await ask.clock.setFixedTime(T);
    const refs: QuickRef[] = [{ kind: "schedule", id: s.call.id }];
    // Plain source, because tsx adds helpers to functions that a page lacks.
    await ask.addInitScript(`{
      let id = 0;
      window.__TAURI_INTERNALS__ = {
        metadata: {
          currentWindow: { label: "ask" },
          currentWebview: { label: "ask" },
        },
        transformCallback: () => ++id,
        invoke: async (cmd) =>
          cmd === "ask_refs"
            ? ${JSON.stringify(refs)}
            : cmd.includes("listen") ? ++id : null,
      };
    }`);
    await ask.goto(origin + "/?ask=1&dark=true&lang=" + lang);
    await ask.locator(".ai-compose .ai-ref").first().waitFor();
    await ask.locator(".ai-compose textarea").fill(c.ask);
    await ask.keyboard.press("Enter");
    await ask.locator(".ai-reply ol li").nth(2).waitFor();
    await shot("ask", ask);
    // The same window without AI, straight to today's list.
    await ask.keyboard.press("Control+2");
    await ask
      .locator(".ai-entry textarea, .ai-entry input")
      .first()
      .fill(c.draft);
    await shot("jot", ask);
    await ctx.close();
  }
  await Promise.all([capture("zh"), capture("en")]);
} finally {
  await browser.close();
  await server.close();
  rmSync(cacheDir, { recursive: true, force: true });
}
