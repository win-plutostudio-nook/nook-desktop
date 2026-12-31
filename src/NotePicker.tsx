import { useState } from "react";
import { FileText, ListTodo, Plus } from "lucide-react";
import { remaining, visible } from "./checklist";
import { Modal } from "./Content";
import { pick, t } from "./i18n";
import type { Props } from "./model";
import { digest } from "./noteDigest";

const listed = /^\s*(?:[-*+]|\d{1,9}[.)])\s+\[[ xX]\]\s/m;
/** Chooses the note whose checklist takes an item, or names a new one. */
export default function NotePicker({
  p,
  title,
  choose,
  close,
}: {
  p: Props;
  title: string;
  /** Without an id, a new note with this name. */
  choose: (id: string | undefined, name: string) => void;
  close: () => void;
}) {
  const [q, search] = useState("");
  const needle = q.trim().toLowerCase();
  const rows = p.data.notes
    .filter((n) => !n.deleted)
    .map((n) => ({
      n,
      name: digest(visible(n)).name,
      list: listed.test(n.body),
    }))
    .filter(
      ({ n, name }) =>
        name.toLowerCase().includes(needle) ||
        n.body.toLowerCase().includes(needle),
    )
    .sort(
      (a, b) =>
        Number(b.list) - Number(a.list) ||
        Number(b.n.pinned) - Number(a.n.pinned) ||
        b.n.updated - a.n.updated,
    );
  const fresh = q.trim() || pick("清单", "Checklist");
  return (
    <Modal title={title} close={close}>
      <input
        className="field"
        data-focus
        aria-label={t("搜索随记")}
        placeholder={t("搜索随记")}
        value={q}
        onChange={(e) => search(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
          e.preventDefault();
          if (rows[0]) choose(rows[0].n.id, rows[0].name);
          else choose(undefined, fresh);
        }}
      />
      <div className="results">
        {rows.slice(0, 60).map(({ n, name, list }) => {
          const left = list ? remaining(n) : 0;
          const Glyph = list ? ListTodo : FileText;
          return (
            <button
              className="result"
              key={n.id}
              onClick={() => choose(n.id, name)}
            >
              <Glyph size={16} />
              <span>{name}</span>
              {left > 0 && <small>{left}</small>}
            </button>
          );
        })}
        <button className="result" onClick={() => choose(undefined, fresh)}>
          <Plus size={16} />
          <span>{pick(`新建「${fresh}」`, `New “${fresh}”`)}</span>
        </button>
      </div>
    </Modal>
  );
}
