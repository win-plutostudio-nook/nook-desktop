import { Flag, ChevronDown } from "lucide-react";
import type { Task } from "./model";
import { t } from "./i18n";
export function Priority({
  value,
  change,
}: {
  value: Task["priority"];
  change: (v: Task["priority"]) => void;
}) {
  return (
    <label className={"priority nk-p" + value}>
      <Flag size={14} />P{value}
      <ChevronDown size={12} />
      <select
        aria-label={t("优先级")}
        value={value}
        onChange={(e) => change(+e.target.value as Task["priority"])}
      >
        {[0, 1, 2, 3].map((n) => (
          <option key={n} value={n}>
            P{n}
          </option>
        ))}
      </select>
    </label>
  );
}
