import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createRoot } from "react-dom/client";
import { produce } from "immer";
import {
  AudioLines,
  CalendarDays,
  Columns3,
  HandCoins,
  PenLine,
  Presentation,
  Search,
  Settings,
  Sparkles,
  Sun,
  Trash2,
} from "lucide-react";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import {
  localDay,
  type Area,
  type Data,
  type Page,
  type Props,
  type QuickRef,
  type Update,
} from "./model";
import { maintain } from "./logic";
import { start, persist, native, drag, readEntry } from "./storage";
import { useSystem } from "./desktop";
import { pick, setLanguage, t } from "./i18n";
import { useBrief } from "./ai/brief";
import { expiredChats, purgeChats } from "./ai/store";
import { Marker } from "./Content";
import { follow } from "./refs";
import "./base.css";
import { guardDrops } from "./drop";
import Today from "./Today";
import { HistoryBox } from "./HistoryBox";
import { Mirror } from "./Mirror";
import { fullscreenSettled } from "./fullscreen";
import { isLocked, LockGate, lockOnStart } from "./Lock";
import { SyncBox, SyncButton } from "./Sync";
import { useCloud } from "./useCloud";
import { useServerAI } from "./useServerAI";
import { RecordingDot } from "./MeetingLinks";
import { useMeetingHost } from "./meetings";
import { Detail, LinkBox, SearchBox, Preferences, shortcutOf } from "./Dialogs";
const Kanban = lazy(() => import("./Kanban"));
const Trash = lazy(() => import("./Trash"));
const Notes = lazy(() => import("./Notes"));
const Calendar = lazy(() => import("./Calendar"));
const Meetings = lazy(() => import("./MeetingPage"));
const MeetingFloat = lazy(() => import("./MeetingFloat"));
const Repayments = lazy(() => import("./Repayments"));
const Whiteboard = lazy(() => import("./Whiteboard"));
const Capture = lazy(() => import("./Capture"));
const AIPage = lazy(() => import("./ai/Page"));
const AISettings = lazy(() => import("./ai/Settings"));
const Ask = lazy(() => import("./ai/Ask"));
const glyphs = {
  today: Sun,
  kanban: Columns3,
  calendar: CalendarDays,
  meetings: AudioLines,
  repayments: HandCoins,
  notes: PenLine,
  boards: Presentation,
  ai: Sparkles,
  trash: Trash2,
};
type Tab = keyof typeof glyphs;
const labels: Record<Tab, () => string> = {
  today: () => t("今日"),
  kanban: () => pick("看板", "Kanban"),
  calendar: () => pick("日历", "Calendar"),
  meetings: () => pick("会议", "Meetings"),
  repayments: () => pick("还款", "Repayments"),
  notes: () => pick("随记", "Notes"),
  boards: () => t("白板"),
  ai: () => "AI",
  trash: () => t("回收站"),
};
const isArea = (page: Page): page is Area => page === "work" || page === "life";
// The board side last looked at. A view preference, so it stays out of backups.
const areaKey = "nook:kanban";
const savedArea = (): Area => {
  try {
    return localStorage.getItem(areaKey) === "life" ? "life" : "work";
  } catch {
    return "work";
  }
};
type Dialog =
  | "mirror"
  | "settings"
  | "ai"
  | "search"
  | "history"
  | "sync"
  | { task: string }
  | { kind: Parameters<Props["link"]>[0]; id: string };
