import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUp,
  Check,
  ChevronRight,
  Copy,
  File as FileIcon,
  FileText,
  FolderOpen,
  Globe,
  Paperclip,
  PenLine,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Square,
  SquareCheckBig,
  X,
} from "lucide-react";
import { t, pick as label } from "../i18n";
import { Preview } from "./Preview";
import {
  localDay,
  monthDay,
  pending as unfinished,
  type Attachment,
  type Data,
  type Module,
  type Provider,
  type QuickRef,
} from "../model";
import { allowed, quickContext } from "../access";
import { visible } from "../checklist";
import { currentSlot } from "../planner";
import { base64 } from "../storage";
import { dropFiles } from "../drop";
import {
  Answer,
  compose,
  Glyph,
  record,
  type Open,
  type Visit,
} from "./Answer";
import {
  waitingFor,
  queued,
  resume,
  removeQueued,
  retry,
  send,
  type Env,
} from "./run";
import { notify, busy, fileData, stage, unstage, useStore } from "./store";
import { effortsOf } from "./presets";
import { planFiles } from "./attachments";
import { type Chat, type Msg, type Part, type Pick, type Ref } from "./types";
const PICK = "nook-ai-pick";
export function usePick(providers: Provider[]) {
  const [pick, set] = useState<Pick>(() => {
    try {
      return JSON.parse(localStorage.getItem(PICK) || "");
    } catch {
      return { provider: "", model: "", effort: "" };
    }
  });
  const p = providers.find((x) => x.id === pick.provider) ?? providers[0];
  const chosen: Pick = !p
    ? { provider: "", model: "", effort: "" }
    : pick.provider === p.id && !p.serverRevision
      ? pick
      : {
          provider: p.id,
          model: p.model || p.models[0] || "",
          effort: p.effort,
        };
  // An effort the service does not accept falls back to its default.
  const valid =
    p && !effortsOf(p).includes(chosen.effort)
      ? { ...chosen, effort: "" }
      : chosen;
  const change = (next: Pick) => {
    localStorage.setItem(PICK, JSON.stringify(next));
    set(next);
  };
  return [valid, change] as const;
}
const short = (n: number) =>
  n >= 1e6
    ? (n / 1e6).toFixed(1) + "M"
    : n >= 1e3
      ? (n / 1e3).toFixed(1) + "k"
      : String(n);
function Reasoning({ part }: { part: Extract<Part, { type: "reasoning" }> }) {
  const [, tick] = useState(0);
  const live = part.end == null;
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [live]);
  const seconds = Math.max(
    1,
    Math.round(((part.end ?? Date.now()) - part.start) / 1000),
  );
  const label = live ? t("思考中") : t("思考了 {n} 秒", { n: seconds });
  if (!part.text.trim())
    return (
      <div className={"ai-think" + (live ? " live" : "")}>
        <Sparkles size={14} />
        <span>{label}</span>
      </div>
    );
  return (
    <details className={"ai-think" + (live ? " live" : "")}>
      <summary>
        <Sparkles size={14} />
        <span>{label}</span>
        <ChevronRight size={14} className="ai-chev" />
      </summary>
      <div className="ai-think-body">{part.text}</div>
    </details>
  );
}
// Dots only while nothing else on screen shows progress.
function waiting(parts: Part[]) {
  const last = parts[parts.length - 1];
  if (parts.some((p) => p.type === "tool" && p.state === "ask")) return false;
  if (last?.type === "text") return !last.text;
  if (last?.type === "reasoning") return last.end != null;
  if (last?.type === "tool") return last.state !== "run";
  return true;
}
const toolNames: Record<string, string> = {
  search_nook: "搜索 Nook",
  web_search: "联网搜索",
  create_task: "新建任务",
  create_note: "新建随记",
  get_nook: "读取详情",
  list_attachments: "查看附件",
  mutate_nook: "更改记录",
};
const toolName = (name: string) =>
  (
    ({
      get_current_time: label("查看时间", "Check the time"),
      get_calendar_availability: label("查找空闲时间", "Find free time"),
      search_meetings: label("搜索会议", "Search meetings"),
      get_meeting: label("读取会议", "Read a meeting"),
      get_workspace_summary: label("查看概况", "Look over Nook"),
    }) as Record<string, string>
  )[name] ?? t(toolNames[name] ?? name);
