import test from "node:test";
import assert from "node:assert/strict";
import { adapter, reason, sse } from "../src/ai/providers";
import {
  agendaInput,
  briefProvider,
  briefSlot,
  canGenerate,
  shortBrief,
} from "../src/ai/brief";
import { compose } from "../src/ai/Answer";
import { entry, find } from "../src/ai/run";
import { effortsOf, fresh, kindOf } from "../src/ai/presets";
import { initial, note, task, type Provider } from "../src/model";
import { parseBackup } from "../src/validate";
import type { Msg, Part } from "../src/ai/types";
const provider = (api: Provider["api"], base: string): Provider => ({
  id: "11111111-1111-4111-8111-111111111111",
  name: "P",
  api,
  base,
  models: [],
  model: "m",
  effort: "",
  maxTokens: 0,
  system: "",
  search: false,
});
const clock = () => 1000;
function feed(
  api: Provider["api"],
  events: unknown[],
  kind: Provider["kind"] = "custom",
) {
  const parts: Part[] = [];
  const parser = adapter(api, kind).parser(parts, clock);
  const stream = sse((d) => parser.feed(d));
  const text =
    events.map((e) => "data: " + JSON.stringify(e) + "\r\n\r\n").join("") +
    "data: [DONE]\n\n";
  // Split mid-line and mid-character to exercise buffering.
  for (let i = 0; i < text.length; i += 7) stream.push(text.slice(i, i + 7));
  stream.end();
  return { parts, round: parser.finish() };
}
test("Anthropic stream keeps thinking signatures, citations and tool input for replay", () => {
  const { parts, round } = feed("anthropic", [
    {
      type: "message_start",
      message: {
        usage: {
          input_tokens: 10,
          cache_read_input_tokens: 90,
          output_tokens: 1,
        },
      },
    },
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "thinking", thinking: "", signature: "" },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "thinking_delta", thinking: "Plan " },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "thinking_delta", thinking: "it." },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "signature_delta", signature: "sig==" },
    },
    { type: "content_block_stop", index: 0 },
    {
      type: "content_block_start",
      index: 1,
      content_block: { type: "text", text: "" },
    },
    {
      type: "content_block_delta",
      index: 1,
      delta: { type: "text_delta", text: "Rain 雨" },
    },
    {
      type: "content_block_delta",
      index: 1,
      delta: {
        type: "citations_delta",
        citation: {
          type: "web_search_result_location",
          url: "https://w.example/a",
          title: "W",
          cited_text: "x",
          encrypted_index: "e",
        },
      },
    },
    { type: "content_block_stop", index: 1 },
    {
      type: "content_block_start",
      index: 2,
      content_block: {
        type: "tool_use",
        id: "tu_1",
        name: "search_nook",
        input: {},
      },
    },
    {
      type: "content_block_delta",
      index: 2,
      delta: { type: "input_json_delta", partial_json: '{"query":' },
    },
    {
      type: "content_block_delta",
      index: 2,
      delta: { type: "input_json_delta", partial_json: '"rain"}' },
    },
    { type: "content_block_stop", index: 2 },
    {
      type: "message_delta",
      delta: { stop_reason: "tool_use" },
      usage: { output_tokens: 42 },
    },
    { type: "message_stop" },
  ]);
  assert.equal(round.stop, "tools");
  assert.deepEqual(round.usage, { input: 100, output: 42 });
  assert.deepEqual(round.calls, [
    { id: "tu_1", name: "search_nook", args: '{"query":"rain"}' },
  ]);
  assert.deepEqual(round.items, [
    {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "Plan it.", signature: "sig==" },
        {
          type: "text",
          text: "Rain 雨",
          citations: [
            {
              type: "web_search_result_location",
              url: "https://w.example/a",
              title: "W",
              cited_text: "x",
              encrypted_index: "e",
            },
          ],
        },
        {
          type: "tool_use",
          id: "tu_1",
          name: "search_nook",
          input: { query: "rain" },
        },
      ],
    },
  ]);
  assert.deepEqual(
    parts.map((p) => p.type),
    ["reasoning", "text", "tool"],
  );
  assert.equal(parts[0].type === "reasoning" && parts[0].text, "Plan it.");
  assert.equal(compose(parts), 'Rain 雨 [1](<https://w.example/a> "cite")');
});
test("Anthropic requests replay their own turns, flatten foreign ones and alternate roles", () => {
  const a = adapter("anthropic");
  const p = {
    ...provider("anthropic", "https://api.anthropic.com"),
    search: true,
    maxTokens: 64000,
  };
  const own: Msg = {
    id: "a1",
    role: "assistant",
    at: 0,
    text: "",
    parts: [{ type: "text", key: "k", text: "plain" }],
    native: {
      provider: p.id,
      items: [
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "t", signature: "s" },
            { type: "text", text: "plain" },
          ],
        },
      ],
    },
  };
  const foreign: Msg = {
    ...own,
    id: "a2",
    native: { provider: "other", items: [{ x: 1 }] },
  };
  const failed: Msg = {
    id: "a3",
    role: "assistant",
    at: 0,
    text: "",
    parts: [],
    error: "x",
  };
  const user = (text: string): Msg => ({
    id: text,
    role: "user",
    at: 0,
    text,
    parts: [],
  });
  const body = a.body({
    provider: p,
    model: "claude-opus-5-5",
    effort: "high",
    system: "S",
    tools: [],
    msgs: [
      user("one"),
      own,
      user("two"),
      foreign,
      user("three"),
      failed,
      user("four"),
    ],
    turn: [],
  }) as Record<string, unknown>;
  assert.deepEqual(body.messages, [
    { role: "user", content: "one" },
    own.native!.items[0],
    { role: "user", content: "two" },
    { role: "assistant", content: [{ type: "text", text: "plain" }] },
    {
      role: "user",
      content: [
        { type: "text", text: "three" },
        { type: "text", text: "four" },
      ],
    },
  ]);
  assert.deepEqual(body.thinking, { type: "adaptive", display: "summarized" });
  assert.deepEqual(body.output_config, { effort: "high" });
  assert.equal(body.max_tokens, 64000);
  assert.deepEqual(body.tools, [
    { type: "web_search_20260318", name: "web_search" },
  ]);
  assert.deepEqual(body.cache_control, { type: "ephemeral" });
  const proxied = a.body({
    provider: { ...p, base: "https://proxy.example" },
    model: "m",
    effort: "",
    system: "S",
    tools: [],
    msgs: [user("x")],
    turn: [],
  }) as Record<string, unknown>;
  assert.equal(proxied.cache_control, undefined);
  assert.equal(proxied.output_config, undefined);
});
test("Responses stream yields reasoning summaries, function calls and positioned citations", () => {
  const { parts, round } = feed("responses", [
    {
      type: "response.output_item.added",
      output_index: 0,
      item: { type: "reasoning", id: "rs_1" },
    },
    { type: "response.reasoning_summary_part.added", item_id: "rs_1" },
    {
      type: "response.reasoning_summary_text.delta",
      item_id: "rs_1",
      delta: "Look up.",
    },
    {
      type: "response.output_item.done",
      output_index: 0,
      item: {
        type: "reasoning",
        id: "rs_1",
        summary: [],
        encrypted_content: "enc",
      },
    },
    {
      type: "response.output_item.added",
      output_index: 1,
      item: { type: "message", id: "msg_1" },
    },
    {
      type: "response.output_text.delta",
      item_id: "msg_1",
      delta: "See this.",
    },
    {
      type: "response.output_item.done",
      output_index: 1,
      item: {
        type: "message",
        id: "msg_1",
        role: "assistant",
        content: [
          {
            type: "output_text",
            text: "See this.",
            annotations: [
              {
                type: "url_citation",
                url: "https://s.example",
                title: "S",
                start_index: 0,
                end_index: 8,
              },
            ],
          },
        ],
      },
    },
    {
      type: "response.output_item.added",
      output_index: 2,
      item: {
        type: "function_call",
        id: "fc_1",
        call_id: "call_1",
        name: "create_note",
      },
    },
    {
      type: "response.function_call_arguments.delta",
      item_id: "fc_1",
      delta: '{"body":"x"}',
    },
    {
      type: "response.output_item.done",
      output_index: 2,
      item: {
        type: "function_call",
        id: "fc_1",
        call_id: "call_1",
        name: "create_note",
        arguments: '{"body":"x"}',
      },
    },
    {
      type: "response.completed",
      response: { usage: { input_tokens: 5, output_tokens: 7 } },
    },
  ]);
  assert.equal(round.stop, "tools");
  assert.deepEqual(round.usage, { input: 5, output: 7 });
  assert.deepEqual(round.calls, [
    { id: "call_1", name: "create_note", args: '{"body":"x"}' },
  ]);
  assert.equal(
    (round.items[0] as { encrypted_content: string }).encrypted_content,
    "enc",
  );
  assert.equal(round.items.length, 3);
  assert.equal(compose(parts), 'See this [1](<https://s.example> "cite").');
  assert.deepEqual(
    adapter("responses").results([{ id: "call_1", output: "ok" }]),
    [{ type: "function_call_output", call_id: "call_1", output: "ok" }],
  );
});
test("Chat Completions stream assembles reasoning, text and split tool calls", () => {
  const { parts, round } = feed("chat", [
    { choices: [{ delta: { reasoning_content: "hm" } }] },
    { choices: [{ delta: { content: "Hi" } }] },
    {
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: "c1",
                function: { name: "search_nook", arguments: '{"que' },
              },
            ],
          },
        },
      ],
    },
    {
      choices: [
        {
          delta: {
            tool_calls: [{ index: 0, function: { arguments: 'ry":""}' } }],
          },
          finish_reason: "tool_calls",
        },
      ],
    },
    { choices: [], usage: { prompt_tokens: 3, completion_tokens: 4 } },
  ]);
  assert.equal(round.stop, "tools");
  assert.deepEqual(round.usage, { input: 3, output: 4 });
  assert.deepEqual(round.items, [
    {
      role: "assistant",
      content: "Hi",
      tool_calls: [
        {
          id: "c1",
          type: "function",
          function: { name: "search_nook", arguments: '{"query":""}' },
        },
      ],
      reasoning_content: "hm",
    },
  ]);
  assert.deepEqual(
    parts.map((p) => p.type),
    ["reasoning", "text", "tool"],
  );
  const body = adapter("chat").body({
    provider: {
      ...provider("chat", "https://api.openai.com/v1"),
      maxTokens: 900,
    },
    model: "m",
    effort: "low",
    system: "S",
    tools: [],
    msgs: [],
    turn: [],
  }) as Record<string, unknown>;
  assert.equal(body.max_completion_tokens, 900);
  assert.equal(body.reasoning_effort, "low");
  const local = adapter("chat").body({
    provider: {
      ...provider("chat", "http://localhost:11434/v1"),
      maxTokens: 900,
    },
    model: "m",
    effort: "",
    system: "S",
    tools: [],
    msgs: [],
    turn: [],
  }) as Record<string, unknown>;
  assert.equal(local.max_tokens, 900);
});
test("provider errors read as their message", () => {
  assert.equal(
    reason(
      'HTTP 400 {"type":"error","error":{"type":"invalid_request_error","message":"bad model"}}',
    ),
    "HTTP 400 bad model",
  );
  assert.equal(reason("HTTP 502 upstream down"), "HTTP 502 upstream down");
  assert.equal(reason("未设置密钥"), "未设置密钥");
});
test("created tasks take local due dates and invalid arguments are rejected", () => {
  const e = entry("create_task", {
    title: " Call ",
    area: "life",
    due: "2026-12-24",
  });
  assert.equal(e.body, "Call");
  assert.equal(e.priority, 2);
  assert.equal(e.dateOnly, true);
  assert.equal(e.due, new Date(2026, 11, 24, 23, 59, 59, 999).getTime());
  const timed = entry("create_task", {
    title: "Meet",
    area: "work",
    priority: 0,
    due: "2026-12-24T09:30",
  });
  assert.equal(timed.due, new Date(2026, 11, 24, 9, 30).getTime());
  assert.equal(timed.dateOnly, false);
  assert.throws(() => entry("create_task", { title: "x", area: "home" }));
  assert.throws(() =>
    entry("create_task", { title: "x", area: "work", due: "tomorrow" }),
  );
  assert.equal(entry("create_note", { body: "# hi" }).body, "# hi");
});
test("Nook search lists open tasks by due date and matches notes", () => {
  const a = { ...task("Later", "work"), due: 2000 };
  const b = { ...task("Sooner", "life"), due: 1000 };
  const c = task("Done", "work");
  c.stage = "done";
  const n = note("Rain gauge readings");
  const open = find([a, b, c], [n], "");
  assert.deepEqual(
    open
      .filter((r) => r.kind === "task")
      .map((r) => r.kind === "task" && r.title),
    ["Sooner", "Later"],
  );
  assert.deepEqual(
    find([a, b, c], [n], "gauge", "note").map((r) => r.id),
    [n.id],
  );
  assert.deepEqual(
    find([a, b, c], [n], "done", "task").map((r) => r.id),
    [c.id],
  );
});
test("backups carry conversations with their files and reject a broken chat index", () => {
  const data = initial();
  const id = "22222222-2222-4222-8222-222222222222";
  const chats = {
    "ai:chats": JSON.stringify([{ id, title: "t", updated: 1 }]),
    ["chat:" + id]: JSON.stringify({
      id,
      title: "t",
      created: 1,
      updated: 1,
      msgs: [],
    }),
    "aifile:33333333-3333-4333-8333-333333333333": "aGk=",
  };
  const ok = parseBackup(
    JSON.stringify({ version: 1, data, files: {}, chats }),
  );
  assert.deepEqual(ok.chats, chats);
  assert.equal(ok.data.settings.ai.on, false);
  const { ai: _, ...old } = data.settings;
  const legacy = parseBackup(
    JSON.stringify({ version: 1, data: { ...data, settings: old }, files: {} }),
  );
  assert.equal(legacy.data.settings.ai.askKey, "CommandOrControl+Shift+L");
  assert.throws(() =>
    parseBackup(
      JSON.stringify({
        version: 1,
        data,
        files: {},
        chats: { "ai:chats": chats["ai:chats"] },
      }),
    ),
  );
});

