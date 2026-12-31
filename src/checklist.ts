import ReactMarkdown, { type Components } from "react-markdown";
import gfm from "remark-gfm";
import type { ReactElement } from "react";
import type { Data, Note } from "./model";

/**
 * Checklists live in a note's Markdown. Rows are found by the parser that
 * renders them, so code blocks, escapes and nesting always agree with the page.
 */
export type Place = "daily" | "task" | "schedule";
export type Check = {
  /** Offsets in the body: the row, the character in its brackets, its end. */
  at: number;
  mark: number;
  end: number;
  /** End of the row's own words, where the note of a move is kept. */
  tail: number;
  done: boolean;
  text: string;
  /** Anything nested below the words, without its indent. */
  body: string;
  inside: Check[];
  moved?: { kind: Place; id: string; from: number; to: number };
};
export type List = { at: number; end: number; next: string };
type Tree = {
  type: string;
  value?: string;
  alt?: string | null;
  checked?: boolean | null;
  ordered?: boolean | null;
  children?: Tree[];
  position?: { start: { offset?: number }; end: { offset?: number } };
};

// A moved row keeps its words in the note, followed by where they went.
const trail = /^<!--nook:(daily|task|schedule):([\w-]+)-->$/;
const trails = /[ \t]*<!--nook:(?:daily|task|schedule):[\w-]+-->/g;
const start = (n: Tree) => n.position!.start.offset!;
const finish = (n: Tree) => n.position!.end.offset!;

function words(n: Tree): string {
  if (n.type === "html") return "";
  if (n.type === "break") return " ";
  return n.value ?? n.alt ?? (n.children ?? []).map(words).join("");
}

export function parse(body: string, components?: Components) {
  let root: Tree = { type: "root", children: [] };
  const view: ReactElement = ReactMarkdown({
    children: body,
    skipHtml: true,
    components,
    remarkPlugins: [
      gfm,
      () => (tree) => {
        root = tree as Tree;
      },
    ],
  });
  /** Outermost rows, in order. */
  const rows: Check[] = [];
  const lists: List[] = [];
  const known = new Map<number, Check>();
  const ordered: Tree[] = [];
  function visit(n: Tree, into: Check[]) {
    let target = into;
    if (n.type === "list" && n.ordered) ordered.push(n);
    if (n.type === "listItem" && typeof n.checked === "boolean") {
      const at = start(n);
      const box = /^(?:[-*+]|\d{1,9}[.)])\s+\[[\s\S]\]/.exec(body.slice(at));
      const first = n.children?.[0];
      if (box && first?.type === "paragraph") {
        const row: Check = {
          at,
          mark: at + box[0].length - 2,
          end: finish(n),
          tail: finish(first),
          done: n.checked,
          text: words(first).replace(/\s+/g, " ").trim(),
          body: dedent(body.slice(finish(first), finish(n))),
          inside: [],
        };
        for (const child of first.children ?? []) {
          const to = child.type === "html" && trail.exec(child.value!.trim());
          if (to)
            row.moved = {
              kind: to[1] as Place,
              id: to[2],
              from: start(child),
              to: finish(child),
            };
        }
        into.push(row);
        known.set(at, row);
        target = row.inside;
      }
    }
    for (const child of n.children ?? []) visit(child, target);
  }
  visit(root, rows);
  for (const n of root.children ?? []) {
    if (n.type !== "list" || !n.children!.some((c) => known.has(start(c))))
      continue;
    const last = n.children!.at(-1)!;
    const at = start(last);
    const line = body.lastIndexOf("\n", at - 1) + 1;
    const bullet = /^(?:[-*+]|(\d{1,9})([.)]))/.exec(body.slice(at))!;
    lists.push({
      at: start(n),
      end: finish(last),
      next:
        body.slice(line, at) +
        (bullet[1] ? +bullet[1] + 1 + bullet[2] : bullet[0]) +
        " [ ] ",
    });
  }
  return { view, rows, lists, known, ordered, root };
}
export type Parsed = ReturnType<typeof parse>;

function dedent(text: string) {
  const lines = text
    .replace(trails, "")
    .replace(/^\s*\n/, "")
    .split(/\r?\n/);
  const pad = Math.min(
    ...lines.filter((l) => l.trim()).map((l) => /^\s*/.exec(l)![0].length),
  );
  return lines
    .map((l) => l.slice(Math.min(pad, l.length)))
    .join("\n")
    .trimEnd();
}
const every = (rows: Check[]): Check[] =>
  rows.flatMap((r) => [r, ...every(r.inside)]);

export const toggle = (body: string, { mark, done }: Check) =>
  body.slice(0, mark) + (done ? " " : "x") + body.slice(mark + 1);

