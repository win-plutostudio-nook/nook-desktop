import { test, expect, type Page } from "@playwright/test";
import {
  initial,
  note,
  task,
  uid,
  type Data,
  type Loan,
  type ScheduleEntry,
} from "../src/model";

test.use({ timezoneId: "America/New_York", locale: "en-US" });
const now = Date.parse("2026-12-29T12:00:00-05:00");

const plan = (
  kind: ScheduleEntry["kind"],
  title: string,
  day: string,
  more: Partial<ScheduleEntry> = {},
): ScheduleEntry => ({
  id: uid(),
  created: 0,
  kind,
  title,
  body: "",
  day,
  minutesBefore: [],
  ...more,
});
const loan = (title: string, more: Partial<Loan> = {}): Loan => ({
  id: uid(),
  created: 0,
  platform: "Bank",
  title,
  currency: "USD",
  body: "",
  installments: [],
  ...more,
});
async function open(p: Page, where: string, d: Data) {
  d.settings.language = "en";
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
  await p.locator(".rail nav").getByRole("button", { name: where }).click();
}
const saved = <K extends "schedule" | "loans">(p: Page, key: K) =>
  p.evaluate(
    (key) =>
      new Promise<Data[K]>((yes) => {
        const req = indexedDB.open("nook", 1);
        req.onsuccess = () => {
          const get = req.result
            .transaction("entries")
            .objectStore("entries")
            .get("nook:" + key);
          get.onsuccess = () => {
            req.result.close();
            yes(JSON.parse(get.result ?? "[]"));
          };
        };
      }),
    key,
  );
const cell = (p: Page, day: string) => p.locator(`[data-day="${day}"]`);
const save = (p: Page) => p.getByRole("button", { name: /^Save/ }).click();

test("double click and the keyboard both create on the chosen day", async ({
  page: p,
}) => {
  await open(p, "Calendar", initial());
  await cell(p, "2026-12-16").dblclick();
  await expect(p.getByLabel("Date", { exact: true })).toHaveValue("2026-12-16");
  await p.getByLabel("Title").fill("Trip");
  await p.getByLabel("End date").fill("2026-12-22");
  await save(p);
  await expect(p.locator(".cal-mark", { hasText: "Trip" })).toHaveCount(2);

  await cell(p, "2026-12-31").click();
  await p.keyboard.press("ArrowRight");
  await expect(p.locator("h1")).toContainText("January");
  await expect(cell(p, "2027-01-01")).toBeFocused();
  await p.keyboard.press("Enter");
  await p.getByRole("button", { name: "Reminder", exact: true }).click();
  await expect(p.getByLabel("Time", { exact: true })).toHaveValue("09:00");
  await p.getByLabel("Title").fill("Call");
  await p.keyboard.press("Enter");
  await expect(p.locator(".cal-mark", { hasText: "Call" })).toBeVisible();
  await expect
    .poll(async () =>
      (await saved(p, "schedule")).map((x) => [
        x.kind,
        x.day,
        x.endDay,
        x.minutesBefore,
      ]),
    )
    .toEqual([
      ["event", "2026-12-16", "2026-12-22", []],
      ["reminder", "2027-01-01", undefined, [0]],
    ]);
});

test("sources share the month, toggle off, and open their own detail", async ({
  page: p,
}) => {
  const d = initial();
  d.tasks = [
    {
      ...task("Report", "work"),
      due: Date.parse("2026-12-30T23:59:00-05:00"),
      dateOnly: true,
    },
  ];
  d.loans = [
    loan("Car", {
      installments: [
        { id: uid(), day: "2026-12-30", amount: 12050, estimated: true },
      ],
    }),
  ];
  d.schedule = [
    plan("event", "Standup", "2026-12-30", { time: "09:00", endTime: "09:30" }),
  ];
  await open(p, "Calendar", d);
  await expect(p.locator(".cal-mark")).toHaveCount(3);
  const tasks = p.getByRole("button", { name: "Tasks", exact: true });
  await tasks.click();
  await expect(p.locator(".cal-mark", { hasText: "Report" })).toHaveCount(0);
  await tasks.click();
  await p.locator(".cal-mark", { hasText: "Report" }).click();
  await expect(p.getByLabel("Task title")).toHaveValue("Report");
  await p.keyboard.press("Escape");
  await p.locator(".cal-mark", { hasText: "Car" }).click();
  await expect(p.getByLabel("Name")).toHaveValue("Car");
});

test("overlapping events are named before saving", async ({ page: p }) => {
  const d = initial();
  d.schedule = [
    plan("event", "Review", "2026-12-30", { time: "09:30", endTime: "10:30" }),
  ];
  await open(p, "Calendar", d);
  await cell(p, "2026-12-30").focus();
  await cell(p, "2026-12-30").dblclick();
  await p.getByLabel("Title").fill("Dentist");
  await expect(p.locator(".clash")).toContainText("Review");
  await p.getByRole("button", { name: "All day" }).click();
  await expect(p.getByLabel("Time", { exact: true })).toHaveValue("09:00");
  await expect(p.locator(".clash")).toContainText("Review");
  await p.getByLabel("Time", { exact: true }).fill("10:30");
  await expect(p.getByLabel("End time")).toHaveValue("11:30");
  await expect(p.locator(".clash")).toHaveCount(0);
});

