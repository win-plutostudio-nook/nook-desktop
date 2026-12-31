import { useCallback, useEffect, useRef, useState } from "react";
import {
  api,
  claim,
  connected,
  disconnect,
  session as readSession,
  sync,
  type Session,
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
  const [error, fail] = useState("");
  const [ended, end] = useState(false);
  const [preview, offer] = useState<Preview>();
  const [todayBusy, waitToday] = useState(false);
  const [todayFailed, failToday] = useState(false);
  const running = useRef(false);
  const queued = useRef<Run | undefined>(undefined);
  const undecided = useRef(false);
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
    undecided.current = false;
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
    if (running.current) {
      queued.current = { ...queued.current, ...options };
      return;
    }
    running.current = true;
    last.current = Date.now();
    wait(true);
    const id = link.current;
    const live = () => id === link.current;
    let again = false;
    try {
      const session = await readSession();
      if (!live()) return;
      if (!session) {
        if (state.current.session) end(true);
        forget();
        return;
      }
      end(false);
      store({ session });
      const { auto, chats } = state.current;
      if (options.confirm || options.manual || (auto && !undecided.current)) {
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
            const written = persist(read());
            written.catch(() => {});
            return written;
          },
          { confirm: options.confirm, chats },
        );
        if (!live()) return;
        undecided.current = !!result.preview;
        offer(result.preview);
        if (!result.preview) {
          // Copies stay worth mentioning until the user has looked.
          store({
            at: result.at,
            conflicts: state.current.conflicts + result.conflicts,
          });
        }
      }
      if (session.todayEnabled) {
        const today = await api<Saved["today"]>("/today");
        if (live()) store({ today });
      }
      if (live()) fail("");
    } catch (reason) {
      if (!live()) return;
      const text = message(reason);
      // Something changed while it ran. Try again with the newer data.
      if (reason instanceof Overlap || /Retry\.$/.test(text)) again = true;
      else if (text !== "Backup cancelled") fail(text || "error");
    } finally {
      running.current = false;
      wait(false);
      const next = queued.current;
      queued.current = undefined;
      if (next && state.current.session) void run(next);
      else if (again && live())
        setTimeout(() => {
          if (live()) void run(options);
        }, 1500);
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
    ended,
    error,
    preview,
    run,
    set: (patch) => {
      store(patch);
      if (patch.auto || (patch.chats && state.current.auto)) void run();
    },
    approve: async (url, request) => {
      if (!(await claim(url, request))) return false;
      link.current++;
      await run({ manual: true });
      return true;
    },
    leave: async () => {
      await disconnect();
      forget();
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