test("service presets set each provider's request fields and replay reasoning", () => {
  const body = (kind: "deepseek" | "kimi" | "glm") => {
    const p = { ...fresh(kind), maxTokens: 900 };
    return adapter(p.api, kind).body({
      provider: p,
      model: p.model,
      effort: "high",
      system: "S",
      tools: [],
      msgs: [],
      turn: [],
    }) as Record<string, unknown>;
  };
  const kimi = body("kimi");
  assert.equal(kimi.max_completion_tokens, 900);
  assert.equal(kimi.max_tokens, undefined);
  assert.deepEqual(kimi.stream_options, { include_usage: true });
  const glm = body("glm");
  assert.equal(glm.max_tokens, 900);
  assert.equal(glm.stream_options, undefined);
  assert.deepEqual(glm.thinking, { type: "enabled", clear_thinking: false });
  const deepseek = body("deepseek");
  assert.equal(deepseek.max_tokens, 900);
  assert.equal(deepseek.reasoning_effort, "high");
  assert.equal(deepseek.thinking, undefined);
  const said = [
    { choices: [{ delta: { reasoning_content: "think" } }] },
    { choices: [{ delta: { content: "hi" }, finish_reason: "stop" }] },
  ];
  // A reply without tool calls keeps its reasoning only for services that need it back.
  assert.deepEqual(feed("chat", said, "deepseek").round.items, [
    { role: "assistant", content: "hi", reasoning_content: "think" },
  ]);
  assert.deepEqual(feed("chat", said).round.items, [
    { role: "assistant", content: "hi" },
  ]);
});
test("services saved before presets are matched by address", () => {
  const p = (api: Provider["api"], base: string) => ({
    ...provider(api, base),
    kind: undefined,
  });
  assert.equal(kindOf(p("responses", "https://api.openai.com/v1")), "openai");
  assert.equal(kindOf(p("chat", "https://api.openai.com/v1")), "custom");
  assert.equal(
    kindOf(p("anthropic", "https://api.anthropic.com/")),
    "anthropic",
  );
  assert.equal(kindOf(p("chat", "https://api.moonshot.cn/v1")), "kimi");
  assert.equal(kindOf(p("chat", "https://example.test/v1")), "custom");
  assert.deepEqual(effortsOf(p("chat", "https://api.deepseek.com")), [
    "",
    "none",
    "low",
    "high",
    "max",
  ]);
  const data = initial();
  const glm = { ...fresh("glm"), region: "china" as const };
  data.settings.ai.providers = [glm];
  const back = parseBackup(JSON.stringify({ version: 1, data, files: {} }));
  assert.deepEqual(back.data.settings.ai.providers[0], glm);
});

