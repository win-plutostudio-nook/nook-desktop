import { test, expect, type Page } from "@playwright/test";
import { initial, note, task, type QuickRef } from "../src/model";
type Mock = {
  store: Record<string, string>;
  refs: QuickRef[];
  calls: { cmd: string; args: Record<string, unknown> }[];
  requests: string[];
  hold: boolean;
  fire: (event: string, payload?: unknown) => void;
};
declare const mock: Mock;
const work = { ...task("Quarterly report", "work"), body: "work details" };
const memo = { ...note("Meeting details"), title: "Meeting" };
const loan = {
  id: "loan",
  created: 1,
  platform: "Bank",
  title: "Mortgage",
  currency: "CAD",
  body: "",
  installments: [{ id: "one", day: "2030-01-01", amount: 1000 }],
};
// Only the native boundary is replaced: storage, events, windows and the AI stream.
async function open(page: Page, ai: boolean, server = false) {
  const settings = initial().settings;
  if (server) settings.ai.source = "server";
  if (ai) {
    settings.ai.on = true;
    settings.ai.providers = [
      {
        id: "p",
        name: "Test",
        api: "anthropic",
        base: "https://ai.test",
        models: ["m"],
        model: "m",
        effort: "",
        maxTokens: 1000,
        system: "",
        search: false,
      },
    ];
  }
  await page.addInitScript(
    ({ data, refs }) => {
      const callbacks: ((e: unknown) => void)[] = [];
      const listeners: { event: string; handler: number }[] = [];
      const store = Object.fromEntries(
        Object.entries(data).map(([k, v]) => ["nook:" + k, JSON.stringify(v)]),
      );
      const mock: Mock = {
        store,
        refs,
        calls: [],
        requests: [],
        hold: false,
        fire: (event, payload) =>
          listeners
            .filter((l) => l.event === event)
            .forEach((l) => callbacks[l.handler]({ event, payload })),
      };
      const chunk = (e: object) =>
        "event: x\ndata: " + JSON.stringify(e) + "\n\n";
      Object.assign(window, {
        mock,
        isTauri: true,
        __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
        __TAURI_INTERNALS__: {
          metadata: { currentWindow: { label: "ask" } },
          transformCallback: (f: (typeof callbacks)[number]) =>
            callbacks.push(f) - 1,
          unregisterCallback() {},
          async invoke(cmd: string, args: any) {
            if (cmd === "load") return store[args.id] ?? null;
            if (cmd === "store") {
              for (const { id, content } of args.changes)
                if (content === null) delete store[id];
                else store[id] = content;
              return;
            }
            if (cmd === "plugin:event|listen") return listeners.push(args);
            if (cmd === "ask_refs") return mock.refs;
            if (cmd !== "ai_request") {
              mock.calls.push({ cmd, args });
              return;
            }
            mock.requests.push(JSON.stringify(args.call.body));
            while (mock.hold) await new Promise((r) => setTimeout(r, 20));
            const send = callbacks[args.chunks.id];
            send({
              index: 0,
              message: [
                { type: "message_start", message: { usage: {} } },
                {
                  type: "content_block_start",
                  index: 0,
                  content_block: { type: "text", text: "Noted" },
                },
                { type: "content_block_stop", index: 0 },
                { type: "message_delta", delta: { stop_reason: "end_turn" } },
                { type: "message_stop" },
              ]
                .map(chunk)
                .join(""),
            });
            // An empty chunk ends the native stream.
            send({ index: 1, message: "" });
          },
        },
      });
    },
    {
      data: { settings, tasks: [work], notes: [memo], loans: [loan] },
      refs: [
        { kind: "task", id: work.id },
        { kind: "loan", id: loan.id },
      ] as QuickRef[],
    },
  );
  await page.goto("/?ask&dark=false&lang=en");
}
const reopen = (p: Page) => p.evaluate(() => mock.fire("mode", [false, "en"]));
const count = (p: Page, cmd: string) =>
  p.evaluate((cmd) => mock.calls.filter((c) => c.cmd === cmd).length, cmd);
