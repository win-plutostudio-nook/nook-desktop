import {
  initial,
  task,
  note,
  localDay,
  dayStart,
  type Data,
} from "../src/model";
import { test, expect, type Page, type Route } from "@playwright/test";
const base = "https://mock-anthropic.test";
const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "*",
  "access-control-allow-methods": "GET, POST",
};
const sse = (events: object[]) =>
  events.map((e) => "event: x\ndata: " + JSON.stringify(e) + "\n\n").join("");
const reply = (blocks: object[], stop = "end_turn") =>
  sse([
    {
      type: "message_start",
      message: { usage: { input_tokens: 1200, output_tokens: 1 } },
    },
    ...blocks.flatMap((b, index) => {
      const { deltas = [], ...block } = b as { deltas?: object[] };
      return [
        { type: "content_block_start", index, content_block: block },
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
      usage: { output_tokens: 300 },
    },
    { type: "message_stop" },
  ]);
async function provider(p: Page) {
  await p.getByRole("button", { name: "设置" }).click();
  await p.getByRole("checkbox", { name: "AI" }).check();
  await p.getByRole("button", { name: "AI 服务" }).click();
  await p
    .getByRole("group", { name: "添加服务" })
    .getByRole("button", { name: "自定义" })
    .click();
  await p.getByLabel("名称").fill("Claude");
  await p.getByLabel("接口").selectOption("anthropic");
  await expect(p.getByLabel("最大输出 tokens")).toHaveValue("32000");
  await p.getByLabel("地址").fill(base);
  await p.getByLabel("API 密钥").fill("sk-test");
  await p.getByRole("button", { name: "保存", exact: true }).click();
  await expect(p.getByLabel("已保存密钥")).toBeVisible();
  await p
    .getByLabel("模型", { exact: true })
    .fill("claude-opus-5-5\nclaude-haiku-5-5");
  await p.getByLabel("名称").click();
  await p.getByLabel("默认模型").selectOption("claude-opus-5-5");
  await p.getByLabel("默认思考强度").selectOption("high");
  await p.keyboard.press("Escape");
  await p.keyboard.press("Escape");
}
test.beforeEach(async ({ page }) => {
  page.on("pageerror", (e) => {
    throw e;
  });
  await page.goto("/");
  await expect(page.locator(".dashboard")).toBeVisible();
});
test("asks, reasons, confirms a task, cites sources and resends an edit", async ({
  page: p,
}) => {
  const bodies: Record<string, unknown>[] = [];
  const replies = [
    reply(
      [
        {
          type: "thinking",
          thinking: "",
          signature: "",
          deltas: [
            { type: "thinking_delta", thinking: "The user wants a reminder." },
            { type: "signature_delta", signature: "SIG" },
          ],
        },
        {
          type: "tool_use",
          id: "tu_1",
          name: "create_task",
          input: {},
          deltas: [
            {
              type: "input_json_delta",
              partial_json:
                '{"title":"Renew passport","area":"life","priority":1,"due":"2027-01-08"}',
            },
          ],
        },
      ],
      "tool_use",
    ),
    reply([
      {
        type: "text",
        text: "",
        deltas: [
          {
            type: "text_delta",
            text: "Saved [Renew passport](nook://task/ID). Fees are listed ",
          },
          { type: "text_delta", text: "**online**.\n\n```sh\necho done\n```" },
          {
            type: "citations_delta",
            citation: {
              type: "web_search_result_location",
              url: "https://travel.example/fees",
              title: "Fees",
              cited_text: "",
              encrypted_index: "x",
            },
          },
        ],
      },
    ]),
    reply([
      {
        type: "text",
        text: "",
        deltas: [{ type: "text_delta", text: "Second answer" }],
      },
    ]),
  ];
  await p.route(base + "/**", async (route: Route) => {
    if (route.request().method() === "OPTIONS")
      return route.fulfill({ status: 204, headers: cors });
    const body = route.request().postDataJSON();
    // A reload with a saved task can also request a read-only daily brief.
    if (body.system.includes("planning digest"))
      return stream(route, answer("NONE"));
    bodies.push(body);
    let text = replies[bodies.length - 1];
    if (bodies.length === 2) {
      // The second round must carry the tool result; the reply links the created task.
      const id = /nook:\/\/task\/([0-9a-f-]{36})/.exec(
        JSON.stringify(body),
      )![1];
      text = text.replace("nook://task/ID", "nook://task/" + id);
    }
    await route.fulfill({
      status: 200,
      headers: { ...cors, "content-type": "text/event-stream" },
      body: text,
    });
  });
  await provider(p);
  await expect(p.locator("nav").getByText("AI", { exact: true })).toBeVisible();
  await p.keyboard.press("Control+l");
  await expect(p.locator("main h1")).toHaveText("AI");
  await expect(p.getByLabel("模型", { exact: true })).toHaveValue(
    /claude-opus-5-5/,
  );
  await expect(p.getByLabel("思考强度")).toHaveValue("high");
  await p.getByLabel("消息").fill("Remind me to renew my passport");
  await p.getByLabel("消息").press("Enter");
  const confirm = p.locator(".ai-confirm");
  await expect(confirm).toContainText("Renew passport");
  await expect(confirm).toContainText("生活 · P1");
  await confirm.getByRole("button", { name: "创建" }).click();
  await expect(p.locator(".ai-md")).toContainText("Fees are listed online");
  await expect(p.locator(".ai-think")).toContainText("思考了");
  await p.locator(".ai-think summary").click();
  await expect(p.locator(".ai-think-body")).toHaveText(
    "The user wants a reminder.",
  );
  await expect(p.locator(".ai-cite")).toHaveText("1");
  await expect(p.locator(".ai-cite")).toHaveAttribute(
    "href",
    "https://travel.example/fees",
  );
  await expect(p.locator(".ai-code pre")).toHaveText("echo done");
  await expect(p.locator(".ai-tool")).toContainText("新建任务");
  await expect(p.locator(".ai-meter")).toHaveText("1.5k");
  const [first, second] = bodies;
  expect(first.model).toBe("claude-opus-5-5");
  expect(first.output_config).toEqual({ effort: "high" });
  expect(first.max_tokens).toBe(32000);
  expect((first.tools as { name: string }[]).map((t) => t.name)).toEqual([
    "get_current_time",
    "get_calendar_availability",
    "search_meetings",
    "get_meeting",
    "get_workspace_summary",
    "search_nook",
    "create_task",
    "create_note",
    "get_nook",
    "list_attachments",
    "mutate_nook",
  ]);
  const turn = second.messages as {
    role: string;
    content: { type: string; signature?: string; is_error?: boolean }[];
  }[];
  expect(turn.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
  expect(turn[1].content[0]).toEqual({
    type: "thinking",
    thinking: "The user wants a reminder.",
    signature: "SIG",
  });
  expect(turn[2].content[0].type).toBe("tool_result");
  expect(turn[2].content[0].is_error).toBeUndefined();
  await p.locator(".ai-md .ai-ref").click();
  await expect(p.getByRole("textbox", { name: "任务名称" })).toHaveValue(
    "Renew passport",
  );
  await p.keyboard.press("Escape");
  await p.locator(".ai-user").hover();
  await p.getByTitle("编辑并重新发送").click();
  await expect(p.locator(".ai-editing")).toBeVisible();
  await p.getByLabel("消息").fill("Only the second question");
  await p.getByLabel("消息").press("Enter");
  await expect(p.locator(".ai-reply")).toHaveCount(1);
  await expect(p.locator(".ai-md")).toHaveText("Second answer");
  const resent = bodies[2].messages as { role: string; content: string }[];
  expect(resent).toEqual([
    { role: "user", content: "Only the second question" },
  ]);
  await p.reload();
  await p.locator("nav").getByText("AI", { exact: true }).click();
  await expect(p.locator(".ai-item")).toHaveCount(1);
  await expect(p.locator(".ai-item")).toContainText("Only the second question");
  await p.getByLabel("搜索对话").fill("second answer");
  await expect(p.locator(".ai-item")).toHaveCount(1);
  await p.getByLabel("搜索对话").fill("nothing like this");
  await expect(p.locator(".ai-item")).toHaveCount(0);
  await p.getByLabel("搜索对话").fill("");
  await p.locator(".ai-item-main").click();
  await expect(p.locator(".ai-md")).toHaveText("Second answer");
  await p.locator(".ai-item").hover();
  await p.getByRole("button", { name: "删除" }).click();
  await p.getByRole("button", { name: "确认删除" }).click();
  await expect(p.locator(".ai-item")).toHaveCount(0);
  await p.locator("nav").getByText("看板", { exact: true }).click();
  await p.getByRole("tab", { name: "生活" }).click();
  await expect(p.locator(".nk-card")).toContainText("Renew passport");
});
for (const reason of ["", "Keep it as a draft instead"])
  test(
    "stops a reply, declines a write and shows provider errors " +
      (reason ? "with feedback" : "without feedback"),
    async ({ page: p }) => {
      let release = () => {};
      let calls = 0;
      await p.route(base + "/**", async (route: Route) => {
        if (route.request().method() === "OPTIONS")
          return route.fulfill({ status: 204, headers: cors });
        calls++;
        if (calls === 1) {
          await new Promise<void>((r) => (release = r));
          return route.abort().catch(() => {});
        }
        if (calls === 2)
          return route.fulfill({
            status: 200,
            headers: { ...cors, "content-type": "text/event-stream" },
            body: reply(
              [
                {
                  type: "tool_use",
                  id: "tu_9",
                  name: "create_note",
                  input: {},
                  deltas: [
                    {
                      type: "input_json_delta",
                      partial_json: '{"body":"Draft"}',
                    },
                  ],
                },
              ],
              "tool_use",
            ),
          });
        if (calls === 3) {
          const body = route.request().postDataJSON();
          const last = body.messages.at(-1).content[0];
          expect(last).toMatchObject({
            type: "tool_result",
            tool_use_id: "tu_9",
            is_error: true,
          });
          expect(JSON.parse(last.content)).toEqual({
            saved: false,
            status: "declined",
            declined_reason: reason || null,
          });
          return route.fulfill({
            status: 400,
            headers: cors,
            body: JSON.stringify({
              type: "error",
              error: {
                type: "invalid_request_error",
                message: "model not found",
              },
            }),
          });
        }
      });
      await provider(p);
      await p.locator("nav").getByText("AI", { exact: true }).click();
      await p.getByLabel("消息").fill("Hang");
      await p.getByLabel("消息").press("Enter");
      await expect(p.locator(".ai-dots")).toBeVisible();
      await expect.poll(() => calls).toBe(1);
      await p.getByRole("button", { name: "停止" }).click();
      await expect(
        p.getByRole("button", { name: "发送", exact: true }),
      ).toBeVisible();
      await expect(p.locator(".ai-error")).toHaveCount(0);
      release();
      await p.getByLabel("消息").fill("Write a note");
      await p.getByLabel("消息").press("Enter");
      const confirm = p.locator(".ai-confirm");
      if (reason) {
        await confirm.getByRole("button", { name: "退回修改" }).click();
        await confirm.getByPlaceholder("原因（选填）").fill(" " + reason + " ");
        await confirm.getByRole("button", { name: "发送" }).click();
      } else await confirm.getByRole("button", { name: "取消" }).click();
      await expect(p.locator(".ai-error")).toHaveText(
        "HTTP 400 model not found",
      );
      await expect(p.locator('.ai-tool[data-state="no"]')).toContainText(
        "新建随记",
      );
      await p.locator("nav").getByText("随记", { exact: true }).click();
      await expect(p.getByText("Draft")).toHaveCount(0);
    },
  );

test("deleting the open conversation clears it, even mid-reply", async ({
  page: p,
}) => {
  let release = () => {};
  let calls = 0;
  await p.route(base + "/**", async (route: Route) => {
    if (route.request().method() === "OPTIONS")
      return route.fulfill({ status: 204, headers: cors });
    calls++;
    if (calls === 2) await new Promise<void>((r) => (release = r));
    return route
      .fulfill({
        status: 200,
        headers: { ...cors, "content-type": "text/event-stream" },
        body: reply([
          {
            type: "text",
            text: "",
            deltas: [{ type: "text_delta", text: "Answer " + calls }],
          },
        ]),
      })
      .catch(() => {});
  });
  await provider(p);
  await p.locator("nav").getByText("AI", { exact: true }).click();
  const items = p.locator(".ai-item");
  const del = async () => {
    await items.hover();
    await p.getByRole("button", { name: "删除" }).click();
    await p.getByRole("button", { name: "确认删除" }).click();
  };
  await p.getByLabel("消息").fill("First");
  await p.getByLabel("消息").press("Enter");
  await expect(p.locator(".ai-md")).toHaveText("Answer 1");
  await del();
  await expect(items).toHaveCount(0);
  await expect(p.locator(".ai-user, .ai-reply")).toHaveCount(0);
  await expect(p.getByRole("button", { name: "新对话" })).toBeDisabled();
  await p.getByLabel("消息").fill("Second");
  await p.getByLabel("消息").press("Enter");
  await expect(p.locator(".ai-dots")).toBeVisible();
  await expect.poll(() => calls).toBe(2);
  await expect(items).toHaveText([/Second/]);
  await del();
  release();
  await expect(items).toHaveCount(0);
  await expect(p.locator(".ai-user, .ai-reply")).toHaveCount(0);
  await p.reload();
  await p.locator("nav").getByText("AI", { exact: true }).click();
  await expect(p.getByLabel("消息")).toBeVisible();
  await expect(items).toHaveCount(0);
});

test("attaches computer files by picker, paste and drop, and keeps them with the conversation", async ({
  page: p,
}) => {
  const png =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const bodies: { messages: { role: string; content: unknown }[] }[] = [];
  await p.route(base + "/**", async (route: Route) => {
    if (route.request().method() === "OPTIONS")
      return route.fulfill({ status: 204, headers: cors });
    bodies.push(route.request().postDataJSON());
    return route.fulfill({
      status: 200,
      headers: { ...cors, "content-type": "text/event-stream" },
      body: reply([
        {
          type: "text",
          text: "",
          deltas: [{ type: "text_delta", text: "Seen " + bodies.length }],
        },
      ]),
    });
  });
  await provider(p);
  await p.locator("nav").getByText("AI", { exact: true }).click();
  const chips = p.locator(".ai-compose .ai-file");
  const chooser = p.waitForEvent("filechooser");
  await p.getByRole("button", { name: "添加上下文" }).click();
  await p.getByRole("button", { name: "电脑上的文件…" }).click();
  await (
    await chooser
  ).setFiles([
    {
      name: "shot.png",
      mimeType: "image/png",
      buffer: Buffer.from(png, "base64"),
    },
    {
      name: "notes.md",
      mimeType: "text/markdown",
      buffer: Buffer.from("# 清单"),
    },
  ]);
  await expect(chips).toHaveCount(2);
  await expect(chips.locator("img")).toHaveCount(1);
  await p.evaluate(() => {
    const d = new DataTransfer();
    d.items.add(new File(["ignored"], "extra.txt", { type: "text/plain" }));
    document
      .querySelector(".ai-compose textarea")!
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: d, bubbles: true }),
      );
  });
  await expect(chips).toHaveCount(3);
  await chips.filter({ hasText: "extra.txt" }).getByLabel("移除").click();
  await expect(chips).toHaveCount(2);
  const data = await p.evaluateHandle(() => {
    const d = new DataTransfer();
    d.items.add(
      new File(["%PDF-1.7"], "paper.pdf", { type: "application/pdf" }),
    );
    return d;
  });
  await p.dispatchEvent(".ai-scroll", "dragover", { dataTransfer: data });
  await expect(p.locator(".ai-thread.dropping")).toBeVisible();
  await p.dispatchEvent(".ai-scroll", "drop", { dataTransfer: data });
  await expect(p.locator(".ai-thread.dropping")).toHaveCount(0);
  await expect(chips).toHaveCount(3);
  await p.getByLabel("消息").fill("Compare");
  await p.getByLabel("消息").press("Enter");
  await expect(p.locator(".ai-md")).toHaveText("Seen 1");
  await expect(chips).toHaveCount(0);
  await expect(p.locator(".ai-user .ai-file")).toHaveCount(3);
  await expect(p.locator(".ai-user .ai-file img")).toBeVisible();
  const sent = [
    {
      type: "image",
      source: { type: "base64", media_type: "image/png", data: png },
    },
    { type: "text", text: '<file name="notes.md">\n# 清单\n</file>' },
    {
      type: "document",
      source: {
        type: "base64",
        media_type: "application/pdf",
        data: Buffer.from("%PDF-1.7").toString("base64"),
      },
      title: "paper.pdf",
    },
    {
      type: "text",
      text:
        "Attached files (in order, metadata only): " +
        JSON.stringify([
          {
            name: "shot.png",
            type: "image/png",
            size: Buffer.from(png, "base64").length,
          },
          {
            name: "notes.md",
            type: "text/markdown",
            size: Buffer.byteLength("# 清单"),
          },
          { name: "paper.pdf", type: "application/pdf", size: 8 },
        ]) +
        "\nCompare",
    },
  ];
  expect(bodies[0].messages).toEqual([{ role: "user", content: sent }]);
  const stored = () =>
    p.evaluate(
      () =>
        new Promise<number>((res) => {
          const req = indexedDB.open("nook", 1);
          req.onsuccess = () => {
            const keys = req.result
              .transaction("entries")
              .objectStore("entries")
              .getAllKeys();
            req.result.close();
            keys.onsuccess = () =>
              res(
                keys.result.filter((k) => String(k).startsWith("aifile:"))
                  .length,
              );
          };
        }),
    );
  expect(await stored()).toBe(3);
  await p.reload();
  await p.locator("nav").getByText("AI", { exact: true }).click();
  await p.locator(".ai-item").click();
  await expect(p.locator(".ai-user .ai-file")).toHaveCount(3);
  await p.getByLabel("消息").fill("And the second page?");
  await p.getByLabel("消息").press("Enter");
  await expect(p.locator(".ai-md").last()).toHaveText("Seen 2");
  expect(bodies[1].messages[0]).toEqual({ role: "user", content: sent });
  await p.locator(".ai-item").hover();
  await p.getByRole("button", { name: "删除" }).click();
  await p.getByRole("button", { name: "确认删除" }).click();
  await expect(p.locator(".ai-item")).toHaveCount(0);
  const trash = p.locator(".trash-list .result").filter({ hasText: "Compare" });
  const goTrash = () =>
    p.locator("nav").getByText("回收站", { exact: true }).click();
  await goTrash();
  await expect(trash).toBeVisible();
  expect(await stored()).toBe(3);
  const bin = await readStored<{ id: string; title: string }[]>(p, "ai:trash");
  expect(bin).toMatchObject([{ title: "Compare" }]);
  const chatKey = "chat:" + bin![0].id;
  expect(await readStored(p, chatKey)).toMatchObject({ title: "Compare" });
  await trash.getByRole("button", { name: "恢复" }).click();
  await expect(trash).toHaveCount(0);
  await p.locator("nav").getByText("AI", { exact: true }).click();
  await p.locator(".ai-item-main").click();
  await expect(p.locator(".ai-user .ai-file")).toHaveCount(3);
  await expect(p.locator(".ai-user .ai-file img")).toBeVisible();
  await expect(p.locator(".ai-md").last()).toHaveText("Seen 2");
  await p.locator(".ai-item").hover();
  await p.getByRole("button", { name: "删除", exact: true }).click();
  await p.getByRole("button", { name: "确认删除" }).click();
  await expect(p.locator(".ai-item")).toHaveCount(0);
  await goTrash();
  await trash.getByRole("button", { name: "永久删除" }).click();
  await expect(trash).toContainText("永久删除？");
  await trash.getByRole("button", { name: "删除", exact: true }).click();
  await expect(trash).toHaveCount(0);
  await expect.poll(stored).toBe(0);
  expect(await readStored(p, chatKey)).toBeNull();
  expect(await readStored(p, "ai:trash")).toEqual([]);
  await p.reload();
  await goTrash();
  await expect(p.locator(".trash-list")).toContainText("回收站为空");
});