test("attached files go as images, files or inline text in each wire format", () => {
  const b64 = (t: string) => Buffer.from(t).toString("base64");
  const files = {
    img: "iVBORw0KGgo=",
    pdf: b64("%PDF-1.7"),
    md: b64("# 标题"),
    bin: Buffer.from([0, 159, 146, 150]).toString("base64"),
  };
  const msg: Msg = {
    id: "u",
    role: "user",
    at: 0,
    text: "what is this",
    parts: [],
    files: [
      { id: "img", name: "shot.png", type: "image/png", size: 8 },
      { id: "pdf", name: "paper.pdf", type: "", size: 8 },
      { id: "md", name: "a.md", type: "", size: 9 },
      { id: "bin", name: "x.bin", type: "", size: 4 },
    ],
  };
  const body = (api: Provider["api"]) =>
    adapter(api).body({
      provider: provider(api, "https://proxy.example"),
      model: "m",
      effort: "",
      system: "S",
      tools: [],
      msgs: [msg],
      turn: [],
      files,
    }) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const prompt =
    "Attached files (in order, metadata only): " +
    JSON.stringify(
      msg.files!.map(({ name, type, size }) => ({ name, type, size })),
    ) +
    "\nwhat is this";
  const md = '<file name="a.md">\n# 标题\n</file>';
  assert.deepEqual(body("anthropic").messages[0].content, [
    {
      type: "image",
      source: { type: "base64", media_type: "image/png", data: files.img },
    },
    {
      type: "document",
      source: {
        type: "base64",
        media_type: "application/pdf",
        data: files.pdf,
      },
      title: "paper.pdf",
    },
    { type: "text", text: md },
    {
      type: "document",
      source: {
        type: "base64",
        media_type: "application/octet-stream",
        data: files.bin,
      },
      title: "x.bin",
    },
    { type: "text", text: prompt },
  ]);
  assert.deepEqual(body("responses").input[0].content, [
    { type: "input_image", image_url: "data:image/png;base64," + files.img },
    {
      type: "input_file",
      filename: "paper.pdf",
      file_data: "data:application/pdf;base64," + files.pdf,
    },
    { type: "input_text", text: md },
    {
      type: "input_file",
      filename: "x.bin",
      file_data: "data:application/octet-stream;base64," + files.bin,
    },
    { type: "input_text", text: prompt },
  ]);
  assert.deepEqual(body("chat").messages[1].content, [
    {
      type: "image_url",
      image_url: { url: "data:image/png;base64," + files.img },
    },
    {
      type: "file",
      file: {
        filename: "paper.pdf",
        file_data: "data:application/pdf;base64," + files.pdf,
      },
    },
    { type: "text", text: md },
    {
      type: "file",
      file: {
        filename: "x.bin",
        file_data: "data:application/octet-stream;base64," + files.bin,
      },
    },
    { type: "text", text: prompt },
  ]);
  // A message without files keeps its plain-string form.
  const plainMsg = { ...msg, files: undefined };
  assert.equal(
    (
      adapter("chat").body({
        provider: provider("chat", "https://proxy.example"),
        model: "m",
        effort: "",
        system: "S",
        tools: [],
        msgs: [plainMsg],
        turn: [],
      }) as { messages: { content: unknown }[] }
    ).messages[1].content,
    "what is this",
  );
});

