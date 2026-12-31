import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowRight, Lock as Closed, LockOpen } from "lucide-react";
import { pick, t } from "./i18n";
import { drag } from "./storage";
import "./lock.css";

// The lock covers Nook's windows on this device. It does not encrypt the data,
// and stays out of backups so a restored copy never arrives locked.
const key = "nook:lock",
  flag = "nook:locked",
  pulse = "nook:active";
type Saved = { salt: string; hash: string; minutes: number };
const get = (name: string) => {
  try {
    return localStorage.getItem(name);
  } catch {
    return null;
  }
};
export function lockSettings(): Saved | undefined {
  try {
    const value = JSON.parse(get(key) || "null");
    return value?.salt && value.hash ? value : undefined;
  } catch {
    return;
  }
}
export const isLocked = () => !!lockSettings() && get(flag) === "1";
const changed = new EventTarget();
const announce = () => changed.dispatchEvent(new Event("change"));

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (n) => n.toString(16).padStart(2, "0")).join("");
async function derive(code: string, salt: string) {
  const text = new TextEncoder();
  const base = await crypto.subtle.importKey(
    "raw",
    text.encode(code),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: text.encode(salt),
      iterations: 310_000,
    },
    base,
    256,
  );
  return hex(new Uint8Array(bits));
}
async function matches(code: string) {
  const saved = lockSettings();
  return !saved || (await derive(code, saved.salt)) === saved.hash;
}
/** Runs once this device locks, from either window. */
export function onLock(run: () => void) {
  const check = () => {
    if (isLocked()) run();
  };
  changed.addEventListener("change", check);
  window.addEventListener("storage", check);
  return () => {
    changed.removeEventListener("change", check);
    window.removeEventListener("storage", check);
  };
}
function lock() {
  if (!lockSettings()) return;
  localStorage.setItem(flag, "1");
  announce();
}
function open() {
  localStorage.setItem(pulse, String(Date.now()));
  localStorage.removeItem(flag);
  announce();
}
/** Call before the main window first renders, so nothing shows unlocked. */
export function lockOnStart() {
  if (lockSettings()) localStorage.setItem(flag, "1");
}

function useLocked() {
  const [locked, set] = useState(isLocked);
  useEffect(() => {
    let last = 0;
    const active = () => {
      const now = Date.now();
      if (now - last < 5000 || !lockSettings() || isLocked()) return;
      // Returning after sleep must lock, not count as activity.
      if (idle()) return lock();
      last = now;
      localStorage.setItem(pulse, String(now));
    };
    const idle = () => {
      const minutes = lockSettings()?.minutes;
      return (
        !!minutes && Date.now() - Number(get(pulse) || 0) >= minutes * 60_000
      );
    };
    const check = () => {
      if (!isLocked() && idle()) lock();
      set(isLocked());
    };
    const events = ["pointerdown", "pointermove", "keydown", "wheel"] as const;
    for (const type of events)
      window.addEventListener(type, active, { capture: true, passive: true });
    const timer = setInterval(check, 5000);
    changed.addEventListener("change", check);
    // The quick window shares this state.
    window.addEventListener("storage", check);
    window.addEventListener("focus", check);
    return () => {
      for (const type of events)
        window.removeEventListener(type, active, { capture: true });
      clearInterval(timer);
      changed.removeEventListener("change", check);
      window.removeEventListener("storage", check);
      window.removeEventListener("focus", check);
    };
  }, []);
  return locked;
}
function Screen({ escape }: { escape?: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [code, set] = useState("");
  const [state, move] = useState<"idle" | "busy" | "wrong" | "open">("idle");
  const [until, hold] = useState(0);
  const misses = useRef(0);
  // Close before removal so focus returns to where it was.
  useLayoutEffect(() => {
    const d = ref.current!;
    d.showModal();
    field.current?.focus();
    // Shortcuts belong to the covered page.
    const guard = (e: Event) => {
      if (d.contains(e.target as Node)) return;
      e.stopImmediatePropagation();
      if (e.type !== "keyup") e.preventDefault();
      field.current?.focus();
    };
    const types = ["keydown", "keyup", "paste"];
    for (const type of types) window.addEventListener(type, guard, true);
    return () => {
      for (const type of types) window.removeEventListener(type, guard, true);
      d.close();
    };
  }, []);
  useEffect(() => {
    if (!until) return;
    const timer = setTimeout(() => hold(0), until - Date.now());
    return () => clearTimeout(timer);
  }, [until]);
  useEffect(() => {
    if (state === "idle" || state === "wrong") field.current?.focus();
  }, [state, until]);
  async function submit() {
    if (!code || state === "busy" || state === "open" || until) return;
    move("busy");
    const ok = await matches(code).catch(() => false);
    set("");
    if (!ok) {
      if (++misses.current >= 5) hold(Date.now() + 30_000);
      move("wrong");
      return;
    }
    move("open");
    setTimeout(open, 180);
  }
  const Glyph = state === "open" ? LockOpen : Closed;
  return (
    <dialog
      ref={ref}
      className="lock"
      aria-label={pick("已锁定", "Locked")}
      onCancel={(e) => e.preventDefault()}
      // A second Escape can close a dialog regardless of cancel.
      onClose={() => {
        if (ref.current?.isConnected && isLocked()) ref.current.showModal();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key !== "Escape") return;
        e.preventDefault();
        escape?.();
      }}
      onKeyUp={(e) => e.stopPropagation()}
      onPaste={(e) => e.stopPropagation()}
      {...drag}
    >
      <form
        data-state={state}
        onAnimationEnd={() => state === "wrong" && move("idle")}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Glyph size={30} strokeWidth={1.6} aria-hidden />
        <div className="field">
          <input
            ref={field}
            type="password"
            autoComplete="off"
            aria-label={pick("密码", "Passcode")}
            disabled={!!until}
            value={code}
            onChange={(e) => set(e.target.value)}
          />
          <button
            className="icon"
            title={pick("解锁", "Unlock")}
            disabled={!code || state === "busy" || !!until}
          >
            <ArrowRight size={18} />
          </button>
        </div>
        <small role="status">
          {until
            ? pick("30 秒后重试", "Try again in 30 seconds")
            : misses.current > 0 && state !== "open"
              ? pick("密码错误", "Wrong passcode")
              : ""}
        </small>
      </form>
    </dialog>
  );
}
export function LockGate({ escape }: { escape?: () => void }) {
  return useLocked() ? <Screen escape={escape} /> : null;
}