function ToolCard({
  part,
  open,
}: {
  part: Extract<Part, { type: "tool" }>;
  open: Open;
}) {
  const input = (part.input ?? {}) as Record<string, unknown>;
  const glyph =
    part.name === "web_search" ? (
      <Globe size={14} />
    ) : part.name === "search_nook" ? (
      <Search size={14} />
    ) : part.name === "create_task" ? (
      <SquareCheckBig size={14} />
    ) : part.name === "create_note" ? (
      <FileText size={14} />
    ) : (
      <Sparkles size={14} />
    );
  const subject = String(
    input.query ?? input.title ?? String(input.body ?? "").split("\n")[0] ?? "",
  );
  if (part.grouped) return null;
  if (
    part.state === "ask" &&
    part.preview &&
    part.decisionKey &&
    waitingFor(part.decisionKey)
  )
    return <Preview plan={part.preview} token={part.decisionKey} />;
  let link: string | undefined;
  try {
    link =
      part.state === "done" ? JSON.parse(part.output || "{}").link : undefined;
  } catch {
    /* search results are arrays */
  }
  const m = link ? record(link) : null;
  return (
    <details className="ai-tool" data-state={part.state}>
      <summary>
        {glyph}
        <span className="ai-tool-name">{toolName(part.name)}</span>
        <span className="ai-tool-subject">
          {part.receipt
            ? label("已应用", "Applied") +
              " " +
              part.receipt.selected +
              " / " +
              part.receipt.total
            : subject}
        </span>
        {m && (
          <button
            className="ai-ref"
            onClick={(e) => {
              e.preventDefault();
              open(m.kind, m.id);
            }}
          >
            {t("打开")}
          </button>
        )}
        <i className="ai-state" aria-label={t(stateNames[part.state])} />
      </summary>
      <pre>
        {part.args}
        {part.output ? "\n\n" + part.output : ""}
      </pre>
    </details>
  );
}
const stateNames = {
  run: "进行中",
  ask: "待确认",
  done: "完成",
  error: "失败",
  no: "已取消",
};
function Chip({ file, remove }: { file: Attachment; remove?: () => void }) {
  const [src, set] = useState<string>();
  const image = file.type.startsWith("image/");
  useEffect(() => {
    if (!image) return;
    let live = true;
    void fileData(file.id).then(
      (d) => live && d != null && set("data:" + file.type + ";base64," + d),
    );
    return () => {
      live = false;
    };
  }, [file.id]);
  return (
    <span className={"ai-file" + (src ? " image" : "")} title={file.name}>
      {src ? (
        <img src={src} alt={file.name} />
      ) : (
        <>
          <FileIcon size={13} />
          <span>{file.name}</span>
        </>
      )}
      {remove && (
        <button aria-label={t("移除")} onClick={remove}>
          <X size={12} />
        </button>
      )}
    </span>
  );
}
function Turn({
  msg,
  last,
  live,
  open,
  visit,
  edit,
  redo,
}: {
  msg: Msg;
  last: boolean;
  live: boolean;
  open: Open;
  visit: Visit;
  edit?: () => void;
  redo?: () => void;
}) {
  const [copied, mark] = useState(false);
  const copy = (text: string) => {
    void navigator.clipboard.writeText(text);
    mark(true);
    setTimeout(() => mark(false), 1400);
  };
  if (msg.role === "user")
    return (
      <div className="ai-user">
        {!!msg.refs?.length && (
          <div className="ai-refs">
            {msg.refs.map((r) => (
              <button
                key={r.id}
                className="ai-ref"
                onClick={() => open(r.kind, r.id)}
              >
                <Glyph kind={r.kind} />
                {r.title}
              </button>
            ))}
          </div>
        )}
        {!!msg.files?.length && (
          <div className="ai-refs">
            {msg.files.map((f) => (
              <Chip key={f.id} file={f} />
            ))}
          </div>
        )}
        {msg.text && <div className="ai-bubble">{msg.text}</div>}
        <div className="ai-acts">
          <button
            className="icon"
            title={t("复制")}
            onClick={() => copy(msg.text)}
          >
            {copied ? <Check size={15} /> : <Copy size={15} />}
          </button>
          {edit && (
            <button className="icon" title={t("编辑并重新发送")} onClick={edit}>
              <PenLine size={15} />
            </button>
          )}
        </div>
      </div>
    );
  // Consecutive text parts render as one Markdown answer.
  const groups: (Part | Part[])[] = [];
  for (const p of msg.parts) {
    const prev = groups[groups.length - 1];
    if (p.type === "text") {
      if (Array.isArray(prev)) prev.push(p);
      else groups.push([p]);
    } else groups.push(p);
  }
  const text = compose(msg.parts);
  return (
    <div className={"ai-reply" + (live ? " live" : "")}>
      {groups.map((g, i) =>
        Array.isArray(g) ? (
          <Answer key={g[0].key} text={compose(g)} open={open} visit={visit} />
        ) : g.type === "reasoning" ? (
          <Reasoning key={g.key} part={g} />
        ) : g.type === "tool" ? (
          <ToolCard key={g.key + i} part={g} open={open} />
        ) : null,
      )}
      {live && waiting(msg.parts) && (
        <div className="ai-dots" aria-label={t("正在回复")}>
          <i />
          <i />
          <i />
        </div>
      )}
      {msg.error && (
        <p className="ai-error" role="alert">
          {t(msg.error)}
        </p>
      )}
      {!live && (
        <div className="ai-acts">
          {text && (
            <button
              className="icon"
              title={t("复制")}
              onClick={() => copy(text)}
            >
              {copied ? <Check size={15} /> : <Copy size={15} />}
            </button>
          )}
          {last && redo && (
            <button className="icon" title={t("重新生成")} onClick={redo}>
              <RotateCcw size={15} />
            </button>
          )}
          <small>
            {msg.stopped ? t("已停止") + " · " : ""}
            {msg.model}
            {msg.usage ? " · " + short(msg.usage.input + msg.usage.output) : ""}
          </small>
        </div>
      )}
    </div>
  );
}
type Row = Ref & { text: string; at?: string };
// Everything the user may attach, limited to modules the assistant can see.
function attachable(d: Data, query: string): Row[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const may = (m: Module) => allowed(d.settings.ai, m, "chat");
  const now = Date.now();
  const today = localDay(now);
  const day = (iso?: string) => {
    if (!iso) return;
    const [y, m, n] = iso.split("-").map(Number);
    return monthDay(+new Date(y, m - 1, n), now);
  };
  // Without a search, a few likely picks of each kind stay in reach.
  const take = (few: number, rows: Row[]) =>
    words.length
      ? rows
          .filter((r) => {
            const text = (r.title + "\n" + r.text).toLowerCase();
            return words.every((w) => text.includes(w));
          })
          .slice(0, 20)
      : rows.slice(0, few);
  const live = <T extends { deleted?: number }>(rows: T[]) =>
    rows.filter((x) => !x.deleted);
  const tasks = live(d.tasks)
    .filter((x) => may(x.area) && (words.length || unfinished(x)))
    .sort((a, b) => (a.due ?? Infinity) - (b.due ?? Infinity) || 0)
    .map((x) => ({
      kind: "task" as const,
      id: x.id,
      title: x.title,
      text: x.body,
      at: x.due ? monthDay(x.due, now) : undefined,
    }));
  const notes = (may("notes") ? live(d.notes) : [])
    .map(visible)
    .sort((a, b) => b.updated - a.updated)
    .map((x) => ({
      kind: "note" as const,
      id: x.id,
      title: x.title || x.body.trim().split("\n")[0].slice(0, 80) || "…",
      text: x.body,
    }));
  const schedule = (may("calendar") ? live(d.schedule) : [])
    .map((x) => ({ x, slot: currentSlot(x) }))
    .filter(
      ({ x, slot }) =>
        words.length ||
        (!x.completed && (x.repeat || (slot.endDay ?? slot.day) >= today)),
    )
    .sort((a, b) => a.slot.day.localeCompare(b.slot.day))
    .map(({ x, slot }) => ({
      kind: "schedule" as const,
      id: x.id,
      title: slot.title,
      text: slot.body,
      at: day(slot.day),
    }));
  const loans = (may("repayments") ? live(d.loans) : []).map((x) => ({
    kind: "loan" as const,
    id: x.id,
    title: x.platform + " · " + x.title,
    text: x.body,
  }));
  const boards = (may("boards") ? live(d.boards) : [])
    .sort((a, b) => b.updated - a.updated)
    .map((x) => ({
      kind: "board" as const,
      id: x.id,
      title: x.name,
      text: "",
    }));
  return [
    ...take(8, tasks),
    ...take(5, schedule),
    ...take(5, notes),
    ...take(3, loans),
    ...take(3, boards),
  ];
}
function Attach({
  env,
  refs,
  add,
  browse,
  close,
}: {
  env: Env;
  refs: Ref[];
  add: (r: Ref) => void;
  browse: () => void;
  close: () => void;
}) {
  const [q, set] = useState("");
  const [data, load] = useState<Data>();
  useEffect(() => {
    void env.snapshot().then(load, () => {});
  }, []);
  const rows = useMemo(
    () =>
      data
        ? attachable(data, q).filter((r) => !refs.some((x) => x.id === r.id))
        : [],
    [data, q, refs],
  );
  return (
    <div
      className="pop ai-attach"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          close();
        }
      }}
    >
      <button className="result ai-browse" onClick={browse}>
        <FolderOpen size={15} />
        <span>{t("电脑上的文件…")}</span>
      </button>
      <input
        className="field"
        autoFocus
        type="search"
        aria-label={t("搜索")}
        placeholder={t("搜索")}
        value={q}
        onChange={(e) => set(e.target.value)}
      />
      <div className="results">
        {rows.map((r) => (
          <button
            key={r.id}
            className="result"
            onClick={() => add({ kind: r.kind, id: r.id, title: r.title })}
          >
            <Glyph kind={r.kind} size={15} />
            <span>{r.title}</span>
            {r.at && <small>{r.at}</small>}
          </button>
        ))}
      </div>
    </div>
  );
}
export function Thread({
  chat,
  env,
  open,
  visit,
  setup,
  focusKey,
  quick,
  drafting,
  server,
}: {
  chat: Chat;
  env: Env;
  /** Services come from the paired server. */
  server?: boolean;
  open: Open;
  visit: Visit;
  setup: () => void;
  focusKey?: unknown;
  // What was selected when the quick window opened. A new object is a new opening.
  quick?: { refs: QuickRef[] };
  drafting?: (on: boolean) => void;
}) {
  useStore();
  const providers = env.providers();
  const [pick, choose] = usePick(providers);
  const provider = providers.find((p) => p.id === pick.provider);
  // The server decides the model. This device's own choice waits for its return.
  const fixed = !!provider?.serverRevision;
  const [draft, write] = useState("");
  const [refs, setRefs] = useState<Ref[]>([]);
  const [files, setFiles] = useState<Attachment[]>([]);
  const [dropping, hover] = useState(false);
  const [attaching, attach] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const [editing, editAt] = useState<number>();
  const field = useRef<HTMLTextAreaElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const live = busy.has(chat.id);
  const [sending, hold] = useState(false);
  const turn = useRef(0);
  const offered = useRef<string[]>([]);
  useEffect(() => {
    write("");
    setRefs([]);
    setFiles([]);
    editAt(undefined);
    pinned.current = true;
    offered.current = [];
    turn.current++;
  }, [chat.id]);
  useEffect(() => field.current?.focus(), [chat.id, focusKey]);
  const unsent =
    sending ||
    !!draft.trim() ||
    !!files.length ||
    editing != null ||
    refs.some((r) => !offered.current.includes(r.id));
  useEffect(() => drafting?.(unsent), [unsent]);
  useEffect(() => {
    // An unfinished message keeps the context it was started with.
    if (!quick || unsent) return;
    const mine = ++turn.current;
    void (async () => {
      const rows = quick.refs.length
        ? quickContext(await env.snapshot(), quick.refs)
        : [];
      if (mine !== turn.current) return;
      const old = offered.current;
      offered.current = rows.map((r) => r.ref.id);
      setRefs((now) => [
        ...rows.map((r) => ({ ...r.ref, title: r.title })),
        ...now.filter(
          (r) => !old.includes(r.id) && !offered.current.includes(r.id),
        ),
      ]);
    })().catch(() => {});
  }, [quick]);
  async function take(list: File[]) {
    const added = await Promise.all(
      list.map(async (f) => {
        const id = crypto.randomUUID();
        stage(id, await base64(f));
        return { id, name: f.name, type: f.type, size: f.size };
      }),
    );
    setFiles((now) => [...now, ...added]);
    field.current?.focus();
  }
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  });
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 220) + "px";
  }, [draft, focusKey]);
  const [editQueued, setEditQueued] = useState<string>();
  const pending = queued(chat);
  const attachments = [
    ...chat.msgs.slice(0, editing).flatMap((m) => m.files ?? []),
    ...pending.flatMap((item) => item.message.files ?? []),
    ...files,
  ];
  let issue = "",
    hint = "";
  if (provider && attachments.length) {
    try {
      const routes = new Set(
        planFiles(provider, pick.model, attachments).values(),
      );
      if (routes.has("doc") || routes.has("docx") || routes.has("pdf"))
        hint = t("文档仅发送本机提取的文字");
      else if (routes.has("rich_layout_recognition"))
        hint = t("DeepSeek 图文解析按页计费，文件保留 24 小时");
      else if (routes.has("user_data")) hint = t("DeepSeek 文件保留 24 小时");
    } catch (error) {
      issue = String(error);
    }
  }
  async function submit(mode: "queue" | "steer" = "queue") {
    const text = draft.trim();
    if ((!text && !files.length) || !provider) return;
    if (sending || issue || !pick.model) return;
    const at = editing;
    const before = { refs, files };
    let context = "";
    let sent: Ref[] = [];
    turn.current++;
    write("");
    setRefs([]);
    setFiles([]);
    editAt(undefined);
    if (refs.length) {
      hold(true);
      try {
        // Read again now: access or the record may have changed since attaching.
        const rows = quickContext(
          await env.snapshot(),
          refs.map(({ title, ...ref }) => ref),
        );
        sent = rows.map((r) => ({ ...r.ref, title: r.title }));
        if (rows.length)
          context =
            "<nook_context>\n" +
            // Record text cannot close the block early.
            rows.map((r) => r.text.replaceAll("</", "<\\/")).join("\n---\n") +
            "\n</nook_context>";
      } catch {
        write((now) => now || text);
        setRefs(before.refs);
        setFiles(before.files);
        editAt(at);
        return;
      } finally {
        hold(false);
      }
    }
    pinned.current = true;
    void send(chat, text, sent, context, files, pick, env, at, mode);
  }
  const lastUsage = [...chat.msgs].reverse().find((m) => m.usage)?.usage;
  if (!providers.length)
    return (
      <div className="ai-thread ai-empty">
        <button className="primary" onClick={setup}>
          {!server && <Plus size={16} />}
          {server
            ? label("检查服务器 AI", "Check server AI")
            : t("添加 AI 服务")}
        </button>
      </div>
    );
  const models = providers.flatMap((p) =>
    [...new Set([p.model, ...p.models].filter(Boolean))].map((m) => ({ p, m })),
  );
  return (
    <div
      className={"ai-thread" + (dropping ? " dropping" : "")}
      {...dropFiles((list) => void take(list), hover)}
    >
      <div
        className="ai-scroll"
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current =
            el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {!chat.msgs.length && (
          <div className="ai-blank" aria-hidden>
            <Sparkles />
          </div>
        )}
        {chat.msgs.map((m, i) => (
          <Turn
            key={m.id}
            msg={m}
            last={i === chat.msgs.length - 1}
            live={live && i === chat.msgs.length - 1}
            open={open}
            visit={visit}
            edit={
              live
                ? undefined
                : () => {
                    editAt(i);
                    write(m.text);
                    setRefs(m.refs ?? []);
                    setFiles(m.files ?? []);
                    field.current?.focus();
                  }
            }
            redo={
              live || !provider ? undefined : () => void retry(chat, pick, env)
            }
          />
        ))}
      </div>
      <div className={"ai-compose" + (editing != null ? " editing" : "")}>
        {!!pending.length && (
          <div className="ai-queue">
            {!live && (
              <button className="subtle" onClick={() => void resume(chat, env)}>
                {label("继续队列", "Resume queue")}
              </button>
            )}
            {pending.map(({ message: m }, i) => (
              <div key={m.id}>
                <small>{i + 1}</small>
                {editQueued === m.id ? (
                  <input
                    autoFocus
                    className="field"
                    aria-label={label("编辑排队消息", "Edit queued message")}
                    defaultValue={m.text}
                    onBlur={() => setEditQueued(undefined)}
                    onChange={(e) => {
                      if (e.target.value.trim() || m.files?.length) {
                        m.text = e.target.value;
                        notify();
                      }
                    }}
                    onKeyDown={(e) => {
                      if (!e.nativeEvent.isComposing && e.key === "Enter")
                        setEditQueued(undefined);
                    }}
                  />
                ) : (
                  <>
                    <span title={m.text}>{m.text || m.files?.[0].name}</span>
                    <button
                      className="icon"
                      title={label("编辑排队消息", "Edit queued message")}
                      onClick={() => setEditQueued(m.id)}
                    >
                      <PenLine size={15} />
                    </button>
                  </>
                )}
                {live && (
                  <button
                    className="subtle"
                    onClick={() =>
                      resume(chat, env, removeQueued(chat, m.id, false))
                    }
                  >
                    {label("立即引导", "Steer now")}
                  </button>
                )}
                <button
                  className="icon"
                  title={t("移除")}
                  onClick={() => removeQueued(chat, m.id)}
                >
                  <X size={15} />
                </button>
              </div>
            ))}
          </div>
        )}
        {editing != null && (
          <div className="ai-editing">
            <PenLine size={14} />
            <span>{t("编辑后将从这里重新发送")}</span>
            <button
              className="icon"
              aria-label={t("取消编辑")}
              onClick={() => {
                editAt(undefined);
                write("");
                setRefs([]);
                setFiles([]);
              }}
            >
              <X size={15} />
            </button>
          </div>
        )}
        {!!(refs.length || files.length) && (
          <div className="ai-refs">
            {files.map((f) => (
              <Chip
                key={f.id}
                file={f}
                remove={() => {
                  unstage(f.id);
                  setFiles(files.filter((x) => x !== f));
                }}
              />
            ))}
            {refs.map((r) => (
              <span key={r.id} className="ai-ref">
                <Glyph kind={r.kind} />
                {r.title}
                <button
                  aria-label={t("移除")}
                  onClick={() => setRefs(refs.filter((x) => x.id !== r.id))}
                >
                  <X size={12} />
                </button>
              </span>
            ))}
          </div>
        )}
        {issue ? (
          <div className="ai-error" role="alert">
            {issue}
          </div>
        ) : (
          hint && <small>{hint}</small>
        )}
        <textarea
          ref={field}
          rows={1}
          aria-label={t("消息")}
          placeholder={t("问点什么")}
          value={draft}
          onChange={(e) => write(e.target.value)}
          onPaste={(e) => {
            const list = Array.from(e.clipboardData.files);
            if (!list.length) return;
            e.preventDefault();
            void take(list);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void submit(e.ctrlKey || e.metaKey ? "steer" : "queue");
            }
          }}
        />
        <div className="ai-bar">
          <div className="ai-attach-wrap">
            <button
              className="icon"
              title={t("添加上下文")}
              aria-label={t("添加上下文")}
              aria-expanded={attaching}
              onClick={() => attach(!attaching)}
            >
              <Paperclip size={16} />
            </button>
            {attaching && (
              <Attach
                env={env}
                refs={refs}
                close={() => attach(false)}
                browse={() => {
                  attach(false);
                  picker.current?.click();
                }}
                add={(r) => {
                  setRefs([...refs, r]);
                  attach(false);
                  field.current?.focus();
                }}
              />
            )}
            <input
              hidden
              multiple
              ref={picker}
              type="file"
              onChange={(e) => {
                const list = Array.from(e.target.files || []);
                e.target.value = "";
                if (list.length) void take(list);
              }}
            />
          </div>
          {fixed ? (
            <span
              className="ai-fixed"
              title={[provider.name, pick.model, pick.effort]
                .filter(Boolean)
                .join(" · ")}
            >
              {label("服务器", "Server") + " · " + pick.model}
            </span>
          ) : (
            <>
              <select
                className="field ai-model"
                aria-label={t("模型")}
                value={pick.provider + "\n" + pick.model}
                onChange={(e) => {
                  const [id, model] = e.target.value.split("\n");
                  const p = providers.find((x) => x.id === id)!;
                  choose({
                    provider: id,
                    model,
                    effort: id === pick.provider ? pick.effort : p.effort,
                  });
                }}
              >
                {!pick.model && (
                  <option value={pick.provider + "\n"}>{t("选择模型")}</option>
                )}
                {providers.map((p) => (
                  <optgroup key={p.id} label={p.name || p.base}>
                    {models
                      .filter((x) => x.p === p)
                      .map(({ m }) => (
                        <option key={m} value={p.id + "\n" + m}>
                          {m}
                        </option>
                      ))}
                  </optgroup>
                ))}
              </select>
              {provider && (
                <select
                  className="field ai-effort"
                  aria-label={t("思考强度")}
                  title={t("思考强度")}
                  value={pick.effort}
                  onChange={(e) => choose({ ...pick, effort: e.target.value })}
                >
                  {effortsOf(provider).map((x) => (
                    <option key={x} value={x}>
                      {x || t("默认强度")}
                    </option>
                  ))}
                </select>
              )}
            </>
          )}
          <span
            className="ai-meter"
            title={
              t("上下文") +
              (lastUsage ? " · " + (lastUsage.input + lastUsage.output) : "")
            }
          >
            {lastUsage ? short(lastUsage.input + lastUsage.output) : ""}
          </span>
          {live && !!(draft.trim() || files.length) && (
            <div className="tabbed">
              <button
                title="Ctrl / ⌘ + Enter"
                disabled={!!issue}
                onClick={() => void submit("steer")}
              >
                {label("引导", "Steer")}
              </button>
              <button
                title="Enter"
                disabled={!!issue}
                onClick={() => void submit("queue")}
              >
                {label("排队", "Queue")}
              </button>
            </div>
          )}
          {live ? (
            <button
              className="primary ai-send"
              aria-label={t("停止")}
              title={t("停止")}
              onClick={() => busy.get(chat.id)?.()}
            >
              <Square size={13} fill="currentColor" />
            </button>
          ) : (
            <button
              className="primary ai-send"
              aria-label={t("发送")}
              title={t("发送")}
              disabled={
                (!draft.trim() && !files.length) || !pick.model || !!issue
              }
              onClick={() => void submit()}
            >
              <ArrowUp size={17} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