test("daily brief uses an enabled single or explicitly selected provider", () => {
  const ai = initial().settings.ai;
  const one = provider("anthropic", "https://mock.test");
  const two = { ...one, id: "second" };
  ai.providers = [one];
  assert.equal(briefProvider(ai), undefined);
  ai.on = true;
  assert.equal(briefProvider(ai), one);
  ai.providers.push(two);
  assert.equal(briefProvider(ai), undefined);
  ai.defaultProvider = "missing";
  assert.equal(briefProvider(ai), undefined);
  ai.defaultProvider = two.id;
  assert.equal(briefProvider(ai), two);
  ai.briefModel = { provider: one.id, model: "economy", effort: "low" };
  assert.equal(briefProvider(ai), undefined);
  one.models.push("economy");
  assert.deepEqual(briefProvider(ai), {
    ...one,
    model: "economy",
    effort: "low",
  });
  ai.providers = [two];
  assert.equal(briefProvider(ai), undefined);
});
test("agenda includes urgent preparation and near reminders without private metadata or inactive tasks", () => {
  const now = new Date(2030, 1, 3, 12).getTime();
  const next = {
    ...task("Later", "work"),
    due: new Date(2030, 1, 8, 10).getTime(),
  };
  const tasks = [
    {
      ...task("Undated", "life"),
      priority: 1 as const,
      reminders: [0],
      body: "Prepare tomorrow",
      files: [
        { id: "secret-id", type: "text/plain", name: "secret-file", size: 9 },
      ],
      noteIds: ["secret-note"],
    },
    { ...task("Late", "work", "doing"), due: new Date(2030, 0, 1).getTime() },
    { ...next, body: "Prepare by tomorrow" },
    task("Unscheduled", "life"),
    task("Backlog", "work", "long"),
    { ...next, title: "Alarm", alarmTimes: [{ daysBefore: 4, time: "08:00" }] },
    { ...next, title: "Offset", reminders: [4 * 1440] },
    task("Complete", "work", "done"),
    task("Paused", "work", "hold"),
    task("Rejected", "work", "reject"),
    { ...task("Removed", "work"), deleted: now },
    { ...task("Archived", "work"), archived: now },
  ];
  const agenda = agendaInput(tasks, now);
  assert.deepEqual(
    agenda.map((x) => x.title),
    ["Undated", "Late", "Alarm", "Offset"],
  );
  assert.equal(agenda[0].description, "Prepare tomorrow");
  assert.deepEqual(agenda[3].minutesBefore, [5760]);
  assert.equal(agenda[0].minutesBefore, undefined);
  assert.doesNotMatch(JSON.stringify(agenda), /secret/);
});

