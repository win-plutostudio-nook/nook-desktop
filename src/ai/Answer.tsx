import { memo, useRef, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import gfm from "remark-gfm";
import {
  CalendarDays,
  Check,
  Copy,
  FileText,
  HandCoins,
  Presentation,
  SquareCheckBig,
} from "lucide-react";
import { t } from "../i18n";
import type { QuickRef } from "../model";
import type { Cite, Part } from "./types";
export type Open = (kind: QuickRef["kind"], id: string) => void;
const glyphs = {
  task: SquareCheckBig,
  note: FileText,
  board: Presentation,
  schedule: CalendarDays,
  loan: HandCoins,
  date: CalendarDays,
};
export function Glyph({
  kind,
  size = 13,
}: {
  kind: QuickRef["kind"];
  size?: number;
}) {
  const Icon = glyphs[kind];
  return <Icon size={size} aria-hidden />;
}
// Links to the user's own records: nook://<kind>/<id>.
export function record(link: string) {
  const m = /^nook:\/\/(task|note|board|schedule|loan|date)\/([\w-]+)$/.exec(
    link,
  );
  return m && { kind: m[1] as QuickRef["kind"], id: m[2] };
}
export type Visit = (url: string) => void;
// Citations become numbered links titled "cite"; one number per URL within a reply.
export function compose(parts: Part[]) {
  const numbers = new Map<string, number>();
  const mark = (c: Cite) => {
    if (!numbers.has(c.url)) numbers.set(c.url, numbers.size + 1);
    return ` [${numbers.get(c.url)}](<${c.url}> "cite")`;
  };
  let out = "";
  for (const p of parts) {
    if (p.type !== "text") continue;
    let text = p.text;
    const cites = (p.cites ?? []).filter((c) => !p.text.includes(c.url));
    const placed = cites
      .filter((c) => c.at != null)
      .sort((a, b) => b.at! - a.at!);
    for (const c of placed)
      text = text.slice(0, c.at) + mark(c) + text.slice(c.at);
    const tail = [
      ...new Set(cites.filter((c) => c.at == null).map((c) => c.url)),
    ];
    // A marker after a closing code fence would reopen the block.
    const gap = tail.length && /`{3,}\s*$/.test(text) ? "\n\n" : "";
    out += text + gap + tail.map((url) => mark({ url })).join("");
  }
  return out;
}
function Code({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLPreElement>(null);
  const [copied, mark] = useState(false);
  return (
    <div className="ai-code">
      <button
        className="icon"
        aria-label={t("复制代码")}
        title={t("复制代码")}
        onClick={() => {
          void navigator.clipboard.writeText(ref.current?.innerText ?? "");
          mark(true);
          setTimeout(() => mark(false), 1400);
        }}
      >
        {copied ? <Check size={15} /> : <Copy size={15} />}
      </button>
      <pre ref={ref}>{children}</pre>
    </div>
  );
}
export const Answer = memo(function Answer({
  text,
  open,
  visit,
}: {
  text: string;
  open: Open;
  visit: Visit;
}) {
  return (
    <div className="md ai-md">
      <ReactMarkdown
        remarkPlugins={[gfm]}
        skipHtml
        urlTransform={(url) => (/^(https?:|nook:)/i.test(url) ? url : "")}
        components={{
          pre: ({ children }) => <Code>{children}</Code>,
          img: ({ alt }) => <span>{alt}</span>,
          a: ({ href = "", title, children }) => {
            const nook = record(href);
            if (nook)
              return (
                <button
                  className="ai-ref"
                  onClick={() => open(nook.kind, nook.id)}
                >
                  <Glyph kind={nook.kind} />
                  {children}
                </button>
              );
            if (!/^https?:/i.test(href)) return <span>{children}</span>;
            return (
              <a
                href={href}
                className={title === "cite" ? "ai-cite" : "md-link"}
                title={href}
                onClick={(e) => {
                  e.preventDefault();
                  visit(href);
                }}
              >
                {children}
              </a>
            );
          },
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});