test("service presets fill in each provider's settings", async ({
  page: p,
}) => {
  await p.getByRole("button", { name: "设置" }).click();
  await p.getByRole("checkbox", { name: "AI" }).check();
  await p.getByRole("button", { name: "AI 服务" }).click();
  const add = p.getByRole("group", { name: "添加服务" });
  await add.getByRole("button", { name: "Kimi" }).click();
  await expect(p.getByLabel("接口")).toHaveCount(0);
  await expect(p.getByLabel("地址")).toHaveCount(0);
  await expect(p.locator(".ai-service-head small")).toHaveText("国际");
  await expect(p.getByLabel("默认模型")).toHaveValue("kimi-k3.1-pro");
  await expect(p.getByLabel("默认思考强度").locator("option")).toHaveText([
    "默认强度",
    "low",
    "high",
    "max",
  ]);
  await expect(p.getByRole("checkbox", { name: "联网搜索" })).toHaveCount(0);
  await p.getByLabel("API 密钥").fill("sk-kimi");
  await p.getByRole("button", { name: "保存", exact: true }).click();
  await expect(p.getByLabel("已保存密钥")).toBeVisible();
  await p.getByRole("radio", { name: "中国" }).click();
  await expect(p.getByRole("radio", { name: "中国" })).toBeChecked();
  await expect(p.locator(".ai-service-head small")).toHaveText("中国");
  // Keys are issued per region.
  await expect(p.getByLabel("未设置密钥")).toBeVisible();
  await p.locator(".ai-service-head").click();
  await add.getByRole("button", { name: "GLM" }).click();
  await expect(p.getByLabel("默认模型")).toHaveValue("glm-5.4");
  await expect(p.getByRole("button", { name: "从服务获取" })).toHaveCount(0);
  await p.locator(".ai-service-head").nth(1).click();
  await add.getByRole("button", { name: "Anthropic" }).click();
  await expect(p.locator(".ai-service-head small").nth(2)).toHaveText("");
  await expect(p.getByLabel("最大输出 tokens")).toHaveValue("32000");
  await expect(p.getByRole("checkbox", { name: "联网搜索" })).toBeVisible();
});

