import { can } from "./planning";
import type { Data, Props, Module } from "../model";
import type { Call } from "./types";
import { commitPlan, type Plan } from "./operations";
export type Submission = {
  plan: Plan;
  selected: string[];
  key: string;
  calls: string[];
};
export type Outputs = Record<string, string>;
export type Ack = { id: string; outputs?: Outputs; error?: string };

// Retrying a model response can change function call IDs and JSON property order.
export async function requestKey(userId: string, calls: Call[]) {
  const bytes = new TextEncoder().encode(
    JSON.stringify(
      [userId, calls.map((c) => [c.name, JSON.parse(c.args)])],
      (_, v) =>
        v && typeof v === "object" && !Array.isArray(v)
          ? Object.fromEntries(
              Object.keys(v)
                .sort()
                .map((k) => [k, v[k]]),
            )
          : v,
    ),
  );
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (v) =>
    v.toString(16).padStart(2, "0"),
  ).join("");
}
export function savedResults(
  d: Data,
  key: string,
  ids: string[],
): Outputs | undefined {
  const entry = d.applied?.find((r) => r.key === key);
  if (entry && entry.results.length === ids.length)
    return Object.fromEntries(
      ids.map((id, i) => {
        const raw = entry.results[i];
        const result = JSON.parse(raw);
        // Old receipts predate calendar, boards, daily permissions and loan tools.
        const grants: Module[] = result.modules ?? [
          "work",
          "life",
          "notes",
          "daily",
        ];
        if (!grants.every((m) => can(d, m)))
          return [
            id,
            JSON.stringify({ saved: !!result.saved, redacted: true }),
          ];
        return [id, raw];
      }),
    );
}
export async function submitBatch(
  commit: NonNullable<Props["commitData"]>,
  request: Submission,
) {
  const { plan, selected, key, calls } = request;
  let outputs: Outputs | undefined;
  await commit((d) => {
    if (!d.settings.ai.on) throw Error("AI disabled");
    outputs = savedResults(d, key, calls);
    if (outputs) return;
    outputs = commitPlan(d, plan, selected);
    const results = calls.map((id) => outputs![id]);
    if (results.some((x) => typeof x !== "string"))
      throw Error("Incomplete change receipt");
    d.applied = [{ key, results }, ...(d.applied ?? []).slice(0, 127)];
  });
  return outputs!;
}
