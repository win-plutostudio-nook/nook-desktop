import { test, expect, type Page } from "@playwright/test";
import {
  dayStart,
  initial,
  localDay,
  task,
  uid,
  type Data,
  type Loan,
  type ScheduleEntry,
} from "../src/model";

test.use({ timezoneId: "America/Toronto" });
const wake = (p: Page, at: string) =>
  p.clock
    .setFixedTime(Date.parse(at))
    .then(() => p.evaluate(() => window.dispatchEvent(new Event("focus"))));
async function seed(p: Page, d: Data) {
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
  await expect(p.locator(".dashboard")).toBeVisible();
}
const plan = (
  kind: ScheduleEntry["kind"],
  title: string,
  day: string,
  time?: string,
  more: Partial<ScheduleEntry> = {},
): ScheduleEntry => ({
  id: uid(),
  created: 0,
  kind,
  title,
  body: "",
  day,
  time,
  minutesBefore: [0],
  ...more,
});
const loan = (platform: string, rows: Loan["installments"]): Loan => ({
  id: uid(),
  created: 0,
  platform,
  title: "",
  currency: "CNY",
  body: "",
  installments: rows,
});

test("yesterday's reminder waits quietly until nine, then is overdue; finishing can be undone", async ({
  page: p,
}) => {
  const d = initial();
  d.schedule = [
    plan("reminder", "浇水", "2026-12-28", "20:00"),
    plan("event", "早会", "2026-12-29", "08:00", { endTime: "08:30" }),
    plan("event", "评审", "2026-12-29", "15:00"),
  ];
  await p.clock.setFixedTime(Date.parse("2026-12-29T08:59:00-05:00"));
  await seed(p, d);
  const agenda = p.locator(".agenda"),
    line = p.locator(".timeline ol > li");
  await expect(agenda).not.toContainText("浇水");
  await expect(line).toHaveText([/昨天浇水/, /早会/, /08:59/, /评审/]);
  await wake(p, "2026-12-29T09:00:00-05:00");
  await expect(agenda.locator('[data-tone="late"]')).toContainText("浇水");
  await expect(line).toHaveCount(3);
  await wake(p, "2026-12-30T08:00:00-05:00");
  await expect(agenda).not.toContainText("浇水");
  await expect(p.locator(".timeline")).toContainText("浇水");
  await wake(p, "2026-12-30T09:00:00-05:00");
  await expect(agenda.locator('[data-tone="late"]')).toContainText("浇水");
  await p.getByLabel("完成 浇水").click();
  await expect(agenda).not.toContainText("浇水");
  await p.locator(".td-undo button").click();
  await expect(agenda).toContainText("浇水");
});

test("a day with nothing on the clock gives the whole width to what is due", async ({
  page: p,
}) => {
  const d = initial();
  await seed(p, d);
  await expect(p.locator("nav button")).toHaveText([
    "今日",
    "看板",
    "日历",
    "会议",
    "还款",
    "随记",
    "白板",
    "回收站",
  ]);
  const fills = () =>
    p
      .locator(".agenda")
      .evaluate((el) => el.clientWidth / el.parentElement!.clientWidth > 0.99);
  await expect(p.locator(".timeline")).toHaveCount(0);
  expect(await fills()).toBe(true);
  d.tasks = [task("寄信", "work", "doing")];
  d.schedule = [
    plan("event", "去苏州", localDay(dayStart(Date.now(), 2)), "09:00"),
  ];
  await seed(p, d);
  await expect(p.locator(".timeline")).toHaveCount(0);
  await expect(p.locator(".agenda .ahead")).toContainText("去苏州");
  expect(await fills()).toBe(true);
});

