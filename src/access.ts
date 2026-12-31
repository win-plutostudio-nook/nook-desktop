import { pick } from "./i18n";
import { visible } from "./checklist";
import type { AISettings, Data, Module, QuickRef } from "./model";
import { read } from "./drawing/scene";
import { currentSlot } from "./planner";
import { localDay, time } from "./model";

// Automatic brief access and explicit chat access are separate grants.
export function allowed(
  ai: AISettings,
  module: Module,
  mode: "chat" | "brief",
) {
  return (
    ai.access?.[module]?.[mode] ??
    (module !== "repayments" &&
      (mode === "chat" || (module !== "notes" && module !== "boards")))
  );
}

const selections = new Set<QuickRef[]>();
export function setQuickRefs(refs: QuickRef[]) {
  selections.add(refs);
  return () => {
    selections.delete(refs);
  };
}
export function selectedRefs() {
  return [...selections].at(-1) ?? [];
}

// Resolve frozen identifiers against the latest data and permissions each send.
// References never expand into unrelated records, images, secrets or chat history.
export function quickContext(data: Data, refs: QuickRef[]) {
  const rows: { ref: QuickRef; title: string; text: string }[] = [];
  const access = (module: Module) => allowed(data.settings.ai, module, "chat");
  for (const ref of refs) {
    const match = (r: { id: string; deleted?: number }) =>
      r.id === ref.id && !r.deleted;
    const add = (title: string, details: unknown) =>
      rows.push({
        ref,
        title,
        text: JSON.stringify({ ...ref, title, details }).slice(0, 16000),
      });
    switch (ref.kind) {
      case "date":
        if (/^\d{4}-\d\d-\d\d$/.test(ref.id)) add(ref.id, ref.id);
        break;
      case "task": {
        const task = data.tasks.find(match);
        if (task && access(task.area))
          add(task.title, {
            area: task.area,
            stage: task.stage,
            body: task.body,
            due: task.due
              ? localDay(task.due) + (task.dateOnly ? "" : "T" + time(task.due))
              : undefined,
          });
        break;
      }
      case "note": {
        const n = data.notes.find(match);
        if (n && access("notes")) {
          const { title, body } = visible(n);
          add(title || body.slice(0, 40) || pick("随记", "Note"), body);
        }
        break;
      }
      case "board": {
        const b = data.boards.find(match);
        if (b && access("boards"))
          add(
            b.name,
            read(b.scene)
              .items.filter(
                (i) =>
                  !["image", "schedule", "task", "note"].includes(i.kind) &&
                  i.value &&
                  (!ref.shapeIds || ref.shapeIds.includes(i.id)),
              )
              .map((i) => i.value),
          );
        break;
      }
      case "schedule": {
        const s = data.schedule.find(match);
        if (s && access("calendar"))
          add(currentSlot(s).title, {
            ...currentSlot(s),
            type: s.kind,
            repeat: s.repeat,
          });
        break;
      }
      case "loan": {
        const loan = data.loans.find(match);
        if (loan && access("repayments"))
          add(loan.platform + " · " + loan.title, {
            ...loan,
            amountUnit: "hundredths",
          });
        break;
      }
    }
  }
  return rows;
}
