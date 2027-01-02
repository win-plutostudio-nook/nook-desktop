import { useEffect, useMemo, useRef, useState } from "react";
import {
  FileText,
  History as Clock,
  Maximize2,
  MessageSquarePlus,
  Sparkles,
  SquareCheckBig,
  Sun,
} from "lucide-react";
import { emitTo, listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { drag, readEntry } from "../storage";
import { pick, setLanguage, t, type Lang } from "../i18n";
import { initial, type Board, type Data, type QuickRef } from "../model";
import { allowed } from "../access";
import { EntryFields, kindLabel, useEntry, type Kind } from "../Capture";
import { queued, type Env } from "./run";
import {
  busy,
  cached,
  chats,
  fresh,
  getChat,
  gone,
  loadList,
  sync,
  useStore,
} from "./store";
import type { Ack, Outputs, Submission } from "./writes";
import { Thread } from "./Thread";
import { effectiveAI, loadServerAI, refreshAI } from "../serverAI";
import { visit, when } from "./Page";
import type { Chat } from "./types";
import "./ai.css";
const read = async <T,>(key: string, fallback: T): Promise<T> => {
  const text = await readEntry(key);
  return text ? JSON.parse(text) : fallback;
};
async function submit(batch: Submission): Promise<Outputs> {
  const id = crypto.randomUUID();
  let resolve!: (value: Outputs) => void, reject!: (reason: unknown) => void;
  const result = new Promise<Outputs>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  const off = await listen<Ack>("changes-saved", (e) => {
    if (e.payload.id !== id) return;
    if (e.payload.outputs) resolve(e.payload.outputs);
    else reject(e.payload.error || "保存失败");
  });
  const timer = setTimeout(() => reject("保存超时"), 30000);
  try {
    await emitTo("main", "changes", { id, batch });
    return await result;
  } finally {
    clearTimeout(timer);
    off();
  }
}
const handoff = (target: string) =>
  invoke("ask_handoff", { target }).catch(() => {});
// The quick window never holds the main window's data, so it reads what was last saved.
async function stored(): Promise<Data> {
  const data = initial();
  await Promise.all(
    (
      [
        "tasks",
        "notes",
        "daily",
        "applied",
        "schedule",
        "loans",
        "boards",
        "settings",
      ] as const
    ).map(async (key) => {
      Object.assign(data, { [key]: await read("nook:" + key, data[key]) });
    }),
  );
  data.settings.ai ??= initial().settings.ai;
  // Drawings are stored apart from the list. Skip one deleted in between.
  const ai = effectiveAI(data.settings.ai);
  // Transcripts are long and private, so they are read only when allowed.
  if (ai.meetingAccess)
    data.meetings = await read("nook:meetings", data.meetings);
  const boards = allowed(ai, "boards", "chat") ? data.boards : [];
  const drawn = await Promise.all(
    boards.map(async (b): Promise<Board[]> => {
      const scene = await readEntry("scene:" + b.id);
      return scene == null ? [] : [{ ...b, scene: JSON.parse(scene) }];
    }),
  );
  data.boards = drawn.flat();
  return data;
}
/** What was saved, seen through the permissions that apply right now. */
async function snapshot(): Promise<Data> {
  const { ai } = {
    ...initial().settings,
    ...(await read("nook:settings", {})),
  };
  await refreshAI(ai);
  const data = await stored();
  return {
    ...data,
    settings: { ...data.settings, ai: effectiveAI(data.settings.ai) },
  };
}
type Mode = "chat" | Kind;
const modes = [
  ["chat", Sparkles],
  ["daily", Sun],
  ["task", SquareCheckBig],
  ["note", FileText],
] as const;
export default function Ask() {
  useStore();
  const [data, setData] = useState<Data>();
  const ref = useRef(data);
  ref.current = data;
  const [chat, show] = useState<Chat>(fresh);
  // Unset follows the default: chat once a service exists, otherwise today's list.
  const [chosen, choose] = useState<Mode>();
  const [listing, list] = useState(false);
  const [focus, refocus] = useState(0);
  const [quick, offer] = useState<{ refs: QuickRef[] }>();
  const [, relabel] = useState<Lang>();
  const unsent = useRef(false);
  // Refocusing a visible window is not a new opening, so its selection is not offered again.
  const closed = useRef(true);
  const ai = data?.settings.ai;
  const mode: Mode =
    chosen && (chosen !== "chat" || ai?.on)
      ? chosen
      : ai?.on && (ai.source === "server" || ai.providers.length)
        ? "chat"
        : "daily";
  const env: Env = useMemo(
    () => ({
      providers: () =>
        ref.current ? effectiveAI(ref.current.settings.ai).providers : [],
      tasks: async () => (await snapshot()).tasks,
      notes: async () => (await snapshot()).notes,
      snapshot,
      submit,
    }),
    [],
  );
  const reload = () =>
    stored()
      .then(async (next) => {
        setData(next);
        const { on, source } = next.settings.ai;
        if (!on || source !== "server") return;
        // The window opens at once; the server's model follows.
        await loadServerAI().catch(() => {});
        setData((now) => now && { ...now });
      })
      .catch(() => setData((old) => old ?? initial()));
  const hide = () =>
    void getCurrentWindow()
      .hide()
      .then(() => settle.current());
  const entry = useEntry("ask", hide);
  const shown = cached(chat.id) ?? chat;
  // After hiding, the next opening starts clean unless something is unfinished.
  const settle = useRef(() => {});
  settle.current = () => {
    closed.current = true;
    list(false);
    if (!entry.body.trim()) choose(undefined);
    if (
      shown.msgs.length &&
      !unsent.current &&
      !busy.has(shown.id) &&
      !queued(shown).length
    )
      show(fresh());
  };
  const keys = useRef((_: KeyboardEvent) => {});
  keys.current = (e) => {
    if (e.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
    if (e.key === "Escape") {
      if (listing) list(false);
      else if (!document.querySelector(".ai-attach")) hide();
      return;
    }
    if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
    if (e.key.toLowerCase() === "n" && ai?.on) {
      e.preventDefault();
      choose("chat");
      if (shown.msgs.length) show(fresh());
    }
    const next = /^[1-4]$/.test(e.key) && modes[+e.key - 1][0];
    if (next && (next !== "chat" || ai?.on)) {
      e.preventDefault();
      choose(next);
      refocus((n) => n + 1);
    }
  };
  useEffect(() => {
    const theme = (dark: boolean) => {
      document.documentElement.dataset.theme = dark ? "dark" : "light";
    };
    const opened = () => {
      void reload();
      if (!closed.current) return;
      closed.current = false;
      void invoke<QuickRef[]>("ask_refs")
        .catch(() => [])
        .then((refs) => offer({ refs: refs ?? [] }));
    };
    theme(new URLSearchParams(location.search).get("dark") === "true");
    sync();
    void loadList();
    opened();
    const listeners = [
      listen<[boolean, Lang]>("mode", (e) => {
        // The capture window's "mode" event starts with a kind.
        if (typeof e.payload[0] !== "boolean") return;
        theme(e.payload[0]);
        relabel(setLanguage(e.payload[1]));
        opened();
        refocus((n) => n + 1);
      }),
      listen("ask-hidden", () => settle.current()),
    ];
    const onFocus = () => void reload();
    const key = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("focus", onFocus);
    window.addEventListener("keydown", key);
    return () => {
      listeners.forEach((l) => void l.then((f) => f()));
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("keydown", key);
    };
  }, []);
  useEffect(() => {
    if (gone(chat.id)) show(fresh());
    else if (!cached(chat.id) && chats().some((m) => m.id === chat.id))
      void getChat(chat.id).then((c) => c && show(c));
  });
  if (!data) return <div className="ai-ask" {...drag} />;
  const chatting = mode === "chat";
  const Mark = modes.find(([m]) => m === mode)![1];
  return (
    <div className="ai-ask">
      <header className="ai-ask-bar" {...drag}>
        <div
          className="ai-modes"
          role="group"
          aria-label={pick("用途", "Purpose")}
        >
          {modes.map(([m, Icon], i) => {
            if (m === "chat" && !ai?.on) return null;
            const name = m === "chat" ? pick("提问", "Ask") : kindLabel(m);
            return (
              <button
                key={m}
                aria-pressed={mode === m}
                aria-label={name}
                title={name + "  Ctrl / ⌘ " + (i + 1)}
                onClick={() => {
                  choose(m);
                  refocus((n) => n + 1);
                }}
              >
                <Icon size={16} />
                <span>
                  <span>{name}</span>
                </span>
              </button>
            );
          })}
        </div>
        <span className="ai-ask-title" {...drag}>
          {chatting && shown.title}
        </span>
        {chatting && (
          <>
            <button
              className="icon"
              title={t("新对话") + "  Ctrl / ⌘ N"}
              aria-label={t("新对话")}
              disabled={!shown.msgs.length}
              onClick={() => show(fresh())}
            >
              <MessageSquarePlus size={17} />
            </button>
            <div className="ai-attach-wrap">
              <button
                className="icon"
                title={t("对话")}
                aria-label={t("对话")}
                aria-expanded={listing}
                disabled={!chats().length}
                onClick={() => list(!listing)}
              >
                <Clock size={17} />
              </button>
              {listing && (
                <div className="pop ai-recent" onMouseLeave={() => list(false)}>
                  {chats()
                    .slice(0, 30)
                    .map((m) => (
                      <button
                        key={m.id}
                        className="result"
                        aria-current={m.id === shown.id || undefined}
                        onClick={() => {
                          list(false);
                          void getChat(m.id).then((c) => c && show(c));
                        }}
                      >
                        <span>{m.title || "…"}</span>
                        <small>{when(m.updated, Date.now())}</small>
                      </button>
                    ))}
                </div>
              )}
            </div>
            <button
              className="icon"
              title={t("在主窗口继续")}
              aria-label={t("在主窗口继续")}
              disabled={!shown.msgs.length}
              onClick={() => void handoff("chat:" + shown.id)}
            >
              <Maximize2 size={16} />
            </button>
          </>
        )}
      </header>
      {ai?.on && (
        // Stays mounted so switching purpose never loses a draft or a reply.
        <div className="ai-ask-chat" hidden={!chatting}>
          <Thread
            chat={shown}
            env={env}
            focusKey={focus}
            quick={quick}
            drafting={(on) => void (unsent.current = on)}
            open={(kind, id) => void handoff(kind + ":" + id)}
            visit={visit}
            setup={() => void handoff("settings:ai")}
            server={ai.source === "server"}
          />
        </div>
      )}
      {!chatting && (
        <>
          {mode !== "note" && (
            <div className="ai-blank" key={mode} aria-hidden>
              <Mark />
            </div>
          )}
          <div
            className="ai-compose ai-entry"
            data-kind={mode}
            data-state={entry.state}
          >
            <EntryFields kind={mode} entry={entry} focusKey={focus} />
          </div>
        </>
      )}
    </div>
  );
}
