import { useCallback, useEffect, useRef, useState } from "react";
import {
  api,
  claim,
  connected,
  disconnect,
  session as readSession,
  sync,
  type Session,
  type SyncProgress,
} from "./cloud";
import { merge, Overlap, synced } from "./cloudMerge";
import { persist } from "./storage";
import type { Data, Update } from "./model";

// Belongs to this device, so it stays out of synced data and backups.
const key = "nook:cloud";
type Saved = {
  session?: Session;
  auto: boolean;
  chats: boolean;
  at: number;
  conflicts: number;
  today?: { text: string; at: number };
};
const blank = (): Saved => ({ auto: true, chats: false, at: 0, conflicts: 0 });
function load(): Saved {
  try {
    return { ...blank(), ...JSON.parse(localStorage.getItem(key) || "{}") };
  } catch {
    return blank();
  }
}
type Preview = { local: number; remote: number; conflicts: number };
type Run = { confirm?: boolean; manual?: boolean };
export type Cloud = Saved & {
  busy: boolean;
  progress?: SyncProgress;
  failedStage?: SyncProgress["stage"];
  stop: () => void;
  stopped: boolean;
  refreshSession: () => Promise<void>;
  /** This device holds a credential, even if the server is out of reach. */
  linked: boolean;
  /** The server no longer accepts this device. */
  ended: boolean;
  error: string;
  preview?: Preview;
  run: (options?: Run) => Promise<void>;
  set: (patch: Partial<Pick<Saved, "auto" | "chats" | "conflicts">>) => void;
  approve: (
    url: string,
    request: { id: string; secret: string },
  ) => Promise<boolean>;
  leave: () => Promise<void>;
  refreshToday: () => Promise<void>;
  todayBusy: boolean;
  todayFailed: boolean;
};
const minute = 60_000;
const message = (reason: unknown) =>
  reason instanceof Error ? reason.message : String(reason);

