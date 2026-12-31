import { useState } from "react";
import {
  FileText,
  ListChecks,
  SquareCheckBig,
  CalendarDays,
  HandCoins,
  Presentation,
} from "lucide-react";
import { PlanDetails, PlanNotices, rowTitle } from "./PlanDetails";
import { alarmLabel, areas, localDay, stages, time } from "../model";
import { pick, t } from "../i18n";
import { answer } from "./run";
import type { Plan } from "./operations";
type Row = Plan["rows"][number];
const verbs = () => ({
  create: pick("新建", "Create"),
  update: pick("修改", "Edit"),
  archive: t("归档"),
  delete: t("移至回收站"),
});
function fields(x: Row["after"], plan: Plan): Record<string, string> {
  if ("scene" in x || "installments" in x || "kind" in x) return {};
  if ("day" in x)
    return {
      [pick("标题", "Title")]: x.title,
      [pick("清单", "Daily list")]: x.day,
      [pick("状态", "Status")]: x.done
        ? pick("已完成", "Done")
        : pick("未完成", "Open"),
    };
  const values: Record<string, string> = {
    [pick("标题", "Title")]: x.title ?? "",
    [pick("正文", "Text")]: x.body,
  };
  if (
    plan.rows.some(
      (r) => r.before?.id === x.id && r.before.created !== r.after.created,
    )
  )
    values[pick("创建时间", "Created")] =
      localDay(x.created) + " " + time(x.created);
  if ("stage" in x) {
    if (x.done)
      values[pick("完成时间", "Completed")] =
        localDay(x.done) + " " + time(x.done);
    Object.assign(values, {
      [t("区域")]: t(areas[x.area]) + " · P" + x.priority,
      [t("任务状态")]: t(stages[x.stage]),
      [t("截止日期")]: x.due
        ? localDay(x.due) + (x.dateOnly ? "" : " " + time(x.due))
        : "",
      [t("提醒")]: [
        ...x.reminders.map((n) => (n ? "−" + n + " min" : t("到期时"))),
        ...(x.alarmTimes ?? []).map(alarmLabel),
      ].join(", "),
      [pick("关联", "Links")]:
        x.noteIds
          ?.map((id) => {
            const n =
              plan.rows.find((r) => r.after.id === id)?.after ??
              plan.rows
                .flatMap((r) => r.linkedBefore ?? [])
                .find((n) => n.id === id);
            return (
              (n && "title" in n && n.title) ||
              (n && "body" in n && n.body.slice(0, 45)) ||
              id
            );
          })
          .join(", ") ?? "",
    });
  } else values[t("置顶")] = x.pinned ? "✓" : "";
  return values;
}
function diff(row: Row, plan: Plan) {
  const before = row.before ? fields(row.before, plan) : {};
  const now = fields(row.after, plan);
  return Object.entries(now)
    .filter(([key, value]) => (before[key] ?? "") !== value)
    .map(([key, value]) => (
      <div key={key} className="change-field">
        <small>{key}</small>
        <span>
          {before[key] && <del>{before[key]}</del>}
          {value || "—"}
        </span>
      </div>
    ));
}
export function Preview({ plan, token }: { plan: Plan; token: string }) {
  const rows = plan.rows;
  const all = rows.map((r) => r.id);
  const [ids, select] = useState(all);
  const [decline, setDecline] = useState(false);
  const [reason, why] = useState("");
  const single = rows.length === 1;
  function toggle(row: Row, on: boolean) {
    const next = new Set(ids);
    if (on) {
      next.add(row.id);
      row.dependsOn?.forEach((id) => next.add(id));
    } else {
      next.delete(row.id);
      for (const other of rows)
        if (other.dependsOn?.includes(row.id)) next.delete(other.id);
    }
    select([...next]);
  }
  const reject = () => answer(token, { selected: [], reason: reason.trim() });
  return (
    <div
      className="ai-confirm"
      role="group"
      aria-label={pick("变更预览", "Review changes")}
    >
      {!single && (
        <label className="ai-confirm-head">
          <input
            type="checkbox"
            aria-label={pick("全选", "Select all")}
            ref={(e) => {
              if (e)
                e.indeterminate = !!ids.length && ids.length !== rows.length;
            }}
            checked={ids.length === rows.length}
            onChange={(e) => select(e.target.checked ? all : [])}
          />
          <b>{pick(rows.length + " 项更改", rows.length + " changes")}</b>
        </label>
      )}
      <div className="change-list">
        {rows.map((r) => {
          const title = rowTitle(r);
          const Glyph =
            r.kind === "loan"
              ? HandCoins
              : r.kind === "board"
                ? Presentation
                : r.kind === "schedule"
                  ? CalendarDays
                  : r.kind === "task"
                    ? SquareCheckBig
                    : r.kind === "daily"
                      ? ListChecks
                      : FileText;
          return (
            <div className="change-row" key={r.id}>
              {!single && (
                <input
                  aria-label={title}
                  type="checkbox"
                  checked={ids.includes(r.id)}
                  onChange={(e) => toggle(r, e.target.checked)}
                />
              )}
              <details open={single}>
                <summary>
                  <Glyph size={15} />{" "}
                  <small className={r.action === "delete" ? "danger" : ""}>
                    {verbs()[r.action]}
                  </small>{" "}
                  <strong>{title}</strong>
                  {r.kind === "daily" && "day" in r.after && (
                    <small>
                      {" "}
                      · {pick("清单", "List")}{" "}
                      {r.before &&
                      "day" in r.before &&
                      r.before.day !== r.after.day
                        ? r.before.day + " → "
                        : ""}
                      {r.after.day}
                    </small>
                  )}
                  {r.amount !== undefined && (
                    <small>
                      {" "}
                      {r.currency} {r.amount}
                    </small>
                  )}
                  {"due" in r.after && r.after.due && (
                    <small> · {localDay(r.after.due)}</small>
                  )}
                </summary>
                {diff(r, plan)}
                {(r.kind === "loan" ||
                  r.kind === "board" ||
                  r.kind === "schedule" ||
                  !!r.sources?.length) && (
                  <PlanDetails row={r} plan={plan} notices={false} />
                )}
                {r.dependsOn?.map((id) => (
                  <small key={id}>
                    {pick("依赖随记", "Requires note")} ·{" "}
                    {rowTitle(rows.find((x) => x.id === id)!)}
                  </small>
                ))}
              </details>
              <PlanNotices row={r} />
            </div>
          );
        })}
      </div>
      {decline ? (
        <div className="modal-actions">
          <input
            className="field"
            autoFocus
            value={reason}
            placeholder={pick("原因（选填）", "Reason (optional)")}
            onChange={(e) => why(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setDecline(false);
              if (e.key === "Enter" && !e.nativeEvent.isComposing) reject();
            }}
          />
          <button className="subtle" onClick={() => setDecline(false)}>
            {t("取消")}
          </button>
          <button className="primary" onClick={reject}>
            {t("发送")}
          </button>
        </div>
      ) : (
        <div className="modal-actions">
          <button className="subtle" onClick={() => setDecline(true)}>
            {pick("退回修改", "Give feedback")}
          </button>
          <button className="subtle" onClick={reject}>
            {t("取消")}
          </button>
          <button
            className="primary"
            disabled={!ids.length}
            onClick={() => answer(token, { selected: ids })}
          >
            {single && rows[0].action === "create"
              ? t("创建")
              : pick("确认 " + ids.length + " 项", "Apply " + ids.length)}
          </button>
        </div>
      )}
    </div>
  );
}
