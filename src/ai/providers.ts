// Wire formats for OpenAI Responses, OpenAI-compatible Chat Completions and Anthropic Messages.
// Pure functions only: no DOM or Tauri, so tests run them in Node.
import type { Attachment, Interface, Kind, Provider } from "../model";
import type { Call, Cite, Msg, Part, Tool } from "./types";
type J = any; // eslint-disable-line @typescript-eslint/no-explicit-any
export type Stop = "done" | "tools" | "pause" | "limit" | "refusal";
export interface Round {
  items: unknown[];
  calls: Call[];
  stop: Stop;
  usage?: { input: number; output: number };
  error?: string;
}
export interface Parser {
  feed(data: J): void;
  finish(): Round;
}
export type Result = { id: string; output: string; error?: boolean };
export interface Request {
  provider: Provider;
  model: string;
  effort: string;
  system: string;
  tools: Tool[];
  msgs: Msg[];
  turn: unknown[];
  // Raw inline attachments or pieces prepared for the selected model.
  files?: Record<string, string | Piece>;
}
let seq = 0;
const key = () => "p" + Date.now().toString(36) + (seq++).toString(36);
export const userText = (m: Msg) =>
  (m.context ? m.context + "\n\n" : "") +
  (m.files?.length
    ? "Attached files (in order, metadata only): " +
      JSON.stringify(
        m.files.map(({ name, type, size }) => ({ name, type, size })),
      ) +
      "\n"
    : "") +
  m.text;
export const plain = (m: Msg) =>
  m.parts
    .filter((p) => p.type === "text")
    .map((p) => p.text)
    .join("");