type WireBlock = {
  type: string;
  text?: string;
  content?: string;
  tool_use_id?: string;
  is_error?: boolean;
};
type WireRequest = {
  system: string;
  tools?: unknown[];
  messages: { role: string; content: string | WireBlock[] }[];
};
function answer(text: string) {
  return reply([
    { type: "text", text: "", deltas: [{ type: "text_delta", text }] },
  ]);
}
function useTool(id: string, name: string, input: object) {
  return {
    type: "tool_use",
    id,
    name,
    input: {},
    deltas: [{ type: "input_json_delta", partial_json: JSON.stringify(input) }],
  };
}
function stream(route: Route, body: string) {
  return route.fulfill({
    status: 200,
    headers: { ...cors, "content-type": "text/event-stream" },
    body,
  });
}
async function mockChat(
  p: Page,
  respond: (turn: number) => string | Promise<string>,
) {
  const requests: WireRequest[] = [];
  await p.route(base + "/**", async (route) => {
    if (route.request().method() === "OPTIONS")
      return route.fulfill({ status: 204, headers: cors });
    requests.push(route.request().postDataJSON());
    const body = await respond(requests.length);
    await stream(route, body);
  });
  await provider(p);
  await p.locator("nav").getByText("AI", { exact: true }).click();
  return requests;
}
function lastBlocks(request: WireRequest) {
  const { content } = request.messages.at(-1)!;
  return typeof content === "string"
    ? [{ type: "text", text: content }]
    : content;
}
async function submit(p: Page, text: string, key = "Enter") {
  const composer = p.getByLabel("消息", { exact: true });
  await composer.fill(text);
  await composer.press(key);
}
function readStored<T>(p: Page, key: string) {
  return p.evaluate(
    (key) =>
      new Promise<T | null>((resolve, reject) => {
        const db = indexedDB.open("nook", 1);
        db.onerror = () => reject(db.error);
        db.onsuccess = () => {
          const req = db.result
            .transaction("entries")
            .objectStore("entries")
            .get(key);
          req.onerror = () => reject(req.error);
          req.onsuccess = () => resolve(JSON.parse(req.result ?? "null"));
          db.result.close();
        };
      }),
    key,
  );
}
test("one review groups calls, enforces linked selections and persists only approved changes", async ({
  page: p,
}) => {
  const first = reply(
    [
      useTool("batch", "mutate_nook", {
        actions: [
          {
            action: "create",
            kind: "task",
            area: "work",
            title: "Prepare deck",
            link: ["$outline"],
            amount: 12.5,
            currency: "CAD",
          },
          {
            action: "create",
            kind: "note",
            ref: "outline",
            title: "Outline",
            body: "Original notes",
            amount: 4,
            currency: "CAD",
          },
        ],
      }),
      useTool("skip", "create_note", { body: "Not selected" }),
    ],
    "tool_use",
  );
  let taskId = "",
    noteId = "";
  const requests = await mockChat(p, (turn) => {
    if (turn === 1) return first;
    if (turn === 2) return answer("Created pair");
    if (turn === 3)
      return reply(
        [
          useTool("edit", "mutate_nook", {
            actions: [
              {
                kind: "task",
                action: "update",
                id: taskId,
                title: "Present deck",
                stage: "doing",
                due: "2030-11-22T14:30",
                reminders: [15],
                alarmTimes: [{ daysBefore: 1, time: "09:30" }],
              },
              {
                kind: "note",
                action: "update",
                id: noteId,
                body: "Revised notes",
                pinned: true,
              },
            ],
          }),
        ],
        "tool_use",
      );
    return answer("Updated pair");
  });
  await submit(p, "Create a task linked to an outline and a separate note");
  const confirm = p.getByRole("group", { name: "变更预览" });
  await expect(confirm).toHaveCount(1);
  await expect(confirm).toContainText("3 项更改");
  const check = (name: string) =>
    confirm.getByRole("checkbox", { name, exact: true });
  await check("Outline").uncheck();
  await expect(check("Prepare deck")).not.toBeChecked();
  await check("Not selected").uncheck();
  await expect(
    confirm.getByRole("button", { name: "确认 0 项" }),
  ).toBeDisabled();
  await check("Prepare deck").check();
  await expect(check("Outline")).toBeChecked();
  await expect(check("全选")).toHaveJSProperty("indeterminate", true);
  await confirm.locator("summary").filter({ hasText: "Prepare deck" }).click();
  await expect(confirm.getByText("依赖随记 · Outline")).toBeVisible();
  expect((await readStored(p, "nook:tasks")) ?? []).toEqual([]);
  expect((await readStored(p, "nook:notes")) ?? []).toEqual([]);
  await confirm.getByRole("button", { name: "确认 2 项" }).click();
  await expect(p.locator(".ai-md")).toHaveText("Created pair");
  await expect(p.locator(".ai-tool")).toHaveCount(1);
  await expect(p.locator(".ai-tool-subject")).toHaveText("已应用 2 / 3");
  const results = lastBlocks(requests[1]);
  expect(results.map((r) => r.tool_use_id)).toEqual(["batch", "skip"]);
  const saved = JSON.parse(results[0].content!);
  expect(saved).toMatchObject({ saved: true, count: 2, totals: { CAD: 16.5 } });
  expect(JSON.parse(results[1].content!)).toMatchObject({
    saved: false,
    count: 0,
    skipped: 1,
  });
  taskId = saved.items[0].id;
  noteId = saved.items[1].id;
  expect(saved.items[0].noteIds).toEqual([noteId]);
  expect(await readStored(p, "nook:notes")).toMatchObject([
    { id: noteId, title: "Outline", body: "Original notes" },
  ]);
  expect(await readStored(p, "nook:tasks")).toMatchObject([
    { id: taskId, title: "Prepare deck", noteIds: [noteId] },
  ]);
  await submit(p, "Update both records");
  const rows = confirm.locator(".change-row");
  await expect(rows).toHaveCount(2);
  for (const row of await rows.all()) await row.locator("summary").click();
  await expect(rows.first().locator("del")).toContainText([
    "Prepare deck",
    "待办",
  ]);
  await expect(rows.first()).toContainText("2030-11-22 14:30");
  await expect(rows.first()).toContainText("09:30");
  await expect(rows.last().locator("del")).toHaveText("Original notes");
  await confirm.getByRole("button", { name: "确认 2 项" }).click();
  await expect(p.locator(".ai-md").last()).toHaveText("Updated pair");
  expect(JSON.parse(lastBlocks(requests[3])[0].content!)).toMatchObject({
    count: 2,
    skipped: 0,
  });
  expect(await readStored(p, "nook:tasks")).toMatchObject([
    {
      id: taskId,
      title: "Present deck",
      stage: "doing",
      noteIds: [noteId],
      reminders: [15],
      alarmTimes: [{ daysBefore: 1, time: "09:30" }],
    },
  ]);
  expect(await readStored(p, "nook:notes")).toMatchObject([
    { id: noteId, title: "Outline", body: "Revised notes", pinned: true },
  ]);
});