test("repayments are settled in place, an estimate by its real amount", async ({
  page: p,
}) => {
  const d = initial();
  d.loans = [
    loan("银行", [{ id: uid(), day: "2026-12-27", amount: 12000 }]),
    loan("花呗", [
      { id: uid(), day: "2026-12-29", amount: 86050, estimated: true },
      { id: uid(), day: "2026-12-31", amount: 5000 },
    ]),
  ];
  await p.clock.setFixedTime(Date.parse("2026-12-29T12:00:00-05:00"));
  await seed(p, d);
  const agenda = p.locator(".agenda");
  await expect(agenda.locator('[data-tone="late"]')).toContainText("120.00");
  await expect(p.locator(".ahead")).toContainText("50.00");
  await p.getByLabel("完成 花呗").click();
  const amount = p.getByLabel(/实际还款金额/);
  await expect(amount).toHaveValue("860.50");
  await amount.fill("12.345");
  await expect(p.getByTitle("确认还款")).toBeDisabled();
  await amount.press("Escape");
  await expect(amount).toHaveCount(0);
  await p.getByLabel("完成 花呗").click();
  await amount.fill("901.2");
  await amount.press("Enter");
  await expect(agenda.locator(".task-line")).toHaveCount(1);
  await p.getByLabel("完成 银行").click();
  await expect(agenda.locator(".task-line")).toHaveCount(0);
  const loans = await p.evaluate(
    () =>
      new Promise<Loan[]>((yes) => {
        const req = indexedDB.open("nook", 1);
        req.onsuccess = () => {
          const get = req.result
            .transaction("entries")
            .objectStore("entries")
            .get("nook:loans");
          get.onsuccess = () => yes(JSON.parse(get.result));
        };
      }),
  );
  expect(loans[0].installments[0]).toMatchObject({ paid: 12000 });
  expect(loans[1].installments[0]).toMatchObject({
    amount: 90120,
    paid: 90120,
  });
  expect(loans[1].installments[0].estimated).toBeUndefined();
});

test("the board remembers its side, and a card moves across by drag or menu", async ({
  page: p,
}) => {
  const d = initial();
  d.tasks = [task("寄信", "work"), task("理发", "work")];
  await seed(p, d);
  const nav = () => p.locator("nav").getByText("看板").click();
  await nav();
  const life = p.getByRole("tab", { name: "生活" });
  await p.getByText("寄信").dragTo(life);
  await expect(p.locator(".nk-card")).toHaveCount(1);
  await p.getByText("理发").click({ button: "right" });
  await p.getByText("移到生活").click();
  await expect(p.locator(".nk-card")).toHaveCount(0);
  await p.getByRole("tab", { name: "工作" }).press("ArrowRight");
  await expect(life).toBeFocused();
  await expect(p.locator(".nk-card")).toHaveCount(2);
  await p.reload();
  await nav();
  await expect(life).toHaveAttribute("aria-selected", "true");
});

test("search reaches the calendar and repayments from the keyboard", async ({
  page: p,
}) => {
  const d = initial();
  d.schedule = [plan("event", "体检", "2026-12-30", "09:00")];
  d.loans = [loan("体检分期", [])];
  await seed(p, d);
  await p.getByRole("button", { name: "全局搜索" }).click();
  await p.getByPlaceholder("搜索 Nook").fill("体检");
  await expect(p.locator(".results .result")).toHaveCount(2);
  await p.keyboard.press("ArrowDown");
  await expect(p.locator(".result.active")).toContainText("体检分期");
  await p.keyboard.press("Enter");
  await expect(p.locator('nav [aria-current="page"]')).toHaveText("还款");
});

test("finishing a late repeating reminder from Today lets the user reset the anchor", async ({
  page: p,
}) => {
  const d = initial();
  d.schedule = [
    plan("reminder", "换滤芯", "2026-12-27", "10:00", {
      repeat: { unit: "month", interval: 1 },
    }),
  ];
  await p.clock.setFixedTime(Date.parse("2026-12-29T11:00:00-05:00"));
  await seed(p, d);
  await p.getByLabel("完成 换滤芯").click();
  const options = p.locator(".next-choice");
  await expect(options).toHaveText([/27.*按原定日期/, /29.*从今天重新计/]);
  await options.last().click();
  await expect(p.getByLabel("完成 换滤芯")).toHaveCount(0);
  await p.reload();
  await expect(p.locator(".dashboard")).toBeVisible();
  await expect(p.getByLabel("完成 换滤芯")).toHaveCount(0);
  await wake(p, "2027-01-29T11:00:00-05:00");
  await expect(p.getByLabel("完成 换滤芯")).toBeVisible();
});