function parse(text: string) {
  try {
    const v = JSON.parse(text || "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return undefined;
  }
}
// An attached file as sent: readable text goes inline, anything else in the service's file format.
export type Piece =
  | { kind: "text"; text: string }
  | { kind: "uploaded"; id: string }
  | { kind: "image" | "file"; name: string; mime: string; data: string };
const guessed: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  rtf: "application/rtf",
  odt: "application/vnd.oasis.opendocument.text",
  epub: "application/epub+zip",
  mobi: "application/x-mobipocket-ebook",
};
export function fileMime(f: Attachment) {
  const ext = f.name.split(".").pop()!.toLowerCase();
  return (
    (Object.hasOwn(guessed, ext) && guessed[ext]) ||
    f.type.split(";")[0].toLowerCase() ||
    "application/octet-stream"
  );
}
export const textFile = (name: string, text: string): Piece => ({
  kind: "text",
  text: `<file name="${name.replace(/["<>]/g, "'")}">\n${text.replaceAll("</file>", "<\\/file>")}\n</file>`,
});
const utf8 = new TextDecoder("utf-8", { fatal: true });
export function fileBytes(data: string) {
  const bin = atob(data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
function readable(data: string) {
  try {
    const text = utf8.decode(fileBytes(data));
    return text.includes("\0") ? undefined : text;
  } catch {
    return undefined;
  }
}
export function piece(f: Attachment, data: string): Piece {
  const mime = fileMime(f);
  if (mime.startsWith("image/"))
    return { kind: "image", name: f.name, mime, data };
  const text = Object.values(guessed).includes(mime)
    ? undefined
    : readable(data);
  return text === undefined
    ? { kind: "file", name: f.name, mime, data }
    : textFile(f.name, text);
}
const dataUrl = (p: { mime: string; data: string }) =>
  "data:" + p.mime + ";base64," + p.data;
// One provider-neutral history, replayed natively where the same provider wrote it.
function history(
  r: Request,
  user: (text: string, files: Piece[]) => J,
  assistant: (text: string) => J,
) {
  const out: J[] = [];
  for (const m of r.msgs) {
    if (m.role === "user")
      out.push(
        user(
          userText(m),
          (m.files ?? []).map((f) => {
            const data = r.files?.[f.id];
            if (data == null) throw "附件无法读取";
            return typeof data === "string" ? piece(f, data) : data;
          }),
        ),
      );
    else if (m.native?.provider === r.provider.id && m.native.items.length)
      out.push(...m.native.items);
    else if (plain(m)) out.push(assistant(plain(m)));
  }
  return [...out, ...r.turn];
}
// Anthropic needs alternating roles; adjacent same-role turns become one.
function alternate(list: J[]) {
  const out: J[] = [];
  const blocks = (c: J) =>
    typeof c === "string" ? [{ type: "text", text: c }] : c;
  for (const m of list) {
    const last = out[out.length - 1];
    if (last && last.role === m.role)
      out[out.length - 1] = {
        role: m.role,
        content: [...blocks(last.content), ...blocks(m.content)],
      };
    else out.push(m);
  }
  return out;
}
const official = (p: Provider, host: string) => {
  try {
    return new URL(p.base).hostname === host;
  } catch {
    return false;
  }
};
function webResults(content: J) {
  if (!Array.isArray(content))
    return { error: true, text: content?.error_code || "error" };
  return {
    error: false,
    text: content
      .filter((r: J) => r?.url)
      .map((r: J) => (r.title ? r.title + " — " : "") + r.url)
      .join("\n"),
  };
}
function anthropic(): Adapter {
  return {
    path: "/v1/messages",
    body(r) {
      const p = r.provider;
      const tools: J[] = r.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.schema,
      }));
      if (p.search)
        tools.push({ type: "web_search_20260318", name: "web_search" });
      return {
        model: r.model,
        max_tokens: p.maxTokens || 32000,
        stream: true,
        system: r.system,
        messages: alternate(
          history(
            r,
            (text, files) => ({
              role: "user",
              content: files.length
                ? [
                    ...files.map((f) =>
                      f.kind === "text"
                        ? { type: "text", text: f.text }
                        : f.kind === "uploaded"
                          ? {
                              type: "document",
                              source: { type: "file", file_id: f.id },
                            }
                          : {
                              type: f.kind === "image" ? "image" : "document",
                              source: {
                                type: "base64",
                                media_type: f.mime,
                                data: f.data,
                              },
                              ...(f.kind === "file" && { title: f.name }),
                            },
                    ),
                    ...(text ? [{ type: "text", text }] : []),
                  ]
                : text,
            }),
            (text) => ({
              role: "assistant",
              content: [{ type: "text", text }],
            }),
          ),
        ),
        thinking: { type: "adaptive", display: "summarized" },
        ...(r.effort && { output_config: { effort: r.effort } }),
        ...(tools.length && { tools }),
        ...(official(p, "api.anthropic.com") && {
          cache_control: { type: "ephemeral" },
        }),
      };
    },
    parser(parts, now) {
      const blocks: J[] = [];
      const own: Part[] = [];
      const calls: Call[] = [];
      const usage = { input: 0, output: 0 };
      let stop = "";
      let error: string | undefined;
      const tool = (id: string) =>
        parts.find((p) => p.type === "tool" && p.key === id) as
          Extract<Part, { type: "tool" }> | undefined;
      return {
        feed(d) {
          if (d.type === "message_start") {
            const u = d.message?.usage || {};
            usage.input =
              (u.input_tokens || 0) +
              (u.cache_creation_input_tokens || 0) +
              (u.cache_read_input_tokens || 0);
            usage.output = u.output_tokens || 0;
          } else if (d.type === "content_block_start") {
            const b = { ...d.content_block };
            blocks[d.index] = b;
            let part: Part | undefined;
            if (b.type === "text") {
              if (b.citations == null) delete b.citations;
              b.text ??= "";
              part = { type: "text", key: key(), text: b.text, cites: [] };
            } else if (b.type === "thinking" || b.type === "redacted_thinking")
              part = {
                type: "reasoning",
                key: key(),
                text: b.thinking || "",
                start: now(),
              };
            else if (b.type === "tool_use" || b.type === "server_tool_use") {
              b._json = "";
              part = {
                type: "tool",
                key: b.id,
                name: b.name,
                args: "",
                state: "run",
                server: b.type === "server_tool_use",
              };
            } else if (b.type?.endsWith("_tool_result")) {
              const t = tool(b.tool_use_id);
              if (t) {
                const res =
                  b.type === "web_search_tool_result"
                    ? webResults(b.content)
                    : { error: !!b.content?.error_code, text: "" };
                t.state = res.error ? "error" : "done";
                t.output = res.text;
              }
            }
            own[d.index] = part!;
            if (part) parts.push(part);
          } else if (d.type === "content_block_delta") {
            const b = blocks[d.index];
            const part = own[d.index];
            const x = d.delta || {};
            if (!b) return;
            if (x.type === "text_delta") {
              b.text += x.text;
              if (part?.type === "text") part.text += x.text;
            } else if (x.type === "thinking_delta") {
              b.thinking = (b.thinking || "") + x.thinking;
              if (part?.type === "reasoning") part.text += x.thinking;
            } else if (x.type === "signature_delta") b.signature = x.signature;
            else if (x.type === "input_json_delta") {
              b._json += x.partial_json;
              if (part?.type === "tool") part.args = b._json;
            } else if (x.type === "citations_delta") {
              (b.citations ??= []).push(x.citation);
              if (part?.type === "text" && x.citation?.url)
                part.cites!.push({
                  url: x.citation.url,
                  title: x.citation.title,
                });
            }
          } else if (d.type === "content_block_stop") {
            const b = blocks[d.index];
            const part = own[d.index];
            if (!b) return;
            if ("_json" in b) {
              const args = b._json;
              delete b._json;
              b.input = parse(args) ?? {};
              if (part?.type === "tool") part.input = b.input;
              if (b.type === "tool_use")
                calls.push({ id: b.id, name: b.name, args });
            }
            if (part?.type === "reasoning") part.end = now();
          } else if (d.type === "message_delta") {
            stop = d.delta?.stop_reason || stop;
            const u = d.usage || {};
            if (u.output_tokens != null) usage.output = u.output_tokens;
            if (u.input_tokens != null)
              usage.input =
                u.input_tokens +
                (u.cache_creation_input_tokens || 0) +
                (u.cache_read_input_tokens || 0);
          } else if (d.type === "error") error = d.error?.message || "error";
        },
        finish() {
          const content = blocks.filter(Boolean);
          for (const p of own) if (p?.type === "reasoning") p.end ??= now();
          return {
            items: content.length ? [{ role: "assistant", content }] : [],
            calls,
            usage,
            error,
            stop:
              stop === "tool_use"
                ? "tools"
                : stop === "pause_turn"
                  ? "pause"
                  : stop === "max_tokens"
                    ? "limit"
                    : stop === "refusal"
                      ? "refusal"
                      : "done",
          };
        },
      };
    },
    results: (list) => [
      {
        role: "user",
        content: list.map((r) => ({
          type: "tool_result",
          tool_use_id: r.id,
          content: r.output,
          ...(r.error && { is_error: true }),
        })),
      },
    ],
    text: (text) => ({ role: "assistant", content: [{ type: "text", text }] }),
    models: "/v1/models",
  };
}
function responses(): Adapter {
  return {
    path: "/responses",
    body(r) {
      const p = r.provider;
      const tools: J[] = r.tools.map((t) => ({
        type: "function",
        name: t.name,
        description: t.description,
        parameters: t.schema,
        strict: false,
      }));
      if (p.search) tools.push({ type: "web_search" });
      return {
        model: r.model,
        instructions: r.system,
        input: history(
          r,
          (text, files) => ({
            role: "user",
            content: files.length
              ? [
                  ...files.map((f) =>
                    f.kind === "text"
                      ? { type: "input_text", text: f.text }
                      : f.kind === "image"
                        ? { type: "input_image", image_url: dataUrl(f) }
                        : f.kind === "uploaded"
                          ? { type: "input_file", file_id: f.id }
                          : {
                              type: "input_file",
                              filename: f.name,
                              file_data: dataUrl(f),
                            },
                  ),
                  ...(text ? [{ type: "input_text", text }] : []),
                ]
              : text,
          }),
          (text) => ({ role: "assistant", content: text }),
        ),
        stream: true,
        store: false,
        include: ["reasoning.encrypted_content"],
        reasoning: { summary: "auto", ...(r.effort && { effort: r.effort }) },
        ...(tools.length && { tools }),
        ...(p.maxTokens && { max_output_tokens: p.maxTokens }),
      };
    },
    parser(parts, now) {
      const items: J[] = [];
      const calls: Call[] = [];
      const byItem = new Map<string, Part>();
      let usage: Round["usage"];
      let stop: Stop = "done";
      let error: string | undefined;
      function text(id: string) {
        let p = byItem.get(id);
        if (!p) {
          p = { type: "text", key: key(), text: "", cites: [] };
          byItem.set(id, p);
          parts.push(p);
        }
        return p as Extract<Part, { type: "text" }>;
      }
      const add = (id: string, p: Part) => {
        byItem.set(id, p);
        parts.push(p);
      };
      return {
        feed(d) {
          const it = d.item || {};
          const p = byItem.get(d.item_id);
          switch (d.type) {
            case "response.output_item.added":
              if (it.type === "reasoning")
                add(it.id, {
                  type: "reasoning",
                  key: key(),
                  text: "",
                  start: now(),
                });
              else if (it.type === "function_call")
                add(it.id, {
                  type: "tool",
                  key: it.call_id || it.id,
                  name: it.name,
                  args: "",
                  state: "run",
                });
              else if (it.type === "web_search_call")
                add(it.id, {
                  type: "tool",
                  key: it.id,
                  name: "web_search",
                  args: "",
                  state: "run",
                  server: true,
                });
              break;
            case "response.reasoning_summary_part.added":
              if (p?.type === "reasoning" && p.text) p.text += "\n\n";
              break;
            case "response.reasoning_summary_text.delta":
            case "response.reasoning_text.delta":
              if (p?.type === "reasoning") p.text += d.delta;
              break;
            case "response.output_text.delta":
              text(d.item_id).text += d.delta;
              break;
            case "response.output_text.annotation.added": {
              const a = d.annotation || {};
              if (a.type === "url_citation" && a.url)
                text(d.item_id).cites!.push({
                  url: a.url,
                  title: a.title,
                  at: a.end_index,
                });
              break;
            }
            case "response.function_call_arguments.delta":
              if (p?.type === "tool") p.args += d.delta;
              break;
            case "response.output_item.done": {
              items[d.output_index ?? items.length] = it;
              const q = byItem.get(it.id);
              if (it.type === "reasoning" && q?.type === "reasoning")
                q.end = now();
              else if (it.type === "function_call") {
                calls.push({
                  id: it.call_id,
                  name: it.name,
                  args: it.arguments || "",
                });
                if (q?.type === "tool") {
                  q.args = it.arguments || "";
                  q.input = parse(q.args);
                }
              } else if (it.type === "web_search_call" && q?.type === "tool") {
                q.state = it.status === "failed" ? "error" : "done";
                q.input = it.action;
                q.args = it.action?.query
                  ? JSON.stringify({ query: it.action.query })
                  : "";
                const sources = it.action?.sources;
                if (Array.isArray(sources))
                  q.output = sources
                    .map((s: J) => s.url)
                    .filter(Boolean)
                    .join("\n");
              } else if (it.type === "message") {
                const content: J[] = it.content || [];
                const out = content.filter((c) => c.type === "output_text");
                if (out.length) {
                  const t = text(it.id);
                  t.text = out.map((c) => c.text).join("");
                  let offset = 0;
                  const cites: Cite[] = [];
                  for (const c of out) {
                    for (const a of c.annotations || [])
                      if (a.type === "url_citation" && a.url)
                        cites.push({
                          url: a.url,
                          title: a.title,
                          at: offset + a.end_index,
                        });
                    offset += c.text.length;
                  }
                  t.cites = cites;
                }
                const refusal = content.find((c) => c.type === "refusal");
                if (refusal) {
                  stop = "refusal";
                  error = refusal.refusal;
                }
              }
              break;
            }
            case "response.completed":
            case "response.incomplete": {
              const u = d.response?.usage;
              if (u)
                usage = {
                  input: u.input_tokens || 0,
                  output: u.output_tokens || 0,
                };
              if (d.type === "response.incomplete") stop = "limit";
              break;
            }
            case "response.failed":
              error = d.response?.error?.message || "failed";
              break;
            case "error":
              error = d.message || d.error?.message || "error";
              break;
          }
        },
        finish() {
          for (const p of byItem.values())
            if (p.type === "reasoning") p.end ??= now();
          return {
            items: items.filter(Boolean),
            calls,
            usage,
            error,
            stop: calls.length ? "tools" : stop,
          };
        },
      };
    },
    results: (list) =>
      list.map((r) => ({
        type: "function_call_output",
        call_id: r.id,
        output: r.output,
      })),
    text: (text) => ({ role: "assistant", content: text }),
    models: "/models",
  };
}
function inlineChatFile(
  kind: Kind,
  f: { name: string; mime: string; data: string },
) {
  if (kind === "deepseek" || kind === "glm" || kind === "kimi")
    throw "此模型不支持直接发送该文件";
  return { type: "file", file: { filename: f.name, file_data: dataUrl(f) } };
}
// DeepSeek, Kimi and GLM keep reasoning across turns and expect it back unchanged.
const replays = new Set<Kind>(["deepseek", "kimi", "glm"]);
function chat(kind: Kind): Adapter {
  return {
    path: "/chat/completions",
    body(r) {
      const p = r.provider;
      const tools = r.tools.map((t) => ({
        type: "function",
        function: {
          name: t.name,
          description: t.description,
          parameters: t.schema,
        },
      }));
      return {
        model: r.model,
        messages: [
          { role: "system", content: r.system },
          ...history(
            r,
            (text, files) => ({
              role: "user",
              content: files.length
                ? [
                    ...files.map((f) =>
                      f.kind === "text"
                        ? { type: "text", text: f.text }
                        : f.kind === "image"
                          ? {
                              type: "image_url",
                              image_url: { url: dataUrl(f) },
                            }
                          : f.kind === "uploaded"
                            ? { type: "file", file_id: f.id }
                            : inlineChatFile(kind, f),
                    ),
                    ...(text ? [{ type: "text", text }] : []),
                  ]
                : text,
            }),
            (text) => ({ role: "assistant", content: text }),
          ),
        ],
        stream: true,
        // GLM sends usage in the last chunk without it.
        ...(kind !== "glm" && { stream_options: { include_usage: true } }),
        ...(kind === "glm" && {
          thinking: { type: "enabled", clear_thinking: false },
        }),
        ...(tools.length && { tools }),
        ...(r.effort && { reasoning_effort: r.effort }),
        ...(p.maxTokens &&
          (kind === "kimi" || official(p, "api.openai.com")
            ? { max_completion_tokens: p.maxTokens }
            : { max_tokens: p.maxTokens })),
      };
    },
    parser(parts, now) {
      let content = "";
      let thought = "";
      let think: Extract<Part, { type: "reasoning" }> | undefined;
      let say: Extract<Part, { type: "text" }> | undefined;
      const slots: { id: string; name: string; args: string; part: Part }[] =
        [];
      let finish = "";
      let usage: Round["usage"];
      let error: string | undefined;
      return {
        feed(d) {
          if (d.error) error = d.error.message || String(d.error);
          if (d.usage)
            usage = {
              input: d.usage.prompt_tokens || 0,
              output: d.usage.completion_tokens || 0,
            };
          const c = d.choices?.[0];
          if (!c) return;
          const x = c.delta || {};
          const r = x.reasoning_content ?? x.reasoning;
          if (typeof r === "string" && r) {
            if (!think) {
              think = { type: "reasoning", key: key(), text: "", start: now() };
              parts.push(think);
            }
            think.text += r;
            thought += r;
          }
          if (typeof x.content === "string" && x.content) {
            if (think) think.end ??= now();
            if (!say) {
              say = { type: "text", key: key(), text: "" };
              parts.push(say);
            }
            say.text += x.content;
            content += x.content;
          }
          for (const tc of x.tool_calls || []) {
            const i = tc.index ?? slots.length;
            if (!slots[i]) {
              const part: Part = {
                type: "tool",
                key: key(),
                name: "",
                args: "",
                state: "run",
              };
              slots[i] = { id: "", name: "", args: "", part };
              parts.push(part);
            }
            const s = slots[i];
            if (tc.id) s.id = tc.id;
            if (tc.function?.name) s.name = s.name || tc.function.name;
            s.args += tc.function?.arguments || "";
            if (s.part.type === "tool") {
              s.part.name = s.name;
              s.part.args = s.args;
            }
          }
          if (c.finish_reason) finish = c.finish_reason;
        },
        finish() {
          if (think) think.end ??= now();
          const calls = slots.filter(Boolean).map((s, i) => {
            const id = s.id || "call_" + i + "_" + key();
            if (s.part.type === "tool") {
              s.part.key = id;
              s.part.input = parse(s.args);
            }
            return { id, name: s.name, args: s.args };
          });
          const item: J = { role: "assistant", content: content || null };
          if (calls.length) {
            item.tool_calls = calls.map((c) => ({
              id: c.id,
              type: "function",
              function: { name: c.name, arguments: c.args || "{}" },
            }));
          }
          if (thought && (calls.length || replays.has(kind)))
            item.reasoning_content = thought;
          return {
            items: content || calls.length ? [item] : [],
            calls,
            usage,
            error,
            stop: calls.length
              ? "tools"
              : finish === "length"
                ? "limit"
                : "done",
          };
        },
      };
    },
    results: (list) =>
      list.map((r) => ({
        role: "tool",
        tool_call_id: r.id,
        content: r.output,
      })),
    text: (text) => ({ role: "assistant", content: text }),
    models: "/models",
  };
}
export interface Adapter {
  path: string;
  models: string;
  body(r: Request): unknown;
  parser(parts: Part[], now: () => number): Parser;
  results(list: Result[]): unknown[];
  text(text: string): unknown;
}
export const adapter = (api: Interface, kind: Kind = "custom"): Adapter =>
  api === "anthropic" ? anthropic() : api === "chat" ? chat(kind) : responses();
