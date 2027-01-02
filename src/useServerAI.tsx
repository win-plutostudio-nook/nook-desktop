import { useCallback, useEffect, useRef, useState } from "react";
import type { ServerAI } from "nook-ai-core/server";
import { loadServerAI } from "./serverAI";

export type ServerState = {
  config?: ServerAI;
  failed: boolean;
  reload: () => void;
};
/**
 * The paired server's AI, for display. It never joins the saved settings.
 * The app owns it, so a fresh answer also redraws the brief and meetings.
 */
export function useServerAI(wanted: boolean, link: string): ServerState {
  const [state, set] = useState<{ config?: ServerAI; failed: boolean }>({
    failed: false,
  });
  const turn = useRef(0);
  const reload = useCallback(() => {
    const mine = ++turn.current;
    set((old) => ({ ...old, failed: false }));
    loadServerAI().then(
      (config) => mine === turn.current && set({ config, failed: false }),
      () => mine === turn.current && set({ failed: true }),
    );
  }, []);
  useEffect(() => {
    if (!wanted) return;
    reload();
    return () => {
      turn.current++;
      set({ failed: false });
    };
  }, [wanted, link]);
  return { ...state, reload };
}