/** Plain words as Markdown that reads back the same. Addresses stay whole. */
export function escape(text: string) {
  const often = (c: string) => text.split(c).length > 2;
  return text
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .map((word) =>
      /^(?:https?:\/\/|www\.)/i.test(word)
        ? word
        : word
            .replace(/[\\`[<]/g, "\\$&")
            .replace(/&(?=#?\w+;)/g, "\\&")
            .replace(/[*~]/g, (c) => (often(c) ? "\\" + c : c))
            .replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, "\\_"),
    )
    .join(" ");
}

/** Adds rows to the list starting at `at`, else the last one, else a new one. */
export function add(body: string, texts: string[], at?: number) {
  const { lists, rows, root } = parse(body);
  const list = lists.find((l) => l.at === at) ?? lists.at(-1);
  if (list) {
    let { next } = list;
    let out = "";
    for (const text of texts) {
      out += "\n" + next + text;
      next = next.replace(/\d+/, (n) => String(+n + 1));
    }
    return body.slice(0, list.end) + out + body.slice(list.end);
  }
  // Another bullet keeps a plain list above separate from this one.
  const last = root.children?.at(-1);
  const bullet =
    last?.type === "list" && body[start(last)] === "-" ? "* [ ] " : "- [ ] ";
  const lines = texts.map((text) => bullet + text).join("\n");
  if (!body.trim()) return lines;
  const below = body.trimEnd() + "\n\n" + lines;
  // An unclosed code block or comment would swallow rows added after it.
  return parse(below).rows.length === rows.length + texts.length
    ? below
    : lines + "\n\n" + body;
}

/** Removes whole rows, keeping numbered lists in step. */
export function remove(body: string, gone: Check[]) {
  if (!gone.length) return body;
  const cut = new Set(gone.map((r) => r.at));
  const edits = gone
    .filter((r) => !gone.some((o) => o !== r && o.at <= r.at && o.end >= r.end))
    .map((r) => {
      const line = body.lastIndexOf("\n", r.at - 1) + 1;
      const own = !body.slice(line, r.at).trim();
      const eol = body.indexOf("\n", r.end);
      let to = own ? (eol < 0 ? body.length : eol + 1) : r.end;
      const from = own ? line : r.at;
      // Don't leave the blank lines on both sides of it.
      if (own && /(?:^|\n)[ \t]*\r?\n$/.test(body.slice(0, from) || "\n"))
        to += /^(?:[ \t]*\r?\n)*/.exec(body.slice(to))![0].length;
      return { from, to, text: "" };
    });
  for (const list of parse(body).ordered) {
    const items = list.children!;
    if (!items.some((i) => cut.has(start(i)))) continue;
    let n = parseInt(body.slice(start(items[0])), 10);
    for (const item of items) {
      const at = start(item);
      if (edits.some((e) => !e.text && e.from <= at && e.to > at)) continue;
      const old = /^\d+/.exec(body.slice(at))![0];
      edits.push({ from: at, to: at + old.length, text: String(n++) });
    }
  }
  return edits
    .sort((a, b) => b.from - a.from)
    .reduce((s, e) => s.slice(0, e.from) + e.text + s.slice(e.to), body)
    .replace(/\n+$/, "");
}

const settled = (r: Check): boolean =>
  r.done && !r.moved && r.inside.every(settled);
/** Checked rows, except those still holding something open. */
export const finished = (rows: Check[]) =>
  every(rows.filter((r) => !r.moved)).filter(settled);

export function hide(body: string, row: Check, kind: Place, id: string) {
  const next =
    body.slice(0, row.tail) +
    ` <!--nook:${kind}:${id}-->` +
    body.slice(row.tail);
  return parse(next).known.get(row.at)?.moved?.id === id ? next : undefined;
}
export function unhide(body: string, row: Check) {
  const { from, to } = row.moved!;
  // Back in the list it's something to do again.
  const next = body.slice(0, from).trimEnd() + body.slice(to);
  return next.slice(0, row.mark) + " " + next.slice(row.mark + 1);
}
/** Outermost rows that went elsewhere. */
export const moved = (rows: Check[]): Check[] =>
  rows.flatMap((r) => (r.moved ? [r] : moved(r.inside)));

/** One line for places without room for what's nested. */
export function brief(row: Check): string {
  const inner = row.inside.filter((r) => !r.done && !r.moved).map(brief);
  return inner.length ? row.text + " (" + inner.join(", ") + ")" : row.text;
}

/** What's nested below a row, without what already moved on. */
export const detail = (row: Check) =>
  remove(row.body, moved(parse(row.body).rows)).replace(trails, "");

/** The record a moved row became, while it's still waiting to be done. */
export function waiting(
  d: Data,
  { kind, id }: { kind: Place; id: string },
  noteId: string,
) {
  // A Markdown comment alone cannot authorize trashing an unrelated record.
  if (kind === "daily")
    return d.daily.find(
      (i) =>
        i.id === id &&
        i.fromNote === noteId &&
        !i.deleted &&
        !i.done &&
        !i.converted &&
        !i.forwarded,
    );
  if (kind === "task")
    return d.tasks.find(
      (t) =>
        t.id === id &&
        t.noteIds?.includes(noteId) &&
        !t.deleted &&
        !t.archived &&
        t.stage !== "done",
    );
  return d.schedule.find(
    (s) =>
      s.id === id &&
      s.kind === "reminder" &&
      s.noteIds?.includes(noteId) &&
      !s.deleted &&
      !s.completed,
  );
}

const shown = new WeakMap<Note, Note>();
/** A note as its page shows it, without the rows that moved away. */
export function visible(n: Note): Note {
  if (!n.body.includes("<!--nook:")) return n;
  let found = shown.get(n);
  if (!found) {
    const body = remove(n.body, moved(parse(n.body).rows)).replace(trails, "");
    shown.set(n, (found = { ...n, body }));
  }
  return found;
}
/** Everything a note holds, for searching. */
export const plain = (body: string) =>
  body.includes("<!--nook:") ? body.replace(trails, "") : body;

/** Puts a daily item on a note, or back where it came from. */
export function receive(n: Note, id: string, title: string) {
  const from = moved(parse(n.body).rows).find((r) => r.moved!.id === id);
  n.body =
    from && brief(from) === title
      ? unhide(n.body, from)
      : add(n.body, [escape(title)]);
  n.updated = Date.now();
}
const open = /^\s*(?:[-*+]|\d{1,9}[.)])\s+\[ \]\s+\S/;
/** A quick count of what's left on a note, without parsing it. */
export const remaining = (n: Note) =>
  visible(n)
    .body.split("\n")
    .filter((l) => open.test(l)).length;
