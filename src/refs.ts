import type { Data, Props, QuickRef } from "./model";

/** Open whatever a brief line, a window message or a search result points at. */
export function follow(
  p: Pick<Props, "go" | "openTask">,
  { kind, id }: QuickRef,
) {
  if (kind === "task") p.openTask(id);
  else if (kind === "note") p.go("notes", id);
  else if (kind === "board") p.go("boards", id);
  else if (kind === "loan") p.go("repayments", id);
  else p.go("calendar", id);
}
export function reachable(d: Data, { kind, id }: QuickRef) {
  if (kind === "date") return /^\d{4}-\d\d-\d\d$/.test(id);
  const rows = {
    task: d.tasks,
    note: d.notes,
    board: d.boards,
    schedule: d.schedule,
    loan: d.loans,
  }[kind];
  return !!rows?.some((row) => row.id === id && !row.deleted);
}
