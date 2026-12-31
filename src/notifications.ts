import { invoke } from "@tauri-apps/api/core";

export type NotificationStatus = "allowed" | "denied" | "prompt" | "unknown";

// A task save and the settings row can race while the system sheet is open.
let asking: Promise<NotificationStatus> | undefined;
export function notificationStatus(request = false) {
  if (asking) return asking;
  const result = invoke<NotificationStatus>("notification_status", { request });
  if (!request) return result;
  asking = result.finally(() => {
    asking = undefined;
  });
  return asking;
}
