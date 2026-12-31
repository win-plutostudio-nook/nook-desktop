import type { DragEvent } from "react";
// Files dropped outside a drop target are ignored instead of replacing the page.
const carriesFiles = (e: { dataTransfer: DataTransfer | null }) =>
  !!e.dataTransfer?.types.includes("Files");
export function guardDrops() {
  for (const type of ["dragover", "drop"])
    window.addEventListener(type, (e) => {
      const d = e as globalThis.DragEvent;
      if (!carriesFiles(d) || d.defaultPrevented) return;
      e.preventDefault();
      d.dataTransfer!.dropEffect = "none";
    });
}
/** Drop handlers that pass dropped files on, like pasting them. */
export function dropFiles(
  take: (files: File[], e: DragEvent) => void,
  over?: (on: boolean) => void,
) {
  return {
    onDragOver(e: DragEvent) {
      if (!carriesFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      over?.(true);
    },
    onDragLeave(e: DragEvent) {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null))
        over?.(false);
    },
    onDrop(e: DragEvent) {
      if (!carriesFiles(e)) return;
      e.preventDefault();
      over?.(false);
      const files = Array.from(e.dataTransfer.files);
      if (files.length) take(files, e);
    },
  };
}