test("brief budget counts local slots, never catches up or spends twice", () => {
  assert.deepEqual(
    [0, 11, 12, 17, 18, 23].map((h) =>
      briefSlot(new Date(2027, 2, 14, h).getTime()),
    ),
    [0, 0, 1, 1, 2, 2],
  );
  const a = { day: "2027-03-14", slot: 0, important: "a" };
  const b = { ...a, important: "b" },
    c = { ...b, slot: 2 };
  assert.ok(canGenerate(undefined, a));
  assert.ok(!canGenerate("manual", a));
  assert.ok(!canGenerate(undefined, c, a));
  assert.ok(!canGenerate("three", b, a));
  assert.ok(!canGenerate("three", c, b));
  assert.ok(canGenerate("three", c, a));
  assert.ok(!canGenerate("three", a, c));
  assert.ok(canGenerate("once", { ...c, day: "2027-03-15" }, c));
});
test("only an explicitly sourced risk qualifies for a third brief sentence", () => {
  const refs = [{ kind: "task" as const, id: "a" }];
  assert.deepEqual(shortBrief("NONE", refs).lines, []);
  assert.deepEqual(shortBrief("[1] A\n[44] B\n[1] C\nD", refs).lines, [
    "A",
    "B",
  ]);
  assert.deepEqual(shortBrief("[1] A\n[44] B\n[1] RISK C\nD", refs).lines, [
    "A",
    "B",
    "C",
  ]);
});