test("quick ask freezes its selection, honours access and starts fresh after hiding", async ({
  page: p,
}) => {
  await open(p, true);
  const box = p.getByRole("textbox", { name: "Message" });
  const chips = p.locator(".ai-compose .ai-ref");
  const asked = p.locator(".ai-user");
  // Repayments are private until granted.
  await expect(chips).toHaveText(["Quarterly report"]);
  await box.fill("Draft");
  await p.keyboard.press("Control+3");
  await expect(p.getByRole("textbox", { name: "Task title" })).toBeFocused();
  await p.keyboard.press("Control+1");
  await p.keyboard.press("Escape");
  await expect.poll(() => count(p, "plugin:window|hide")).toBe(1);
  await p.evaluate((id) => {
    mock.refs = [{ kind: "note", id }];
  }, memo.id);
  await reopen(p);
  await expect(box).toHaveValue("Draft");
  await expect(chips).toHaveText(["Quarterly report"]);
  // Access withdrawn after attaching applies to this very message.
  await p.evaluate(() => {
    const s = JSON.parse(mock.store["nook:settings"]);
    s.ai.access = { work: { chat: false, brief: false } };
    mock.store["nook:settings"] = JSON.stringify(s);
  });
  await box.press("Enter");
  await expect(p.locator(".ai-md")).toHaveText("Noted");
  expect(await p.evaluate(() => mock.requests[0])).not.toContain(
    "work details",
  );
  await expect(
    p.getByRole("button", { name: "Send", exact: true }),
  ).toBeVisible();
  await p.evaluate(() => mock.fire("ask-hidden"));
  await expect(asked).toHaveCount(0);
  await reopen(p);
  await expect(chips).toHaveText(["Meeting"]);
  // A reply still arriving keeps its conversation in view.
  await p.evaluate(() => {
    mock.hold = true;
  });
  await box.fill("Summarize");
  await box.press("Enter");
  await expect(asked).toHaveCount(1);
  await p.evaluate(() => mock.fire("ask-hidden"));
  await reopen(p);
  await expect(asked).toHaveCount(1);
  await p.evaluate(() => {
    mock.hold = false;
  });
  await expect(p.locator(".ai-md")).toHaveText("Noted");
  expect(await p.evaluate(() => mock.requests[1])).toContain("Meeting details");
  expect(
    await p.evaluate(() => JSON.parse(mock.store["ai:chats"]).length),
  ).toBe(2);
});
test("quick window records without AI and keeps text when saving fails", async ({
  page: p,
}) => {
  await open(p, false);
  await expect(p.getByRole("button", { name: "Ask" })).toHaveCount(0);
  const last = () => p.evaluate(() => mock.calls.at(-1)!.args.payload);
  const daily = p.getByRole("textbox", { name: "Today" });
  await expect(daily).toBeFocused();
  await daily.fill("Milk");
  await p.keyboard.press("Control+3");
  const name = p.getByRole("textbox", { name: "Task title" });
  await expect(name).toHaveValue("Milk");
  await p.getByRole("button", { name: "Life" }).click();
  await p.getByLabel("Priority").selectOption("0");
  await name.press("Enter");
  await expect.poll(last).toEqual({
    kind: "task",
    area: "life",
    priority: 0,
    body: "Milk",
    to: "ask",
  });
  await p.evaluate(() => mock.fire("saved", false));
  await expect(name).toHaveValue("Milk");
  await expect(name).toBeEditable();
  await p.keyboard.press("Control+2");
  await daily.press("Enter");
  await expect.poll(last).toMatchObject({ kind: "daily", body: "Milk" });
  await p.evaluate(() => mock.fire("saved", true));
  await expect.poll(() => count(p, "plugin:window|hide")).toBe(1);
  await expect(daily).toHaveValue("");
});

test("Quick Ask warns about incompatible files before sending to the native provider", async ({
  page: p,
}) => {
  await open(p, true);
  await p.locator(".ai-compose input[type=file]").setInputFiles({
    name: "archive.zip",
    mimeType: "application/zip",
    buffer: Buffer.from("opaque"),
  });
  await expect(p.getByRole("alert")).toContainText(
    "Convert “archive.zip” to PDF or text",
  );
  const box = p.getByRole("textbox", { name: "Message" });
  await box.fill("Summary");
  await box.press("Enter");
  await expect(box).toHaveValue("Summary");
  expect(await p.evaluate(() => mock.requests.length)).toBe(0);
  await p
    .locator(".ai-compose .ai-file")
    .getByRole("button", { name: "Remove" })
    .click();
  await box.press("Enter");
  await expect(p.locator(".ai-md")).toHaveText("Noted");
});

test("Quick Ask takes its model from the server and leaves saved settings alone", async ({
  page: p,
}) => {
  const ai = {
    providers: [
      {
        id: "deep",
        name: "Team",
        kind: "deepseek",
        api: "chat",
        base: "https://api.deepseek.com",
        models: ["deepseek-flash"],
        model: "deepseek-flash",
        effort: "",
        maxTokens: 0,
        system: "",
        search: false,
        keySet: true,
      },
    ],
    routes: { chat: { provider: "deep", model: "deepseek-flash", effort: "" } },
    // Work is not among them, so the selected task is not offered.
    modules: ["notes"],
    revision: "r1",
  };
  await p.route("**/src/cloud.ts*", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `
const device = { host: "https://nook.test", device: "me" };
export const cloudLink = () => device;
export const connected = () => true;
export const connect = async () => {};
export const claim = async () => false;
export const disconnect = async () => {};
export const sync = async () => ({ conflicts: 0, at: 0 });
export const session = async () => null;
export const api = async () => (${JSON.stringify(ai)});
`,
    }),
  );
  await open(p, true, true);
  await expect(p.locator(".ai-fixed")).toHaveText("Server · deepseek-flash");
  await expect(p.locator(".ai-model")).toHaveCount(0);
  await expect(p.locator(".ai-compose .ai-ref")).toHaveCount(0);
  const kept = await p.evaluate(() => JSON.parse(mock.store["nook:settings"]));
  expect(kept.ai.providers.map((x: { id: string }) => x.id)).toEqual(["p"]);
});
