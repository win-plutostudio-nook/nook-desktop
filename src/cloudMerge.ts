import type { Data } from "./model";
export const synced = [
  "daily",
  "tasks",
  "notes",
  "boards",
  "schedule",
  "loans",
  "items",
  "meetings",
] as const;
type Row = { id: string };
export class Overlap extends Error {}
export function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const x = a as Record<string, unknown>,
    y = b as Record<string, unknown>;
  // An undefined field is dropped when saved, so it equals a missing one.
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].every((k) =>
    same(x[k], y[k]),
  );
}
const byId = (rows: readonly Row[]) => new Map(rows.map((r) => [r.id, r]));
/**
 * Carry what a sync changed (base -> next) onto the live data, keeping edits
 * made while it ran. Throws Overlap when one row changed on both sides.
 */
export function merge(live: Data, base: Data, next: Data): Partial<Data> {
  const patch: Record<string, Row[]> = {};
  for (const kind of synced) {
    const now: readonly Row[] = live[kind],
      from: readonly Row[] = base[kind],
      to: readonly Row[] = next[kind];
    if (to === from) continue;
    if (now === from) {
      if (!same(from, to)) patch[kind] = [...to];
      continue;
    }
    const before = byId(from),
      after = byId(to),
      current = byId(now);
    const changed = new Map<string, Row | undefined>();
    for (const id of new Set([...before.keys(), ...after.keys()])) {
      const old = before.get(id),
        row = after.get(id),
        mine = current.get(id);
      if (same(old, row) || same(mine, row)) continue;
      if (!same(mine, old)) throw new Overlap("Edited during sync");
      changed.set(id, row);
    }
    if (!changed.size) continue;
    patch[kind] = [
      ...now.flatMap((r) => {
        if (!changed.has(r.id)) return [r];
        const row = changed.get(r.id);
        return row ? [row] : [];
      }),
      ...to.filter((r) => changed.has(r.id) && !current.has(r.id)),
    ];
  }
  return patch as Partial<Data>;
}
