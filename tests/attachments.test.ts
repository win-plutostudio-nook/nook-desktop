import test from "node:test";
import assert from "node:assert/strict";
import type { Attachment, Provider } from "../src/model";
import { adapter } from "../src/ai/providers";
import { fresh } from "../src/ai/presets";
import { planFiles, prepareFiles } from "../src/ai/attachments";
import {
  uploadDocument,
  forgetUploads,
  invalidateMissing,
} from "../src/ai/uploads";

const file = (name: string, type = "", size = 12): Attachment => ({
  id: name,
  name,
  type,
  size,
});
const pdf = file("test.PDF", "application/octet-stream");
const word = file("合同.docx");
const image = file("shot.jpg");
// Single zipped word/document.xml with one paragraph.
const docx =
  "UEsDBBQAAAAIADe2nV3a1AsPfQAAAJsAAAARAAAAd29yZC9kb2N1bWVudC54bWyzKbdKyU8uzU3NK1GoyM3JK7Yqt1XKKCkpsNLXL07OSM1NLNbLL0jNA8ql5RflJpYAuUXp+uX5RSkFRfnJqcXFmXnpuTn6RgYGZvq5iZl5SnY25VZJ+SmVILoARBSBiBK7JzvWPpvWrmBiZKMP4oLIIjBZACYhWvQRzrEDAFBLAQIUAxQAAAAIADe2nV3a1AsPfQAAAJsAAAARAAAAAAAAAAAAAACAAQAAAAB3b3JkL2RvY3VtZW50LnhtbFBLBQYAAAAAAQABAD8AAACsAAAAAAA=";
const signal = new AbortController().signal;
const data = async (id: string) =>
  id === word.id ? docx : id === image.id ? "AQID" : "JVBERi0xLjc=";

async function body(p: Provider, attachments: Attachment[]) {
  const uploads: string[] = [];
  const files = await prepareFiles(
    p,
    p.model,
    attachments,
    data,
    async (purpose, file) => {
      uploads.push(purpose);
      return "file-api-" + file.name;
    },
    signal,
  );
  const req = adapter(p.api, p.kind).body({
    provider: p,
    model: p.model,
    effort: "",
    system: "test",
    tools: [],
    msgs: [
      {
        id: "test",
        text: "read",
        at: 0,
        role: "user",
        parts: [],
        files: attachments,
      },
    ],
    turn: [],
    files,
  });
  return { json: JSON.stringify(req), uploads };
}

test("DeepSeek switches between parsed documents, spreadsheets, images and local Word text", async () => {
  const p = fresh("deepseek");
  const { json, uploads } = await body(p, [
    pdf,
    word,
    file("book.xlsx"),
    image,
  ]);
  assert.deepEqual(uploads, [
    "rich_layout_recognition",
    "rich_layout_recognition",
    "user_data",
  ]);
  assert.deepEqual(JSON.parse(json).messages[1].content.slice(0, 4), [
    { type: "file", file_id: "file-api-test.PDF" },
    { type: "file", file_id: "file-api-合同.docx" },
    { type: "file", file_id: "file-api-book.xlsx" },
    { type: "image_url", image_url: { url: "data:image/jpeg;base64,AQID" } },
  ]);
  assert.doesNotMatch(json, /file_data|;base64,JVBER/);
  const pro = await body({ ...p, model: "deepseek-v4-pro" }, [word]);
  assert.deepEqual(pro.uploads, []);
  assert.match(pro.json, /中文 42/);
  assert.doesNotMatch(pro.json, /base64/);
  const proxy = { ...fresh("custom"), base: "https://proxy.test/v1" };
  assert.equal(
    planFiles(proxy, "deepseek-ai/deepseek-flash", [pdf]).get(pdf.id),
    "pdf",
  );
  assert.throws(() => planFiles(proxy, "deepseek-v4-pro", [image]), /shot.jpg/);
  assert.throws(
    () =>
      planFiles(
        p,
        p.model,
        Array(2).fill(file("big.jpg", "", 20 * 1024 * 1024)),
      ),
    /48 MiB/,
  );
  assert.throws(() => planFiles(p, "deepseek-v4-pro", [image]), /shot.jpg/);
  assert.equal(
    planFiles({ ...p, kind: "custom" }, p.model, [pdf]).get(pdf.id),
    "rich_layout_recognition",
  );
  assert.equal(
    planFiles({ ...p, base: "https://proxy.test" }, p.model, [pdf]).get(pdf.id),
    "pdf",
  );
});