test("steering interrupts an in-flight request ahead of FIFO follow-ups", async ({
  page: p,
}) => {
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const requests = await mockChat(p, async (turn) => {
    if (turn === 1) {
      await hold;
      return answer("Obsolete answer");
    }
    return answer(["Corrected", "Follow-up one", "Follow-up two"][turn - 2]);
  });
  try {
    await submit(p, "Start planning");
    await expect.poll(() => requests.length).toBe(1);
    await submit(p, "First queued");
    await p.getByLabel("消息", { exact: true }).fill("Second queued");
    await p.getByRole("button", { name: "排队", exact: true }).click();
    await expect(p.locator(".ai-queue span")).toHaveText([
      "First queued",
      "Second queued",
    ]);
    expect(requests).toHaveLength(1);
    await submit(p, "Change direction", "Control+Enter");
    // The correction must dispatch even though the first response is still held.
    await expect.poll(() => requests.length).toBeGreaterThanOrEqual(2);
  } finally {
    release();
  }
  await expect(p.locator(".ai-md")).toHaveText([
    "Corrected",
    "Follow-up one",
    "Follow-up two",
  ]);
  await expect(p.locator(".ai-queue, .ai-error")).toHaveCount(0);
  await expect(p.locator(".ai-bubble")).toHaveText([
    "Start planning",
    "Change direction",
    "First queued",
    "Second queued",
  ]);
  expect(requests.map((r) => lastBlocks(r).at(-1)?.text)).toEqual([
    "Start planning",
    "Change direction",
    "First queued",
    "Second queued",
  ]);
  expect(JSON.stringify(requests[3])).toContain("Follow-up one");
  expect(JSON.stringify(requests)).not.toContain("Obsolete answer");
});