export function useCloud(data: Data, read: () => Data, update: Update): Cloud {
  const [saved, setSaved] = useState(load);
  const state = useRef(saved);
  const [busy, wait] = useState(false);
  const [progress, showProgress] = useState<SyncProgress>();
  const [failedStage, setFailedStage] = useState<SyncProgress["stage"]>();
  const [stopped, setStopped] = useState(false);
  const paused = useRef(false);
  const [error, fail] = useState("");
  const [ended, end] = useState(false);
  const [preview, offer] = useState<Preview>();
  const [todayBusy, waitToday] = useState(false);
  const [todayFailed, failToday] = useState(false);
  const active = useRef<AbortController | undefined>(undefined);
  const applying = useRef(false);
  const queued = useRef<Run | undefined>(undefined);
  const undecided = useRef<Preview | undefined>(undefined);
  const sessionVersion = useRef(0);
  const last = useRef(0);
  // The rows as they stood when last known to match the server.
  const settled = useRef<unknown[]>(synced.map((k) => data[k]));
  // Unlinking or relinking makes a late answer from the old link irrelevant.
  const link = useRef(0);
  const store = useCallback((patch: Partial<Saved>) => {
    state.current = { ...state.current, ...patch };
    setSaved(state.current);
    try {
      localStorage.setItem(key, JSON.stringify(state.current));
    } catch {
      // Status is rebuilt by the next sync.
    }
  }, []);
  const forget = () => {
    link.current++;
    undecided.current = undefined;
    paused.current = false;
    setStopped(false);
    setFailedStage(undefined);
    offer(undefined);
    fail("");
    const { auto } = state.current;
    store({
      ...blank(),
      auto,
      session: undefined,
      today: undefined,
    });
  };

  const run = useCallback(async (options: Run = {}): Promise<void> => {
    const manual = options.confirm || options.manual;
    if (active.current) {
      // A queued poll must never repeat a confirmation or reopen a save dialog.
      if (!active.current.signal.aborted && !manual) queued.current = {};
      return;
    }
    if (manual) paused.current = false;
    const doSync =
      manual || (state.current.auto && !undecided.current && !paused.current);
    if (doSync) {
      fail("");
      setFailedStage(undefined);
      setStopped(false);
    }
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    last.current = Date.now();
    wait(true);
    const id = link.current;
    const live = () => id === link.current && !signal.aborted;
    let stage: SyncProgress["stage"] = "checking";
    const onProgress = (p: SyncProgress) => {
      if (!live()) return;
      stage = p.stage;
      applying.current = p.stage === "applying";
      showProgress(p);
    };
    const version = ++sessionVersion.current;
    try {
      onProgress({ stage: "checking" });
      const session = await readSession(signal);
      if (!live()) return;
      if (!session) {
        if (state.current.session) end(true);
        forget();
        return;
      }
      end(false);
      if (sessionVersion.current === version)
        store({ session, ...(!session.todayEnabled && { today: undefined }) });
      const { chats } = state.current;
      if (doSync) {
        const base = read();
        const result = await sync(
          base,
          (next) => {
            if (!live()) throw new Overlap("Unlinked during sync");
            const before = read();
            const patch = merge(before, base, next);
            // Settle first, so the update below doesn't ask for another sync.
            // A list edited meanwhile keeps its old mark and still gets sent.
            settled.current = synced.map((k) =>
              before[k] === base[k] ? (patch[k] ?? base[k]) : base[k],
            );
            if (Object.keys(patch).length)
              update((d) => void Object.assign(d, patch));
            return persist(read()).catch(() => {
              throw Error("Sync local write failed");
            });
          },
          {
            confirm: options.confirm,
            expected: undecided.current,
            session,
            chats,
            signal,
            onProgress,
          },
        );
        if (!live()) return;
        undecided.current = result.preview;
        offer(result.preview);
        if (!result.preview) {
          // Copies stay worth mentioning until the user has looked.
          store({
            at: result.at,
            conflicts: state.current.conflicts + result.conflicts,
          });
        }
      }
      if (
        session.todayEnabled &&
        !paused.current &&
        version === sessionVersion.current
      ) {
        onProgress({ stage: "today" });
        try {
          const today = await api<Saved["today"]>("/today", undefined, signal);
          if (live() && version === sessionVersion.current) {
            store({ today });
            failToday(false);
          }
        } catch {
          if (live()) failToday(true);
        }
      }
    } catch (reason) {
      if (!live()) return;
      queued.current = undefined;
      const text = message(reason);
      if (text === "Backup cancelled") {
        setStopped(true);
        paused.current = true;
      }
      const changed = reason instanceof Overlap || /Retry\.$/.test(text);
      // A heartbeat only reports connectivity. It cannot resolve a merge error.
      if (doSync) {
        setFailedStage(stage);
        fail(changed ? "Sync changed" : text || "error");
      } else if (!paused.current)
        fail((previous) => previous || text || "error");
    } finally {
      active.current = undefined;
      applying.current = false;
      showProgress(undefined);
      wait(false);
      const next = queued.current;
      queued.current = undefined;
      if (
        next &&
        live() &&
        state.current.session &&
        state.current.auto &&
        !undecided.current &&
        !paused.current
      )
        void run(next);
    }
  }, []);

  useEffect(() => {
    if (state.current.session || connected()) void run();
    const poll = (gap: number) => () => {
      if (
        (state.current.session || connected()) &&
        Date.now() - last.current >= gap
      )
        void run();
    };
    const tick = setInterval(() => {
      poll(document.hidden ? 5 * minute : minute - 1000)();
    }, minute);
    const back = poll(15_000);
    window.addEventListener("focus", back);
    window.addEventListener("online", back);
    return () => {
      clearInterval(tick);
      window.removeEventListener("focus", back);
      window.removeEventListener("online", back);
    };
  }, []);
  const linked = !!saved.session;
  useEffect(() => {
    if (!linked || !saved.auto || undecided.current) return;
    if (synced.every((k, i) => data[k] === settled.current[i])) return;
    const timer = setTimeout(() => void run(), 3000);
    return () => clearTimeout(timer);
  }, [linked, saved.auto, ...synced.map((k) => data[k])]);

  return {
    ...saved,
    linked: linked || connected(),
    busy,
    progress,
    failedStage,
    stopped,
    stop: () => {
      if (!active.current || applying.current) return;
      queued.current = undefined;
      paused.current = true;
      store({ auto: false });
      setStopped(true);
      active.current.abort();
    },
    ended,
    error,
    preview,
    run,
    set: (patch) => {
      store(patch);
      if (
        patch.auto ||
        (patch.chats !== undefined && (state.current.auto || undecided.current))
      )
        void run({ manual: true });
    },
    approve: async (url, request) => {
      if (!(await claim(url, request))) return false;
      link.current++;
      await run({ manual: true });
      return true;
    },
    leave: async () => {
      if (applying.current) throw Error("Sync in progress");
      active.current?.abort();
      await disconnect();
      forget();
    },
    refreshSession: async () => {
      const id = link.current;
      const version = ++sessionVersion.current;
      const current = () =>
        id === link.current && version === sessionVersion.current;
      const session = await readSession();
      if (!current()) return;
      if (!session) {
        end(true);
        forget();
        return;
      }
      store({ session, ...(!session.todayEnabled && { today: undefined }) });
      if (session.todayEnabled) {
        const today = await api<Saved["today"]>("/today");
        if (current()) store({ today });
      }
    },
    refreshToday: async () => {
      if (todayBusy) return;
      const id = link.current;
      waitToday(true);
      failToday(false);
      try {
        const made = await api<Partial<NonNullable<Saved["today"]>>>(
          "/today",
          {},
        );
        const today =
          typeof made?.text === "string" && made.at
            ? { text: made.text, at: made.at }
            : await api<Saved["today"]>("/today");
        if (id === link.current) store({ today });
      } catch {
        if (id === link.current) failToday(true);
      } finally {
        waitToday(false);
      }
    },
    todayBusy,
    todayFailed,
  };
}