const periods = [1, 5, 15, 30, 60, 0];
export function LockSettings() {
  const [saved, set] = useState(lockSettings);
  const [asking, ask] = useState(false);
  const [code, setCode] = useState("");
  const [again, setAgain] = useState("");
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  function store(next?: Saved) {
    if (next) localStorage.setItem(key, JSON.stringify(next));
    else {
      localStorage.removeItem(key);
      localStorage.removeItem(flag);
    }
    set(next);
    announce();
  }
  function reset() {
    ask(false);
    setCode("");
    setAgain("");
    fail("");
  }
  async function submit() {
    if (busy) return;
    if (!saved && code.length < 4)
      return fail(pick("至少 4 位", "Use at least 4 characters"));
    if (!saved && code !== again)
      return fail(pick("两次输入不一致", "Passcodes don’t match"));
    wait(true);
    try {
      if (saved) {
        if (!(await matches(code)))
          return fail(pick("密码错误", "Wrong passcode"));
        store();
      } else {
        const salt = crypto.randomUUID();
        const hash = await derive(code, salt);
        localStorage.setItem(pulse, String(Date.now()));
        store({ salt, hash, minutes: 5 });
      }
      reset();
    } catch {
      fail(t("保存失败"));
    } finally {
      wait(false);
    }
  }
  return (
    <section className="prefs-group">
      <label className="split">
        {pick("应用锁", "App lock")}
        <input
          type="checkbox"
          checked={asking ? !saved : !!saved}
          onChange={() => (asking ? reset() : ask(true))}
        />
      </label>
      {asking && (
        <form
          className="lock-setup"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <input
            className="field"
            type="password"
            autoFocus
            autoComplete="off"
            aria-label={pick("密码", "Passcode")}
            placeholder={pick("密码", "Passcode")}
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
          {!saved && (
            <input
              className="field"
              type="password"
              autoComplete="off"
              aria-label={pick("再次输入", "Repeat")}
              placeholder={pick("再次输入", "Repeat")}
              value={again}
              onChange={(e) => setAgain(e.target.value)}
            />
          )}
          <button className="primary" disabled={busy || !code}>
            {saved ? pick("关闭", "Turn off") : pick("启用", "Turn on")}
          </button>
          {error && (
            <small role="status" className="danger">
              {error}
            </small>
          )}
        </form>
      )}
      {saved && !asking && (
        <div className="split">
          <label className="row">
            {pick("闲置后锁定", "Lock when idle")}
            <select
              className="field"
              aria-label={pick("闲置后锁定", "Lock when idle")}
              value={saved.minutes}
              onChange={(e) => store({ ...saved, minutes: +e.target.value })}
            >
              {periods.map((n) => (
                <option key={n} value={n}>
                  {n
                    ? pick(`${n} 分钟`, `${n} min`)
                    : pick("仅启动时", "Only at launch")}
                </option>
              ))}
            </select>
          </label>
          <button className="subtle" onClick={lock}>
            <Closed size={15} />
            {pick("立即锁定", "Lock now")}
          </button>
        </div>
      )}
    </section>
  );
}
