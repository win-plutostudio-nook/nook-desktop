import type { Attachment, Provider } from "../model";
import { t } from "../i18n";
import { kindOf } from "./presets";
import { fileMime, piece, textFile, type Piece } from "./providers";

export type Purpose = "rich_layout_recognition" | "user_data";
type Route = Purpose | "pdf" | "docx" | "doc" | "inline" | "text";
const MiB = 1024 * 1024;

// A custom connection to a known API still needs that API's wire format.
function service(p: Provider, model: string) {
  const kind = kindOf(p);
  if (kind !== "custom") return kind;
  const api = kindOf({ ...p, kind: undefined });
  if (api !== "custom" || p.api !== "chat") return api;
  // A proxy may expose a known model without implementing its provider's upload API.
  if (model.startsWith("deepseek-")) return "deepseek";
  if (model.startsWith("glm-")) return "glm";
  if (/^(kimi-|moonshot-)/.test(model)) return "kimi";
  return api;
}
const officialDeepSeek = (p: Provider) =>
  /^https:\/\/api\.deepseek\.com(?:\/v1)?\/*$/i.test(p.base);

function route(p: Provider, model: string, f: Attachment): Route {
  const mime = fileMime(f);
  const id = model.toLowerCase().split("/").pop()!;
  const kind = service(p, id);
  const deep = kind === "deepseek" || officialDeepSeek(p);
  const flash = id === "deepseek-flash";
  const textOnly =
    (deep && !flash) ||
    (kind === "glm" &&
      /^glm-(4|5)/.test(id) &&
      !/^glm-(?:5\.4|5\.3-flash|4[^-]*v)/.test(id)) ||
    (kind === "kimi" &&
      /^(moonshot-v1|kimi-k2(?!\.5))/.test(id) &&
      !id.includes("vision")) ||
    (kind === "openai" && /^(?:gpt-3\.5|o1-mini|o3-mini|gpt-4$)/.test(id));
  const fail = (message: string): never => {
    throw t(message, { name: f.name, model });
  };
  if (!f.size) fail("「{name}」为空");
  if (mime.startsWith("image/")) {
    if (textOnly) fail("「{name}」需要支持图片的模型，当前为 {model}");
    if (!/^image\/(png|jpeg|webp|gif)$/.test(mime))
      fail("「{name}」请转为 PNG 或 JPEG");
    if (deep && f.size > 32 * MiB) fail("「{name}」超过 32 MiB");
    return "inline";
  }
  const word =
    mime === "application/msword"
      ? "doc"
      : mime ===
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        ? "docx"
        : undefined;
  const pdf = mime === "application/pdf";
  const slides = /presentationml\.presentation$|ms-powerpoint$/.test(mime);
  const sheet = /spreadsheetml\.sheet$|ms-excel$/.test(mime);
  if (officialDeepSeek(p) && flash && p.api !== "anthropic") {
    if (pdf || word || slides) {
      if (f.size > 100 * MiB) fail("「{name}」超过 100 MiB");
      return "rich_layout_recognition";
    }
    if (sheet || /epub\+zip$|mobipocket-ebook$/.test(mime)) {
      if (f.size > 32 * MiB) fail("「{name}」超过 32 MiB");
      return "user_data";
    }
  }
  if (!textOnly && !deep && kind !== "glm" && kind !== "kimi") {
    if (
      pdf ||
      (p.api === "responses" &&
        (word ||
          slides ||
          sheet ||
          /application\/(rtf|vnd\.oasis\.opendocument\.text)$/.test(mime)))
    )
      return "inline";
  }
  if (word) return word;
  if (pdf) return "pdf";
  if (
    slides ||
    sheet ||
    /^(audio|video)\//.test(mime) ||
    /\.(?:epub|mobi|rtf|odt|zip|rar|7z|tar|gz|exe|dmg|bin)$/i.test(f.name)
  )
    fail("「{name}」无法发送给 {model}，请转为 PDF 或文本");
  return "text";
}

export function planFiles(p: Provider, model: string, files: Attachment[]) {
  const routes = new Map<string, Route>();
  let docs = 0,
    inline = 0;
  for (const file of files) {
    const r = route(p, model, file);
    if ((r === "rich_layout_recognition" || r === "user_data") && ++docs > 20)
      throw t("DeepSeek 每次最多引用 20 份文档，含历史消息");
    if (r === "inline") inline += file.size;
    routes.set(file.id, r);
  }
  if (officialDeepSeek(p) && inline >= 36 * MiB)
    throw t("图片编码后超过 48 MiB，含历史消息");
  if (service(p, model) === "openai" && inline > 50 * MiB)
    throw t("附件合计超过 50 MiB，含历史消息");
  if (p.api === "anthropic" && inline >= 24 * MiB)
    throw t("附件编码后超过 32 MiB，含历史消息");
  return routes;
}

// Validate the entire turn, including replayed attachments, before the first paid upload.
export async function prepareFiles(
  p: Provider,
  model: string,
  files: Attachment[],
  read: (id: string) => Promise<string | null | undefined>,
  upload: (purpose: Purpose, file: Attachment, data: string) => Promise<string>,
  signal: AbortSignal,
) {
  const routes = planFiles(p, model, files);
  const result: Record<string, Piece> = Object.create(null);
  const pending: { purpose: Purpose; file: Attachment; data: string }[] = [];
  for (const file of new Map(files.map((f) => [f.id, f])).values()) {
    if (signal.aborted) throw "已停止";
    const data = await read(file.id);
    if (!data) throw "附件无法读取";
    const r = routes.get(file.id)!;
    if (r === "rich_layout_recognition" || r === "user_data") {
      pending.push({ purpose: r, file, data });
    } else if (r === "pdf" || r === "doc" || r === "docx") {
      try {
        const { extract } = await import("./extract");
        const text = await extract(r, data, signal);
        if (!text.trim()) throw "empty";
        result[file.id] = textFile(file.name, text);
      } catch {
        throw t("无法从「{name}」提取文字，请检查密码或提供可复制的文字", {
          name: file.name,
        });
      }
    } else {
      const part = piece(file, data);
      if (r === "text" && part.kind !== "text")
        throw t("「{name}」无法发送给 {model}，请转为 PDF 或文本", {
          name: file.name,
          model,
        });
      result[file.id] = part;
    }
  }
  for (const { purpose, file, data } of pending) {
    if (signal.aborted) throw "已停止";
    result[file.id] = {
      kind: "uploaded",
      id: await upload(purpose, file, data),
    };
  }
  return result;
}