test("steering at confirmation cancels the pending write and pairs its tool result with the correction", async ({
  page: p,
}) => {
  const requests = await mockChat(p, (turn) =>
    turn === 1
      ? reply(
          [useTool("pending", "create_note", { body: "Never persist this" })],
          "tool_use",
        )
      : answer("Only a summary"),
  );
  await submit(p, "Save a note");
  await expect(p.locator(".ai-confirm")).toContainText("Never persist this");
  await p.getByLabel("消息", { exact: true }).fill("Summarize only");
  await p.getByRole("button", { name: "引导", exact: true }).click();
  await expect(p.locator(".ai-md")).toHaveText("Only a summary");
  await expect(p.locator(".ai-confirm, .ai-error")).toHaveCount(0);
  await expect(p.locator('.ai-tool[data-state="no"]')).toHaveCount(1);
  expect(requests).toHaveLength(2);
  const blocks = lastBlocks(requests[1]);
  expect(blocks).toHaveLength(2);
  expect(blocks[0]).toMatchObject({
    type: "tool_result",
    tool_use_id: "pending",
    is_error: true,
  });
  expect(JSON.parse(blocks[0].content!)).toMatchObject({
    status: "steered",
    saved: false,
  });
  expect(blocks[1]).toEqual({ type: "text", text: "Summarize only" });
  expect((await readStored(p, "nook:notes")) ?? []).toEqual([]);
});

function mockData() {
  const d: Data = initial();
  const id = "10000000-0000-4000-8000-000000000001";
  d.settings.ai.on = true;
  d.settings.ai.providers = [
    {
      id,
      kind: "custom",
      name: "Mock",
      base,
      api: "anthropic",
      models: ["brief-model"],
      model: "brief-model",
      effort: "high",
      maxTokens: 32000,
      search: true,
      system: "private service instruction",
    },
  ];
  return d;
}
async function seedAI(p: Page, d: Data) {
  const id = d.settings.ai.providers[0].id;
  await p.evaluate(
    ({ d, id }) =>
      new Promise<void>((resolve, reject) => {
        localStorage.setItem("nook-ai-key:" + id, "test-only");
        const db = indexedDB.open("nook", 1);
        db.onerror = () => reject(db.error);
        db.onsuccess = () => {
          const tx = db.result.transaction("entries", "readwrite");
          for (const key of [
            "settings",
            "tasks",
            "notes",
            "daily",
            "schedule",
            "loans",
          ] as const)
            tx.objectStore("entries").put(
              JSON.stringify(d[key]),
              "nook:" + key,
            );
          tx.oncomplete = () => resolve();
          tx.onabort = () => reject(tx.error);
          db.result.close();
        };
      }),
    { d, id },
  );
  await p.reload();
}
test("startup generates one cached read-only brief using only eligible task data", async ({
  page: p,
}) => {
  const d = mockData();
  const now = await p.evaluate(() => Date.now());
  const day = localDay(dayStart(now, 1));
  d.daily = [
    { id: crypto.randomUUID(), day, title: "Passport pickup", created: now },
    {
      id: crypto.randomUUID(),
      day,
      title: "private done item",
      created: now,
      done: now,
    },
    {
      id: crypto.randomUUID(),
      day: localDay(dayStart(now, -1)),
      title: "private old item",
      created: now,
    },
  ];
  d.notes = [note("private note")];
  d.tasks = [
    {
      ...task("Pack luggage", "life", "doing"),
      body: "Flight tomorrow",
      noteIds: [d.notes[0].id],
    },
    task("private completed task", "work", "done"),
    task("private paused task", "life", "hold"),
  ];
  const requests: WireRequest[] = [];
  await p.route(base + "/**", async (route) => {
    if (route.request().method() === "OPTIONS")
      return route.fulfill({ status: 204, headers: cors });
    requests.push(route.request().postDataJSON());
    await stream(
      route,
      answer("- [ ] Pack luggage today\n• Check tomorrow's flight"),
    );
  });
  await seedAI(p, d);
  const lines = ["Pack luggage today", "Check tomorrow's flight"];
  await expect.poll(() => readStored(p, "ai:brief")).toMatchObject({ lines });
  await expect(p.locator(".today-brief li")).toHaveText(lines);
  await expect(
    p.locator(".today-brief button, .today-brief input"),
  ).toHaveCount(0);
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({
    model: "brief-model",
    output_config: { effort: "high" },
  });
  expect(requests[0].tools ?? []).toEqual([]);
  expect(requests[0].messages).toHaveLength(1);
  expect(JSON.parse(String(requests[0].messages[0].content))).toMatchObject([
    { title: "Pack luggage", description: "Flight tomorrow" },
    { title: "Passport pickup", dailyList: day },
  ]);
  expect(JSON.stringify(requests[0])).not.toContain("private");
  expect(JSON.stringify(requests[0])).not.toContain(d.notes[0].id);
  expect(await readStored(p, "nook:tasks")).toEqual(d.tasks);
  await p.reload();
  await expect(p.locator(".dashboard")).toBeVisible();
  await p.locator("nav").getByText("AI", { exact: true }).click();
  await expect(p.getByLabel("消息", { exact: true })).toBeVisible();
  await expect(p.locator(".ai-item")).toHaveCount(0);
  expect(requests).toHaveLength(1);
});
test("review title-only daily additions for both dates and decline one", async ({
  page: p,
}) => {
  const now = await p.evaluate(() => Date.now());
  const day = localDay(now),
    tomorrow = localDay(dayStart(now, 1));
  await mockChat(p, (turn) =>
    turn === 1
      ? reply(
          [
            useTool("add", "mutate_nook", {
              actions: [
                { action: "create", kind: "daily", title: "Water basil", day },
                {
                  action: "create",
                  kind: "daily",
                  title: "Get keys",
                  day: tomorrow,
                },
                { action: "create", kind: "daily", title: "Skip this", day },
              ],
            }),
          ],
          "tool_use",
        )
      : answer("Saved two"),
  );
  await submit(p, "Add plans");
  const review = p.locator(".ai-confirm");
  await expect(review.locator("summary").nth(1)).toContainText(tomorrow);
  await review.getByRole("checkbox", { name: "Skip this" }).uncheck();
  await review.getByRole("button", { name: "确认 2 项" }).click();
  await expect(p.locator(".ai-md")).toHaveText("Saved two");
  await p.locator("nav").getByText("今日", { exact: true }).click();
  await expect(p.locator(".dl-title")).toHaveText(["Water basil", "Get keys"]);
  await expect(p.locator(".agenda .task-line")).toHaveCount(0);
});

