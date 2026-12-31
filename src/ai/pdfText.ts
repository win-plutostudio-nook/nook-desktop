import {
  getDocument,
  GlobalWorkerOptions,
} from "pdfjs-dist/legacy/build/pdf.mjs";
import worker from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";

GlobalWorkerOptions.workerSrc = worker;
export async function pdfText(bytes: Uint8Array, signal: AbortSignal) {
  if (signal.aborted) throw "已停止";
  const task = getDocument({
    data: bytes,
    useWasm: false,
    disableFontFace: true,
    useWorkerFetch: false,
    verbosity: 0,
  });
  const cancel = () => void task.destroy().catch(() => {});
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const pdf = await task.promise;
    const pages: string[] = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      if (signal.aborted) throw "已停止";
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      const text = content.items
        .map((item) =>
          "str" in item ? item.str + (item.hasEOL ? "\n" : "") : "",
        )
        .join("")
        .trim();
      pages.push(text);
      page.cleanup();
    }
    return pages.join("\n\n").trim();
  } finally {
    signal.removeEventListener("abort", cancel);
    await task.destroy();
  }
}
