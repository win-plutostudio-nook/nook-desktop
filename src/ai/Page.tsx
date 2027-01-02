import { useEffect, useMemo, useRef, useState } from "react";
import { MessageSquarePlus, Search, Trash2 } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { drag, native } from "../storage";
import { locale, t } from "../i18n";
import { monthDay, time, localDay, type Props } from "../model";
import type { Env } from "./run";
import { submitBatch } from "./writes";
import {
  busy,
  cached,
  chats,
  fresh,
  getChat,
  gone,
  loadList,
  remove,
  save,
  search,
  sync,
  useStore,
} from "./store";
import type { Open } from "./Answer";
import { Thread } from "./Thread";
import { effectiveAI, refreshAI } from "../serverAI";
import type { Chat, Meta } from "./types";
import "./ai.css";
export const visit = (url: string) => {
  if (native) void openUrl(url);
  else window.open(url, "_blank", "noopener");
};
const places = {
  note: "notes",
  board: "boards",
  schedule: "calendar",
  date: "calendar",
  loan: "repayments",
} as const;
export function when(at: number, now: number) {
  return localDay(at) === localDay(now) ? time(at) : monthDay(at, now);
}
function History({
  current,
  pick,
  now,
}: {
  current?: string;
  pick: (id: string) => void;
  now: number;
}) {
  useStore();
  const [q, set] = useState("");
  const [hits, found] = useState<Meta[]>();
  const [naming, name] = useState<string>();
  const [doomed, doom] = useState<string>();
  useEffect(() => {
    if (!q.trim()) return found(undefined);
    let live = true;
    void search(q).then((r) => live && found(r));
    return () => {
      live = false;
    };
  }, [q, chats()]);
  const rows = hits ?? chats();
  async function rename(id: string, title: string) {
    name(undefined);
    const chat = await getChat(id);
    if (!chat || !title.trim() || title.trim() === chat.title) return;
    chat.title = title.trim();
    chat.named = true;
    await save(chat, false);
  }
  return (
    <aside className="ai-history panel">
      <label className="field ai-search">
        <Search size={15} />
        <input
          type="search"
          aria-label={t("搜索对话")}
          placeholder={t("搜索对话")}
          value={q}
          onChange={(e) => set(e.target.value)}
        />
      </label>
      <nav aria-label={t("对话")}>
        {rows.map((m) => (
          <div
            key={m.id}
            className="ai-item"
            aria-current={m.id === current || undefined}
          >
            {naming === m.id ? (
              <input
                className="field"
                autoFocus
                defaultValue={m.title}
                aria-label={t("重命名")}
                onBlur={(e) => void rename(m.id, e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === "Enter") e.currentTarget.blur();
                  if (e.key === "Escape") name(undefined);
                }}
              />
            ) : (
              <button
                className="ai-item-main"
                onClick={() => pick(m.id)}
                onDoubleClick={() => name(m.id)}
                title={t("双击重命名")}
              >
                <span>{m.title || "…"}</span>
                <small>
                  {busy.has(m.id) ? (
                    <i className="ai-pulse" />
                  ) : (
                    when(m.updated, now)
                  )}
                </small>
              </button>
            )}
            <button
              className={"icon" + (doomed === m.id ? " danger armed" : "")}
              aria-label={doomed === m.id ? t("确认删除") : t("删除")}
              title={doomed === m.id ? t("确认删除") : t("删除")}
              onBlur={() => doom(undefined)}
              onClick={() => {
                if (doomed !== m.id) return doom(m.id);
                doom(undefined);
                void remove(m.id);
              }}
            >
              <Trash2 size={15} />
            </button>
          </div>
        ))}
      </nav>
    </aside>
  );
}
export default function Page(p: Props & { setup: () => void }) {
  useStore();
  const data = useRef(p.data);
  data.current = p.data;
  const [chat, show] = useState<Chat>();
  const [, bump] = useState(0);
  const env: Env = useMemo(
    () => ({
      providers: () =>
        effectiveAI((p.readData?.() ?? data.current).settings.ai).providers,
      tasks: async () => (p.readData?.() ?? data.current).tasks,
      notes: async () => (p.readData?.() ?? data.current).notes,
      snapshot: async () => {
        // Ask first, so the records are as new as the permissions.
        await refreshAI((p.readData?.() ?? data.current).settings.ai);
        const now = p.readData?.() ?? data.current;
        // A view for reading. Only the saved settings are ever written back.
        return {
          ...now,
          settings: { ...now.settings, ai: effectiveAI(now.settings.ai) },
        };
      },
      submit: (request) => submitBatch(p.commitData!, request),
    }),
    [],
  );
  async function openChat(id?: string) {
    const next = (id && (cached(id) ?? (await getChat(id)))) || fresh();
    show(next);
    bump((n) => n + 1);
  }
  useEffect(() => {
    sync();
    void loadList().then(() => openChat(p.focusId));
  }, [p.focusId]);
  // Another window may replace this conversation in the cache.
  const shown = chat && !gone(chat.id) ? (cached(chat.id) ?? chat) : undefined;
  useEffect(() => {
    if (chat && gone(chat.id)) void openChat();
    else if (chat && !cached(chat.id) && chats().some((m) => m.id === chat.id))
      void getChat(chat.id).then((c) => c && show(c));
  });
  const open: Open = (kind, id) =>
    kind === "task" ? p.openTask(id) : p.go(places[kind], id);
  return (
    <div className="ai-page">
      <div className="page-head" {...drag}>
        <h1 {...drag}>AI</h1>
        <button
          className="subtle"
          title={t("新对话")}
          onClick={() => void openChat()}
          disabled={!!shown && !shown.msgs.length}
        >
          <MessageSquarePlus size={16} />
          {t("新对话")}
        </button>
      </div>
      <div className="ai-layout">
        <History
          current={shown?.id}
          pick={(id) => void openChat(id)}
          now={p.now}
        />
        <section className="panel ai-main" lang={locale()}>
          {shown && (
            <Thread
              chat={shown}
              env={env}
              open={open}
              visit={visit}
              setup={p.setup}
              server={p.data.settings.ai.source === "server"}
            />
          )}
        </section>
      </div>
    </div>
  );
}