test("manual brief checks the clock again after a meeting ends and links its later plan", async ({
  page: p,
}) => {
  const d = mockData();
  d.settings.ai.briefFrequency = "manual";
  const start = new Date(2032, 3, 10, 8);
  await p.clock.setFixedTime(start);
  d.schedule = [
    {
      id: crypto.randomUUID(),
      created: +start,
      kind: "event",
      title: "Morning slot",
      day: localDay(+start),
      time: "08:00",
      endTime: "09:00",
      body: "11:30 Collect books",
      minutesBefore: [],
    },
  ];
  const requests: WireRequest[] = [];
  await p.route(base + "/**", async (route) => {
    if (route.request().method() === "OPTIONS")
      return route.fulfill({ status: 204, headers: cors });
    requests.push(route.request().postDataJSON());
    await stream(route, answer("[1] Collect books"));
  });
  await seedAI(p, d);
  const refresh = p.getByRole("button", { name: "刷新简报" });
  await expect(refresh).toBeVisible();
  await p.clock.setFixedTime(new Date(2032, 3, 10, 10, 54));
  await refresh.click();
  const source = p.getByRole("button", { name: "Collect books" });
  await expect(source).toBeVisible();
  expect(requests).toHaveLength(1);
  expect(requests[0].system).toMatch(/never ask/i);
  expect(JSON.stringify(requests[0].messages)).toContain("11:30 Collect books");
  expect(JSON.stringify(requests[0].messages)).not.toContain("Morning slot");
  await source.click();
  await expect(p.locator('nav [aria-current="page"]')).toHaveText("日历");
  await expect(p.getByRole("dialog")).toBeVisible();
});

test("brief permissions refresh the digest, cite the loan and remove stale lines immediately", async ({
  page: p,
}) => {
  const d = mockData();
  const now = await p.evaluate(() => Date.now());
  d.tasks = [task("Check tickets", "work", "doing")];
  d.loans = [
    {
      id: crypto.randomUUID(),
      created: now,
      title: "Bike",
      platform: "Test vendor",
      body: "private",
      currency: "CAD",
      installments: [
        {
          id: crypto.randomUUID(),
          day: localDay(dayStart(now, 2)),
          amount: 3405,
          estimated: true,
        },
      ],
    },
  ];
  const requests: WireRequest[] = [];
  await p.route(base + "/**", async (route) => {
    if (route.request().method() === "OPTIONS")
      return route.fulfill({ status: 204, headers: cors });
    const body = route.request().postDataJSON();
    requests.push(body);
    await stream(
      route,
      answer(
        JSON.stringify(body.messages).includes("Test vendor")
          ? "[2] Check estimated payment"
          : "[1] Check tickets today",
      ),
    );
  });
  await seedAI(p, d);
  const source = p.locator(".today-brief button");
  await expect(source).toHaveText("Check tickets today");
  expect(JSON.stringify(requests)).not.toContain("Test vendor");
  const permission = async (on: boolean) => {
    await p.getByRole("button", { name: "设置", exact: true }).click();
    await p.getByRole("button", { name: "AI 服务" }).click();
    await expect(p.getByLabel("还款 · 提问")).not.toBeChecked();
    await p.getByLabel("还款 · 每日简报").setChecked(on);
    await p.keyboard.press("Escape");
    await p.keyboard.press("Escape");
  };
  await permission(true);
  await expect(source).toHaveCount(0);
  await p.getByRole("button", { name: "刷新简报" }).click();
  await expect(source).toHaveText("Check estimated payment");
  expect(JSON.stringify(requests.at(-1)!.messages)).toContain("34.05");
  await source.click();
  await expect(p.locator('nav [aria-current="page"]')).toHaveText("还款");
  await expect(p.getByRole("dialog")).toBeVisible();
  await p.keyboard.press("Escape");
  await p.locator("nav").getByText("今日", { exact: true }).click();
  await permission(false);
  await expect(p.getByText("Check estimated payment")).toHaveCount(0);
  await p.getByRole("button", { name: "刷新简报" }).click();
  await expect(source).toHaveText("Check tickets today");
  expect(JSON.stringify(requests.at(-1)!.messages)).not.toContain(
    "Test vendor",
  );
});

test("an old brief cache recovers the other links locally without another AI call", async ({
  page: p,
}) => {
  const d = mockData();
  d.settings.language = "en";
  d.tasks = [
    task("Confirm hotel", "life", "doing"),
    task("Book train", "work", "doing"),
  ];
  let requests = 0;
  await p.route(base + "/**", async (route) => {
    if (route.request().method() === "OPTIONS")
      return route.fulfill({ status: 204, headers: cors });
    requests++;
    await stream(route, answer("[1] First pass"));
  });
  await seedAI(p, d);
  await expect
    .poll(() => readStored(p, "ai:brief"))
    .toMatchObject({ lines: ["First pass"] });
  const refs = d.tasks.map((t) => ({ kind: "task", id: t.id }));
  await p.evaluate(
    (first) =>
      new Promise<void>((resolve, reject) => {
        const db = indexedDB.open("nook", 1);
        db.onsuccess = () => {
          const tx = db.result.transaction("entries", "readwrite");
          const store = tx.objectStore("entries");
          const request = store.get("ai:brief");
          request.onsuccess = () =>
            store.put(
              JSON.stringify({
                ...JSON.parse(request.result),
                lines: ["[2][1] Plan the trip"],
                links: [first],
              }),
              "ai:brief",
            );
          tx.oncomplete = () => resolve();
          tx.onabort = () => reject(tx.error);
          db.result.close();
        };
      }),
    refs[0],
  );
  await p.reload();
  await p.getByRole("button", { name: "Plan the trip", exact: true }).click();
  const choices = p.getByRole("list", { name: "Sources" }).getByRole("button");
  await expect(choices).toHaveCount(2);
  await expect(choices.first()).toContainText("Confirm hotel");
  await expect(choices.last()).toContainText("Book train");
  await expect
    .poll(() => readStored(p, "ai:brief"))
    .toMatchObject({ lines: ["Plan the trip"], links: [refs] });
  expect(requests).toBe(1);
});

test("a brief line opens its only source, or offers a chooser when it cites several", async ({
  page: p,
}) => {
  const d = mockData();
  const now = await p.evaluate(() => Date.now());
  const day = localDay(dayStart(now, 1));
  d.tasks = [task("Pack luggage", "life", "doing")];
  d.schedule = [
    {
      id: crypto.randomUUID(),
      kind: "event",
      day,
      created: now,
      title: "Flight",
      time: "12:00",
      minutesBefore: [],
      body: "",
    },
  ];
  await p.route(base + "/**", async (route) => {
    if (route.request().method() === "OPTIONS")
      return route.fulfill({ status: 204, headers: cors });
    await stream(
      route,
      answer(
        "[1] [2] Pack before the flight\n[2] Leave early\n[1] [1] [99] RISK Bring a jacket\n[99] Rest well",
      ),
    );
  });
  await seedAI(p, d);
  const brief = p.locator(".today-brief");
  // Citation numbers and excess lines never show.
  await expect(brief.locator("> ul > li")).toHaveText([
    "Pack before the flight",
    "Leave early",
    "Bring a jacket",
  ]);
  await expect(brief.getByRole("button")).toHaveCount(3);
  const line = brief.getByRole("button", { name: "Pack before the flight" });
  const sources = brief.getByRole("list", { name: "来源" });
  await expect(line).toHaveAttribute("aria-expanded", "false");
  await line.press("Enter");
  await expect(sources.getByRole("button")).toHaveText([
    "Pack luggage 生活",
    "Flight 日程 · 明天 12:00",
  ]);
  await p.keyboard.press("Tab");
  await expect(sources.getByRole("button").first()).toBeFocused();
  await p.keyboard.press("Escape");
  await expect(sources).toHaveCount(0);
  await expect(line).toBeFocused();
  await line.click();
  await sources.getByRole("button", { name: "Pack luggage" }).click();
  await expect(p.getByLabel("任务名称")).toHaveValue("Pack luggage");
  await p.keyboard.press("Escape");
  // Two mentions of one record are still a single source.
  await brief.getByRole("button", { name: "Bring a jacket" }).click();
  await expect(p.getByLabel("任务名称")).toHaveValue("Pack luggage");
  await p.keyboard.press("Escape");
  await brief.getByRole("button", { name: "Leave early" }).click();
  await expect(p.locator('nav [aria-current="page"]')).toHaveText("日历");
});

