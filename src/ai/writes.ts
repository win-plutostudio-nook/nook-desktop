import { submitBatch as submit, type Submission } from "nook-ai-core/ai/writes";
import type { Props } from "../model";
export * from "nook-ai-core/ai/writes";

// The preview may have originated in a separate Quick Ask window.
// Resolve grants again in the committing window. Never store the server view.
export async function submitBatch(
  commit: NonNullable<Props["commitData"]>,
  request: Submission,
) {
  if (!request.serverRevision) return submit(commit, request);
  const { loadServerAI, effectiveAI } = await import("../serverAI");
  if ((await loadServerAI()).revision !== request.serverRevision)
    throw Error("AI access changed");
  return submit(
    (fn) =>
      commit((data) => {
        const view = {
          ...data,
          settings: { ...data.settings, ai: effectiveAI(data.settings.ai) },
        };
        fn(view);
        const { settings, ...records } = view;
        Object.assign(data, records);
      }),
    request,
  );
}