function App({ initial }: { initial: Data }) {
  const [data, set] = useState(initial);
  const current = useRef(data);
  const [now, tick] = useState(Date.now);
  const [route, navigate] = useState<{ page: Page; id?: string }>({
    page: "today",
  });
  const { page, id } = route;
  const [area, side] = useState(savedArea);
  const tab: Tab = isArea(page) ? "kanban" : page;
  const [dialog, show] = useState<Dialog>();
  const [message, say] = useState("");
  const [failed, error] = useState(false);
  const timer = useRef<number>(0);
  function toast(text: string) {
    say(text);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => say(""), 3000);
  }
  const flush = () =>
    persist(current.current).then(
      () => error(false),
      () => error(true),
    );
  const update: Update = (fn) => {
    const prev = current.current;
    const next = produce(prev, (d) => {
      fn(d);
    });
    if (next !== prev) {
      current.current = next;
      set(next);
      tick(Date.now());
      void flush();
    }
  };
  function leaveTask(action: () => void) {
    if (
      window.dispatchEvent(
        new CustomEvent("nook-leave-task", {
          cancelable: true,
          detail: action,
        }),
      )
    )
      action();
  }
  function close(quit: boolean) {
    leaveTask(() => void finishClose(quit));
  }
  async function finishClose(quit: boolean) {
    // Closing to the tray keeps the webview alive.
    const mirrored = !!document.querySelector(".mirror-frame[data-full]");
    show((open) => (open === "mirror" ? undefined : open));
    (document.activeElement as HTMLElement)?.blur();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await fullscreenSettled(mirrored);
    try {
      await persist(current.current);
      await invoke("finish", {
        hide: !quit && current.current.settings.background,
      });
    } catch {
      error(true);
    }
  }
  const go: Props["go"] = (page, id) => {
    show(undefined);
    navigate({ page, id });
    if (!isArea(page)) return;
    side(page);
    try {
      localStorage.setItem(areaKey, page);
    } catch {
      // Remembering the side is optional.
    }
  };
  const lang = setLanguage(data.settings.language);
  const [filtered, briefFiltered] = useState(false);
  const cloud = useCloud(data, () => current.current, update);
  const remote = !!cloud.session?.todayEnabled;
  const { on: aiOn, source } = data.settings.ai;
  const editor = !!cloud.session && cloud.session.role !== "read";
  const serverAI = useServerAI(
    aiOn && source === "server" && editor,
    [
      cloud.session?.workspace,
      cloud.session?.id,
      // An error that clears means the server can be reached again.
      cloud.error ? "offline" : "",
    ].join("\n"),
  );
  const brief = useBrief(
    data,
    now,
    lang,
    page === "today" && !dialog && !filtered,
    remote,
  );
  const written =
    cloud.today && localDay(cloud.today.at) === localDay(now)
      ? cloud.today
      : undefined;
  const p: Props = {
    ...brief,
    ...(remote && {
      serverToday: { text: written?.text, at: written?.at ?? 0 },
      briefBusy: cloud.todayBusy,
      briefFailed: cloud.todayFailed,
      refreshBrief:
        cloud.session?.role === "read"
          ? undefined
          : () => void cloud.refreshToday(),
    }),
    briefFiltered,
    readData: () => current.current,
    commitData: async (fn) => {
      const previous = current.current;
      const next = produce(previous, fn);
      current.current = next;
      try {
        await persist(next);
        if (current.current === next) set(next);
        error(false);
      } catch (err) {
        if (current.current === next) {
          current.current = previous;
          set(previous);
          void persist(previous).catch(() => error(true));
        } else error(true);
        throw err;
      }
    },
    data,
    update,
    now,
    focusId: id,
    go,
    openTask: (task) => show({ task }),
    toast,
    link: (kind, id) => show({ kind, id }),
  };
  useMeetingHost(p);
  const box = { ...p, close: () => show(undefined) };
  const history = () => show("history");
  useEffect(() => {
    if (native) invoke("set_language", { lang }).catch(() => {});
  }, [lang]);
  useSystem(p, () => current.current, close);
  useLayoutEffect(() => {
    const font = data.settings.font;
    document.documentElement.dataset.font = font;
    if (native) void emit("font-changed", font).catch(() => {});
  }, [data.settings.font]);
  useLayoutEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const theme = () =>
      (document.documentElement.dataset.theme =
        data.settings.theme === "system"
          ? media.matches
            ? "dark"
            : "light"
          : data.settings.theme);
    theme();
    media.addEventListener("change", theme);
    return () => media.removeEventListener("change", theme);
  }, [data.settings.theme]);
  useEffect(() => {
    function search(e: KeyboardEvent) {
      if (document.querySelector('dialog[aria-busy="true"]')) return;
      const ai = current.current.settings.ai;
      if (ai.on && ai.tabKey && shortcutOf(e) === ai.tabKey) {
        e.preventDefault();
        leaveTask(() => go("ai"));
        return;
      }
      if (
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === "k" &&
        !e.shiftKey
      ) {
        e.preventDefault();
        leaveTask(() => show("search"));
      }
    }
    let refreshTimer: number;
    function refresh() {
      clearTimeout(refreshTimer);
      const at = Date.now();
      tick(at);
      update((d) => maintain(d, at));
      const days = current.current.settings.trashDays;
      if (days)
        void expiredChats(days, at)
          .then(async (ids) => {
            if (ids.length && days === current.current.settings.trashDays)
              await purgeChats(ids);
          })
          .catch(() => error(true));
      refreshTimer = window.setTimeout(refresh, 60000 - (at % 60000));
    }
    refresh();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("keydown", search);
    if (native)
      import("@tauri-apps/plugin-autostart")
        .then((api) => api.isEnabled())
        .then((enabled) => update((d) => (d.settings.launch = enabled)))
        .catch(() => {});
    return () => {
      clearTimeout(refreshTimer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("keydown", search);
    };
  }, [data.settings.archiveDays]);
  useEffect(() => {
    if (!native) return;
    const off = listen<string>("ai-open", (e) => {
      if (isLocked()) return;
      const [kind, id] = e.payload.split(":");
      const kinds = ["task", "note", "board", "schedule", "loan", "date"];
      if (kind === "chat") leaveTask(() => go("ai", id));
      else if (kind === "settings") leaveTask(() => show("ai"));
      else if (id && kinds.includes(kind))
        leaveTask(() => follow(p, { kind, id } as QuickRef));
    });
    return () => void off.then((f) => f());
  }, []);
  useEffect(() => {
    if (!aiOn && page === "ai") go("today");
  }, [aiOn]);
  const open =
    typeof dialog === "object" && "task" in dialog
      ? data.tasks.find((t) => !t.deleted && t.id === dialog.task)
      : undefined;
  return (
    <div className="app" {...drag}>
      <header className="rail" {...drag}>
        <button className="brand" onClick={() => go("today")} title={t("间白")}>
          <svg
            viewBox="0 0 36 36"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.9"
            strokeLinejoin="round"
          >
            <path d="M3 29V15L15 3H30Q33 3 33 6V21L21 33H6Q3 33 3 29Z" />
            <path d="M21 33V24Q21 21 24 21H33" />
          </svg>
          <span>Nook</span>
        </button>
        <button
          className="seek"
          aria-label={t("全局搜索")}
          title={t("搜索") + "  Ctrl / ⌘ K"}
          onClick={() => show("search")}
        >
          <Search />
          <span>{t("搜索")}</span>
          <kbd aria-hidden>
            {navigator.platform.startsWith("Mac") ? "⌘K" : "Ctrl K"}
          </kbd>
        </button>
        <nav aria-label={t("主导航")}>
          <Marker />
          {(Object.keys(glyphs) as Tab[])
            .filter((k) => k !== "ai" || aiOn)
            .map((k) => {
              const Glyph = glyphs[k];
              return (
                <button
                  key={k}
                  className={k === "trash" ? "rail-low" : undefined}
                  title={labels[k]()}
                  aria-current={tab === k ? "page" : undefined}
                  onClick={() => go(k === "kanban" ? area : k)}
                >
                  <Glyph aria-hidden />
                  <span>{labels[k]()}</span>
                  {k === "meetings" && <RecordingDot />}
                </button>
              );
            })}
        </nav>
        <button
          className="rail-foot"
          aria-label={t("镜子")}
          title={t("镜子")}
          onClick={() => show("mirror")}
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeLinecap="round"
            aria-hidden
          >
            <ellipse cx="12" cy="9" rx="6.5" ry="7.5" />
            <path d="M12 16.5V22M10 8l2-2M11 11l3-3" />
          </svg>
          <span>{t("镜子")}</span>
        </button>
        <SyncButton cloud={cloud} open={() => show("sync")} />
        <button
          className="rail-foot"
          aria-label={t("设置")}
          title={t("设置")}
          onClick={() => show("settings")}
        >
          <Settings aria-hidden />
          <span>{t("设置")}</span>
        </button>
      </header>
      <main key={tab}>
        <Suspense fallback={null}>
          {page === "today" ? (
            <Today {...p} />
          ) : page === "trash" ? (
            <Trash {...p} />
          ) : page === "notes" ? (
            <Notes {...p} />
          ) : page === "calendar" ? (
            <Calendar {...p} />
          ) : page === "meetings" ? (
            <Meetings {...p} setup={() => show(aiOn ? "ai" : "settings")} />
          ) : page === "repayments" ? (
            <Repayments {...p} />
          ) : page === "boards" ? (
            <Whiteboard {...p} />
          ) : page === "ai" ? (
            <AIPage {...p} setup={() => show("ai")} />
          ) : (
            <Kanban {...p} area={page} history={history} />
          )}
        </Suspense>
      </main>
      {dialog === "mirror" && <Mirror close={box.close} />}
      {dialog === "settings" && (
        <Preferences
          {...box}
          history={history}
          ai={() => show("ai")}
          sync={() => show("sync")}
          synced={cloud.session?.name ?? ""}
          quit={() => close(true)}
        />
      )}
      {dialog === "ai" && (
        <Suspense fallback={null}>
          <AISettings
            {...box}
            linked={editor}
            server={serverAI}
            close={() => show("settings")}
          />
        </Suspense>
      )}
      {dialog === "sync" && (
        <SyncBox cloud={cloud} close={() => show("settings")} />
      )}
      {dialog === "search" && <SearchBox {...box} />}
      {dialog === "history" && <HistoryBox {...box} />}
      {open && <Detail key={open.id} {...box} t={open} />}
      {typeof dialog === "object" && "kind" in dialog && (
        <LinkBox {...box} {...dialog} />
      )}
      {failed ? (
        <button
          className="toast"
          style={{ pointerEvents: "auto" }}
          onClick={flush}
        >
          {t("保存失败 · 重试")}
        </button>
      ) : (
        message && (
          <div className="toast" role="status">
            {message}
          </div>
        )
      )}
    </div>
  );
}
guardDrops();
const root = createRoot(document.getElementById("root")!);
const query = new URLSearchParams(location.search);
// Quick windows don't mount App. Subscribe before reading the saved preference
// so a live change always wins over a slower initial read.
async function followFont() {
  const root = document.documentElement;
  if (native)
    await listen<Data["settings"]["font"]>("font-changed", (event) => {
      root.dataset.font = event.payload;
    });
  const saved = await readEntry("nook:settings");
  root.dataset.font ??=
    saved && JSON.parse(saved).font === "system" ? "system" : "hand";
}
if (query.has("ask") || query.has("capture") || query.has("meeting"))
  void followFont().catch(() => {});
if (query.has("ask")) {
  setLanguage(query.get("lang") === "en" ? "en" : "zh");
  root.render(
    <Suspense>
      <Ask />
      <LockGate escape={() => void getCurrentWindow().hide()} />
    </Suspense>,
  );
} else if (query.has("meeting")) {
  setLanguage(query.get("lang") === "en" ? "en" : "system");
  root.render(
    <Suspense>
      <MeetingFloat />
    </Suspense>,
  );
} else if (query.has("capture")) {
  setLanguage(query.get("lang") === "en" ? "en" : "zh");
  root.render(
    <Suspense>
      <Capture />
    </Suspense>,
  );
} else
  start()
    .then((initial) => {
      lockOnStart();
      root.render(
        <>
          <App initial={initial} />
          <LockGate />
        </>,
      );
    })
    .catch(() => {
      setLanguage("system");
      root.render(
        <div className="quiet" {...drag}>
          {t("本地数据读取失败")}
          <button className="primary" onClick={() => location.reload()}>
            {t("重试")}
          </button>
          {native && (
            <button onClick={() => invoke("finish", { hide: false })}>
              {t("退出")}
            </button>
          )}
        </div>,
      );
    });
