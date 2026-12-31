import { fileBytes } from "./providers";
// Loaded only when the selected model needs locally extracted text.
export async function extract(
  format: "doc" | "docx" | "pdf",
  data: string,
  signal: AbortSignal,
) {
  if (signal.aborted) throw "已停止";
  const bytes = fileBytes(data);
  if (format === "pdf") {
    const { pdfText } = await import("./pdfText");
    return pdfText(bytes, signal);
  }
  const word =
    format === "doc"
      ? await import("@mdgate/doc")
      : await import("@mdgate/docx");
  return (await word.toMarkdown(bytes)).trim();
}