test("collapsed mixed review exposes calendar conflicts and source trash before writing", async ({
  page: p,
}) => {
  const d = mockData();
  const now = await p.evaluate(() => Date.now());
  const day = localDay(dayStart(now, 4));
  const source = task("Move installment", "life");
  d.tasks = [source];
  d.settings.ai.access = { repayments: { chat: true, brief: false } };
  d.schedule = [
    {
      id: crypto.randomUUID(),
      kind: "event",
      day,
      created: now,
      title: "Existing visit",
      time: "12:00",
      endTime: "13:00",
      minutesBefore: [],
      body: "",
    },
  ];
  const actions = [
    {
      kind: "loan",
      action: "create",
      platform: "Test vendor",
      title: "Bike",
      currency: "CAD",
      installments: [{ fromTask: source.id, day, amount: 3405 }],
    },
    {
      kind: "schedule",
      type: "event",
      action: "create",
      day,
      time: "12:30",
      endTime: "13:30",
      title: "Interview",
    },
    { kind: "board", action: "create", name: "Sandbox" },
  ];
  let turn = 0;
  await p.route(base + "/**", async (route) => {
    if (route.request().method() === "OPTIONS")
      return route.fulfill({ status: 204, headers: cors });
    if (route.request().postDataJSON().system.includes("planning digest"))
      return stream(route, answer("NONE"));
    await stream(
      route,
      ++turn === 1
        ? reply([useTool("mixed", "mutate_nook", { actions })], "tool_use")
        : answer("Saved"),
    );
  });
  await seedAI(p, d);
  await p.locator("nav").getByText("AI", { exact: true }).click();
  await submit(p, "Move the installment, add Interview and create a board.");
  const review = p.locator(".ai-confirm");
  await expect(review.locator("details[open]")).toHaveCount(0);
  await expect(review.locator(".plan-notices [data-trash]")).toContainText(
    "Move installment",
  );
  await expect(
    review.locator(".plan-notices").getByText("Existing visit"),
  ).toBeVisible();
  await expect(review.locator("summary")).toHaveCount(3);
  expect(await readStored(p, "nook:loans")).toEqual([]);
  await review.locator("summary").first().click();
  await expect(review.locator(".plan-details").first()).toContainText("34.05");
  await review.getByRole("checkbox", { name: "Interview" }).uncheck();
  await review.getByRole("button", { name: "确认 2 项" }).click();
  await expect(p.locator(".ai-md")).toHaveText("Saved");
  expect(await readStored(p, "nook:loans")).toMatchObject([
    { installments: [{ day, amount: 3405 }] },
  ]);
  expect(
    (await readStored<Data["tasks"]>(p, "nook:tasks"))![0].deleted,
  ).toBeTruthy();
  expect(await readStored(p, "nook:schedule")).toEqual(d.schedule);
  expect(await readStored(p, "nook:boards")).toMatchObject([
    { name: "Sandbox" },
  ]);
});

test("only a visible unfiltered Today spends the daily brief budget, even across reloads and edits", async ({
  page: p,
}) => {
  const d = mockData();
  const a = task("Review draft", "work", "doing"),
    b = task("Collect keys", "life", "doing");
  d.tasks = [a, b];
  const requests: WireRequest[] = [];
  await p.route(base + "/**", async (route) => {
    if (route.request().method() === "OPTIONS")
      return route.fulfill({ status: 204, headers: cors });
    requests.push(route.request().postDataJSON());
    await stream(
      route,
      answer(
        requests.length === 1
          ? "[1] Review now\n[2] Leave early"
          : "[1] Collect keys first",
      ),
    );
  });
  await seedAI(p, d);
  await p.locator("nav").getByText("看板", { exact: true }).click();
  await p.waitForTimeout(1150);
  await p.locator("nav").getByText("今日", { exact: true }).click();
  const area = p.getByLabel("筛选区域");
  await area.selectOption("life");
  await p.waitForTimeout(1150);
  expect(requests).toHaveLength(0);
  await area.selectOption("");
  await expect(p.locator(".today-brief li")).toHaveText([
    "Review now",
    "Leave early",
  ]);
  d.tasks = [b];
  await seedAI(p, d);
  await expect(p.locator(".today-brief li")).toHaveText(["Leave early"]);
  const entry = p.getByLabel("添加到今天");
  await entry.fill("Laundry");
  await entry.press("Enter");
  await expect(p.locator(".dl-title")).toHaveText("Laundry");
  await p.waitForTimeout(1300);
  expect(requests).toHaveLength(1);
  await p.getByRole("button", { name: "刷新简报" }).click();
  await expect(p.locator(".today-brief li")).toHaveText(["Collect keys first"]);
  expect(requests).toHaveLength(2);
  expect(JSON.stringify(requests[1])).toContain("Laundry");
});

test("manual brief uses its own model and effort, failed automatic attempts cannot loop", async ({
  page: p,
}) => {
  const d = mockData();
  d.tasks = [task("Ride", "life", "doing")];
  d.settings.ai.providers[0].models.push("small-model");
  const requests: WireRequest[] = [];
  await p.route(base + "/**", async (route) => {
    if (route.request().method() === "OPTIONS")
      return route.fulfill({ status: 204, headers: cors });
    requests.push(route.request().postDataJSON());
    if (requests.length === 1)
      return route.fulfill({ status: 503, headers: cors });
    await stream(route, answer("[1] Leave early"));
  });
  await seedAI(p, d);
  await expect(p.locator(".brief-refresh.failed")).toBeVisible();
  await p.reload();
  await expect(p.locator(".brief-refresh")).toBeVisible();
  await p.waitForTimeout(1200);
  expect(requests).toHaveLength(1);
  await p.getByRole("button", { name: "设置", exact: true }).click();
  await p.getByRole("button", { name: "AI 服务" }).click();
  await expect(p.getByRole("radio", { name: "每天一次" })).toBeChecked();
  await p.getByRole("radio", { name: "手动", exact: true }).click();
  await p
    .getByLabel("简报模型", { exact: true })
    .selectOption({ label: "Mock · small-model" });
  await p.getByLabel("简报思考强度").selectOption("low");
  await p.keyboard.press("Escape");
  await p.keyboard.press("Escape");
  await expect
    .poll(() => readStored(p, "nook:settings"))
    .toMatchObject({
      ai: {
        briefFrequency: "manual",
        briefModel: { model: "small-model", effort: "low" },
      },
    });
  await p.clock.setFixedTime(new Date(2032, 2, 7, 9));
  await p.reload();
  const refresh = p.getByRole("button", { name: "刷新简报" });
  await expect(refresh).toBeVisible();
  await p.waitForTimeout(1200);
  expect(requests).toHaveLength(1);
  await refresh.click();
  await expect(p.locator(".today-brief li")).toHaveText("Leave early");
  expect(requests[1]).toMatchObject({
    model: "small-model",
    output_config: { effort: "low" },
  });
});

