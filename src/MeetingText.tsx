import { useEffect, useRef, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import gfm from "remark-gfm";
import { inert } from "./Markdown";
import { clock } from "./MeetingBits";

const cited = /\[(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\](?![(:])/g;
/** Minutes and answers: times in brackets lead back to what was said. */
export function Cited({
  body,
  jump,
  needle,
}: {
  body: string;
  jump: (at: number) => void;
  needle?: string;
}) {
  const go = useRef(jump);
  go.current = jump;
  // A stable component type keeps buttons in place while text streams in.
  const [components] = useState(() => ({
    ...inert,
    a: ({ href = "", children }: { href?: string; children?: ReactNode }) =>
      /^#t=\d+$/.test(href) ? (
        <button
          className="mt-cite"
          onClick={() => go.current(+href.slice(3) * 1000)}
        >
          {children}
        </button>
      ) : (
        <span className="md-link" title={href}>
          {children}
        </span>
      ),
  }));
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // The first match comes into view; React owns the text, so nothing is wrapped.
    if (!needle || !root.current) return;
    const walk = document.createTreeWalker(root.current, NodeFilter.SHOW_TEXT);
    while (walk.nextNode())
      if (walk.currentNode.textContent!.toLowerCase().includes(needle)) {
        walk.currentNode.parentElement!.scrollIntoView({ block: "center" });
        return;
      }
  }, [needle, body]);
  return (
    <div className="md mt-md" ref={root}>
      <ReactMarkdown remarkPlugins={[gfm]} skipHtml components={components}>
        {body.replace(cited, (_, h, m, s) => {
          const at = +(h ?? 0) * 3600 + +m * 60 + +s;
          return `[${clock(at * 1000)}](#t=${at})`;
        })}
      </ReactMarkdown>
    </div>
  );
}