test("a repeating reminder is edited once or onwards, and finished late by choice", async ({
  page: p,
}) => {
  const d = initial();
  const n = note("Filter sizes");
  d.notes = [n];
  d.schedule = [
    plan("reminder", "Filter", "2026-12-24", {
      repeat: { unit: "week", interval: 1 },
      minutesBefore: [0],
    }),
  ];
  await open(p, "Calendar", d);
  const missed = p.locator(".cal-missed");
  await missed.getByText("Filter").click();
  await p.getByLabel("Title").fill("Big filter");
  await p.getByLabel("Link notes").click();
  await p.locator(".result", { hasText: "Filter sizes" }).click();
  await p.keyboard.press("Escape");
  await save(p);
  await p.getByRole("button", { name: "Only this one" }).click();
  await expect(missed).toContainText("Big filter");
  await expect(p.locator(".is-projected").first()).toContainText("Filter");
  await expect(p.locator(".cal-mark.is-projected")).not.toContainText([
    "Big filter",
  ]);

  await missed.getByLabel("Complete Big filter").click();
  const choices = p.locator(".next-choice");
  await expect(choices).toHaveText([/Dec 31/, /Jan 5/]);
  await choices.nth(1).click();
  await expect(missed).toHaveCount(0);
  const [row] = await saved(p, "schedule");
  expect(row).toMatchObject({
    title: "Filter",
    next: "2027-01-05",
    noteIds: [n.id],
  });
  // The finished turn stays where it was and opens its own record.
  await p.locator(".cal-mark.is-done", { hasText: "Big filter" }).click();
  await expect(p.locator(".past details[open]")).toContainText("Dec 24");
});

test("unsaved edits survive a stray close", async ({ page: p }) => {
  await open(p, "Calendar", initial());
  await p.getByRole("button", { name: "New", exact: true }).click();
  await p.getByLabel("Title").fill("Keep me");
  await p.keyboard.press("Escape");
  await p.getByRole("button", { name: "Keep editing" }).click();
  await expect(p.getByLabel("Title")).toHaveValue("Keep me");
});

test("fortnightly installments are generated, paid in part and settled early", async ({
  page: p,
}) => {
  await open(p, "Repayments", initial());
  await p.getByRole("button", { name: "New repayment plan" }).last().click();
  await p.getByLabel("Name").fill("Laptop");
  await p.getByLabel("Platform").fill("Shop");
  await p.getByLabel("Currency").selectOption("USD");
  await p.getByRole("button", { name: "Every 2 weeks" }).click();
  await p.getByLabel("First date").fill("2026-12-30");
  await p.keyboard.press("Enter");
  await p.getByLabel("Installments", { exact: true }).fill("3");
  await p.getByRole("button", { name: "Total" }).click();
  await p.getByLabel("Amount", { exact: true }).fill("1,000");
  await p.getByRole("button", { name: "Add 3 installments" }).click();
  await p.getByRole("button", { name: "3 days before" }).click();
  await save(p);
  const rows = async () => (await saved(p, "loans"))[0]?.installments;
  await expect
    .poll(async () => (await rows())?.map((x) => [x.day, x.amount]))
    .toEqual([
      ["2026-12-30", 33333],
      ["2027-01-13", 33333],
      ["2027-01-27", 33334],
    ]);

  await p
    .getByLabel(/^Pay Laptop/)
    .first()
    .click();
  const amount = p.getByLabel("Payment amount");
  await expect(amount).toHaveValue("333.33");
  await amount.fill("100");
  await amount.press("Enter");
  await expect(p.locator(".pay-line").first()).toContainText("$233.33");

  await p.locator(".pay-plan").click();
  await p.getByRole("button", { name: "Pay off early" }).click();
  await p.getByLabel("Actual payoff amount").fill("850");
  await p.getByRole("button", { name: "Pay off", exact: true }).click();
  expect(await rows()).toHaveLength(3);
  await save(p);
  await expect.poll(async () => (await rows())?.length).toBe(2);
  expect((await rows())!.map((x) => [x.amount, x.paid])).toEqual(
    expect.arrayContaining([
      [10000, 10000],
      [85000, 85000],
    ]),
  );
  await expect(p.getByRole("button", { name: "Paid off 1" })).toBeVisible();
});

test("estimates close at the real amount and periods filter by currency", async ({
  page: p,
}) => {
  const d = initial();
  d.loans = [
    loan("Card", {
      installments: [
        { id: uid(), day: "2026-12-27", amount: 5000 },
        { id: uid(), day: "2026-12-30", amount: 20000, estimated: true },
      ],
    }),
    loan("Flat", {
      currency: "EUR",
      installments: [{ id: uid(), day: "2027-01-06", amount: 90000 }],
    }),
  ];
  await open(p, "Repayments", d);
  const usd = p.getByRole("group", { name: "USD" });
  await expect(usd.getByRole("button", { name: /^Overdue/ })).toContainText(
    "$50.00",
  );
  await expect(usd.getByRole("button", { name: /^This week/ })).toContainText(
    "≈ $200.00",
  );
  await p
    .getByRole("group", { name: "EUR" })
    .getByRole("button", { name: /^Next week/ })
    .click();
  await expect(p.locator(".pay-line")).toHaveText([/Flat/]);
  await usd.getByRole("button", { name: /^This week/ }).click();
  await p.getByLabel(/^Pay Card/).click();
  await p.getByLabel("Payment amount").fill("180.5");
  await p.keyboard.press("Enter");
  await expect(p.locator(".pay-line")).toHaveCount(0);
  await expect
    .poll(async () => (await saved(p, "loans"))[0].installments[1])
    .toMatchObject({ amount: 18050, paid: 18050 });
});
