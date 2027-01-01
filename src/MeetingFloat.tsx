import { useEffect, useState } from "react";
import { AppWindow, ChevronDown, ChevronUp } from "lucide-react";
import { pick, setLanguage } from "./i18n";
import { isLocked } from "./Lock";
import { clock, nameless, Wave } from "./MeetingBits";
import { Captions, Translate, Transport } from "./MeetingLive";
import { controls, useMeetings } from "./meetings";
import type { Settings } from "./model";
import { readEntry } from "./storage";

// The window has no frame on any system, so its own surface moves it.
const drag = { "data-tauri-drag-region": true };
const narrow = "(max-height: 120px)";

/** The layout follows the real window, so the two never disagree. */
function useCompact() {
  const [compact, set] = useState(() => matchMedia(narrow).matches);
  useEffect(() => {
    const media = matchMedia(narrow);
    const change = () => set(media.matches);
    change();
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  return compact;
}
function useLook() {
  const [, turn] = useState(0);
  useEffect(() => {
    const dark = matchMedia("(prefers-color-scheme: dark)");
    async function look() {
      const saved = await readEntry("nook:settings").catch(() => undefined);
      const s: Partial<Settings> = saved ? JSON.parse(saved) : {};
      setLanguage(s.language);
      const theme = s.theme ?? "system";
      document.documentElement.dataset.theme =
        theme === "system" ? (dark.matches ? "dark" : "light") : theme;
      turn((n) => n + 1);
    }
    void look();
    // Changed in the main window while this one stays open.
    window.addEventListener("focus", look);
    dark.addEventListener("change", look);
    return () => {
      window.removeEventListener("focus", look);
      dark.removeEventListener("change", look);
    };
  }, []);
}
/** Recording can still be stopped while Nook is locked; the words are covered. */
function useCovered() {
  const [covered, cover] = useState(isLocked);
  useEffect(() => {
    const check = () => cover(isLocked());
    window.addEventListener("storage", check);
    return () => window.removeEventListener("storage", check);
  }, []);
  return covered;
}

export default function MeetingFloat() {
  const { live } = useMeetings();
  const compact = useCompact();
  const covered = useCovered();
  useLook();
  if (!live)
    return (
      <div className="mt-float" {...drag}>
        <p className="mt-hush" {...drag}>
          {pick("录音已结束", "Recording ended")}
        </p>
      </div>
    );
  const size = (
    <button
      className="icon"
      title={compact ? pick("展开", "Expand") : pick("收起", "Collapse")}
      aria-expanded={!compact}
      onClick={() => controls.compact(!compact)}
    >
      {compact ? <ChevronDown size={17} /> : <ChevronUp size={17} />}
    </button>
  );
  const time = (
    <time role="timer" {...drag}>
      {clock(live.duration)}
    </time>
  );
  if (compact)
    return (
      <div
        className="mt-float compact"
        data-paused={live.paused || undefined}
        {...drag}
      >
        <b className="mt-rec" aria-hidden />
        {time}
        <Wave live={live} height={30} />
        <Transport live={live} size={16} />
        {size}
      </div>
    );
  return (
    <div className="mt-float" data-paused={live.paused || undefined} {...drag}>
      <header {...drag}>
        <b className="mt-rec" aria-hidden />
        <span className="mt-float-title" {...drag}>
          {live.title || nameless()}
        </span>
        <button
          className="icon"
          title={pick("打开 Nook", "Open Nook")}
          onClick={() => controls.main()}
        >
          <AppWindow size={16} />
        </button>
        {size}
      </header>
      {covered ? (
        <p className="mt-hush" {...drag}>
          {pick("Nook 已锁定", "Nook is locked")}
        </p>
      ) : (
        <Captions live={live} plain />
      )}
      <footer {...drag}>
        {time}
        <Wave live={live} height={30} />
        <Translate
          on={live.translate}
          target={live.target}
          change={controls.translate}
        />
        <Transport live={live} size={17} />
      </footer>
    </div>
  );
}