export const modelIds = (body: J): string[] =>
  Array.isArray(body?.data)
    ? body.data
        .map((m: J) => m?.id)
        .filter((id: unknown) => typeof id === "string")
    : [];
// Server-sent events: "data:" lines, blank line between events, "[DONE]" ends OpenAI streams.
export function sse(onData: (data: J) => void) {
  let buf = "";
  let data: string[] = [];
  const flush = () => {
    if (!data.length) return;
    const text = data.join("\n");
    data = [];
    if (text === "[DONE]") return;
    try {
      onData(JSON.parse(text));
    } catch {
      /* keep-alive or non-JSON comment */
    }
  };
  return {
    push(chunk: string) {
      buf += chunk;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).replace(/\r$/, "");
        buf = buf.slice(i + 1);
        if (!line) flush();
        else if (line.startsWith("data:"))
          data.push(line.slice(5).replace(/^ /, ""));
      }
    },
    end() {
      if (buf.startsWith("data:")) data.push(buf.slice(5).replace(/^ /, ""));
      buf = "";
      flush();
    },
  };
}
// Error bodies: {"error":{"message":…}} from all three, sometimes an array or plain text.
export function reason(e: unknown) {
  const s =
    typeof e === "string" ? e : e instanceof Error ? e.message : String(e);
  const m = /^HTTP (\d{3})\s*([\s\S]*)$/.exec(s);
  if (!m) return s;
  let detail = m[2];
  try {
    const j = JSON.parse(detail);
    const o = Array.isArray(j) ? j[0] : j;
    detail = o?.error?.message || o?.message || o?.detail || detail;
  } catch {
    /* plain text */
  }
  return ("HTTP " + m[1] + " " + String(detail)).trim().slice(0, 400);
}