test("OpenAI Responses uses inline documents, Claude receives PDF and extracted Word, Kimi and GLM receive text", async () => {
  const openai = await body(fresh("openai"), [pdf, word]);
  assert.deepEqual(JSON.parse(openai.json).input[0].content.slice(0, 2), [
    {
      type: "input_file",
      filename: pdf.name,
      file_data: "data:application/pdf;base64,JVBERi0xLjc=",
    },
    {
      type: "input_file",
      filename: word.name,
      file_data:
        "data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64," +
        docx,
    },
  ]);
  const claude = await body(fresh("anthropic"), [pdf, word]);
  assert.match(claude.json, /application\/pdf/);
  assert.match(claude.json, /中文 42/);
  assert.doesNotMatch(claude.json, /wordprocessingml/);
  for (const k of ["kimi", "glm"] as const) {
    const p = fresh(k);
    const result = await body(p, [word, image]);
    assert.match(result.json, /中文 42/);
    assert.match(result.json, /image_url/);
    assert.doesNotMatch(result.json, /file_data|file_id/);
    assert.equal(planFiles(p, p.model, [pdf]).get(pdf.id), "pdf");
  }
  const glm = fresh("glm");
  for (const name of ["glm-5.2", "glm-5.3"])
    assert.throws(() => planFiles(glm, name, [image]), /shot.jpg/);
  assert.doesNotThrow(() => planFiles(glm, "glm-5.3-flash", [image]));
});

test("preflight validates everything before uploading and does not silently drop missing files", async () => {
  const p = fresh("deepseek");
  let posts = 0;
  const send = (files: Attachment[], abort = signal) =>
    prepareFiles(
      p,
      p.model,
      files,
      async (id) => (id === "gone" ? null : id === "blob" ? "AAAB" : data(id)),
      async () => {
        posts++;
        return "file-api-1";
      },
      abort,
    );
  await assert.rejects(send([word, file("gone")]), /附件无法读取/);
  await assert.rejects(send([word, file("blob")]), /无法发送/);
  await assert.rejects(send([word, file("empty.pdf", "", 0)]), /为空/);
  await assert.rejects(send(Array(21).fill(pdf)), /20/);
  await assert.rejects(
    send([file("big.pdf", "", 101 * 1024 * 1024)]),
    /100 MiB/,
  );
  await assert.rejects(send([word], AbortSignal.abort()), /已停止/);
  assert.equal(posts, 0);
});

test("file ids expire, are scoped to service, purpose and contents, and are forgotten on key rotation or remote removal", async () => {
  const memory = new Map<string, string>();
  const old = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => memory.get(key),
      setItem: (key: string, value: string) => memory.set(key, value),
      removeItem: (key: string) => memory.delete(key),
    },
  });
  try {
    const p = fresh("deepseek");
    let count = 0;
    const post = async (_: unknown, chunk: (s: string) => void) =>
      chunk(JSON.stringify({ id: "file-api-" + ++count }));
    const upload = (provider = p, data = docx) =>
      uploadDocument(
        provider,
        "rich_layout_recognition",
        word.name,
        data,
        signal,
        post,
      );
    assert.equal(await upload(), "file-api-1");
    assert.equal(await upload(), "file-api-1");
    assert.doesNotMatch([...memory.values()].join(""), /合同|UEsDBBQ/);
    assert.equal(await upload({ ...p, id: "other" }), "file-api-2");
    assert.equal(await upload(p, "YQ=="), "file-api-3");
    assert.equal(
      await uploadDocument(p, "user_data", "sheet.xlsx", docx, signal, post),
      "file-api-4",
    );
    assert.equal(
      invalidateMissing(
        p.id,
        { a: { kind: "uploaded", id: "file-api-1" } },
        "HTTP 400 file-api-1 not found",
      ),
      true,
    );
    assert.equal(await upload(), "file-api-5");
    forgetUploads(p.id);
    assert.equal(await upload(), "file-api-6");
    const expired = async (_: unknown, chunk: (s: string) => void) =>
      chunk('{"id":"file-api-expired","expires_at":1}');
    assert.equal(
      await uploadDocument(
        p,
        "rich_layout_recognition",
        "file.pdf",
        "YQ==",
        signal,
        expired,
      ),
      "file-api-expired",
    );
    assert.equal(await upload(p, "YQ=="), "file-api-7");
    assert.equal(count, 7);
  } finally {
    if (old) Object.defineProperty(globalThis, "localStorage", old);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});