test("extra brief slots require agenda changes and reset on the next local day", async ({
  page: p,
}) => {
  const d = mockData();
  d.settings.ai.briefFrequency = "three";
  d.tasks = [task("Review", "work", "doing")];
  let count = 0;
  await p.route(base + "/**", async (route) => {
    if (route.request().method() === "OPTIONS")
      return route.fulfill({ status: 204, headers: cors });
    await stream(route, answer("[1] Focus " + ++count));
  });
  const show = async (hour: number, title: string, day = 10) => {
    await p.clock.setFixedTime(new Date(2032, 3, day, hour));
    d.tasks[0].title = title;
    await seedAI(p, d);
    await expect(p.locator(".brief-refresh")).toBeVisible();
  };
  const lines = p.locator(".today-brief li");
  await show(9, "Morning");
  await expect(lines).toHaveText("Focus 1");
  await show(12, "Morning");
  await p.waitForTimeout(1200);
  expect(count).toBe(1);
  await show(13, "Midday");
  await expect(lines).toHaveText("Focus 2");
  await show(15, "Afternoon");
  await p.waitForTimeout(1200);
  expect(count).toBe(2);
  await show(18, "Evening");
  await expect(lines).toHaveText("Focus 3");
  await show(9, "Evening", 11);
  await expect(lines).toHaveText("Focus 4");
});

// A small text PDF built in memory, so the local reader runs in a real browser worker.
function textPdf(value: string) {
  const contents = `BT /F1 16 Tf 40 120 Td (${value}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${contents.length} >>\nstream\n${contents}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n";
  let xref = "xref\n0 6\n0000000000 65535 f \n";
  objects.forEach((obj, i) => {
    xref += String(pdf.length).padStart(10, "0") + " 00000 n \n";
    pdf += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  });
  return Buffer.from(
    pdf +
      xref +
      `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`,
  );
}

async function deepSeek(p: Page) {
  const d = mockData();
  Object.assign(d.settings.ai.providers[0], {
    name: "DeepSeek",
    kind: "deepseek",
    base: "https://api.deepseek.com",
    api: "chat",
    model: "deepseek-flash",
    models: ["deepseek-flash", "deepseek-v4-pro"],
    search: false,
  });
  const uploads: string[] = [];
  const bodies: { model: string; messages: { content: unknown }[] }[] = [];
  await p.route("https://api.deepseek.com/**", async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ headers: cors });
    if (req.url().endsWith("/files")) {
      expect(req.headers()["content-type"]).toContain(
        "multipart/form-data; boundary=",
      );
      uploads.push(req.postDataBuffer()!.toString("utf8"));
      return route.fulfill({
        headers: cors,
        json: {
          id: "file-api-" + uploads.length,
          expires_at: Date.now() / 1000 + 86400,
        },
      });
    }
    bodies.push(req.postDataJSON());
    return route.fulfill({
      headers: cors,
      contentType: "text/event-stream",
      body: sse([
        {
          choices: [
            {
              delta: { content: "Seen " + bodies.length },
              finish_reason: "stop",
            },
          ],
        },
      ]),
    });
  });
  await seedAI(p, d);
  await p.locator("nav").getByText("AI", { exact: true }).click();
  const input = p.locator(".ai-compose input[type=file]");
  const message = p.getByLabel("消息");
  const choose = (label: string) =>
    p.locator(".ai-model").selectOption({ label });
  return { input, message, uploads, bodies, choose };
}
test("DeepSeek uploads documents once and replays top-level ids, then reads the old PDF locally on Pro", async ({
  page: p,
}) => {
  const { input, message, uploads, bodies, choose } = await deepSeek(p);
  await input.setInputFiles({
    name: "清单.pdf",
    mimeType: "application/pdf",
    buffer: textPdf("Local invoice 42"),
  });
  await expect(p.locator(".ai-compose")).toContainText("按页计费");
  await message.fill("Read this");
  await message.press("Enter");
  await expect(p.locator(".ai-md")).toHaveText("Seen 1");
  expect(uploads).toHaveLength(1);
  expect(uploads[0]).toMatch(
    /name="purpose".*rich_layout_recognition.*expires_after\[anchor\].*created_at.*expires_after\[seconds\].*86400.*name="file".*清单.pdf.*%PDF/s,
  );
  await message.fill("And then?");
  await message.press("Enter");
  await expect(p.locator(".ai-md").last()).toHaveText("Seen 2");
  for (const b of bodies) {
    expect(b.messages[1].content).toMatchObject([
      { type: "file", file_id: "file-api-1" },
      { type: "text" },
    ]);
    expect(JSON.stringify(b)).not.toContain("file_data");
  }
  await choose("deepseek-v4-pro");
  await expect(p.locator(".ai-compose")).toContainText("本机提取");
  await message.fill("Read it again");
  await message.press("Enter");
  await expect(p.locator(".ai-md").last()).toHaveText("Seen 3");
  expect(uploads).toHaveLength(1);
  expect(bodies[2].model).toBe("deepseek-v4-pro");
  expect(JSON.stringify(bodies[2])).toContain("Local invoice 42");
  expect(JSON.stringify(bodies[2])).not.toContain("file-api-");
  await choose("deepseek-flash");
  await expect(p.locator(".ai-compose")).toContainText("按页计费");
  await p.getByTitle("重新生成").last().click();
  await expect(p.locator(".ai-md").last()).toHaveText("Seen 4");
  expect(uploads).toHaveLength(1);
  expect(JSON.stringify(bodies[3])).toContain("file-api-1");
});

test("blocked images keep the draft and unreadable documents never reach the provider", async ({
  page: p,
}) => {
  const { input, message, uploads, bodies, choose } = await deepSeek(p);
  await choose("deepseek-v4-pro");
  await input.setInputFiles({
    name: "scan.png",
    mimeType: "image/png",
    buffer: Buffer.from("image"),
  });
  await message.fill("Draft");
  await message.press("Enter");
  await expect(p.locator(".ai-compose [role=alert]")).toContainText("scan.png");
  await expect(message).toHaveValue("Draft");
  await expect(p.locator(".ai-send")).toBeDisabled();
  await p.locator(".ai-compose").getByLabel("移除").click();
  await input.setInputFiles({
    name: "empty.pdf",
    mimeType: "application/pdf",
    buffer: textPdf(""),
  });
  await expect(p.locator(".ai-file")).toHaveCount(1);
  await message.press("Enter");
  await expect(p.locator(".ai-reply .ai-error")).toContainText("提取文字");
  expect(uploads).toHaveLength(0);
  expect(bodies).toHaveLength(0);
});

test("a failed second upload keeps the first document id for retry", async ({
  page: p,
}) => {
  const { input, message, bodies, uploads } = await deepSeek(p);
  let calls = 0;
  await p.route("https://api.deepseek.com/files", async (r) => {
    if (r.request().method() === "POST" && ++calls === 2)
      return r.fulfill({
        status: 400,
        headers: cors,
        json: { error: { message: "parse failed" } },
      });
    return r.fallback();
  });
  await input.setInputFiles(
    ["alpha", "beta"].map((value) => ({
      name: value + ".pdf",
      mimeType: "application/pdf",
      buffer: textPdf(value),
    })),
  );
  await expect(p.locator(".ai-compose .ai-file")).toHaveCount(2);
  await message.press("Enter");
  await expect(p.locator(".ai-error")).toContainText("parse failed");
  expect(bodies).toHaveLength(0);
  await p.getByTitle("重新生成").click();
  await expect(p.locator(".ai-md")).toHaveText("Seen 1");
  expect(calls).toEqual(3);
  expect(uploads[0]).toContain("alpha.pdf");
  expect(uploads[1]).toContain("beta.pdf");
  expect(bodies[0].messages[1].content).toMatchObject([
    { type: "file", file_id: "file-api-1" },
    { type: "file", file_id: "file-api-2" },
    { type: "text" },
  ]);
});
