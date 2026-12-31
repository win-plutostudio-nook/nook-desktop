import { getCurrentWindow } from "@tauri-apps/api/window";
import { mac } from "./storage";

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
// Requests run in order, so closing during a switch still restores the window.
let queue: Promise<unknown> = Promise.resolve();
function next<T>(work: () => Promise<T>) {
  const result = queue.then(work);
  queue = result.catch(() => {});
  return result;
}
export const isFullscreen = () => next(() => getCurrentWindow().isFullscreen());
/** Switch the main window, then wait until the system has done so. */
export const setFullscreen = (on: boolean) =>
  next(async () => {
    const view = getCurrentWindow();
    await view.setFullscreen(on);
    for (let i = 0; i < 30; i++) {
      if ((await view.isFullscreen()) === on) return;
      await pause(50);
    }
    throw Error("Fullscreen unchanged");
  });
/** Hiding a macOS window mid-animation would strand its empty Space. */
export const fullscreenSettled = async (wasOpen: boolean) => {
  await queue;
  if (mac && wasOpen) await pause(800);
};
