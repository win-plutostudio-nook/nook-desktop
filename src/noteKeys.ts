/** Edits a field as if typed, so its own undo still works. */
function type(field: HTMLTextAreaElement, text: string) {
  field.focus();
  const [from, to] = [field.selectionStart, field.selectionEnd];
  if (!text && from === to) return;
  if (document.execCommand(text ? "insertText" : "delete", false, text)) return;
  field.setRangeText(text, from, to, "end");
  field.dispatchEvent(new Event("input", { bubbles: true }));
}
const fenced = (before: string) =>
  (before.match(/^ {0,3}(?:```|~~~)/gm)?.length ?? 0) % 2 === 1;
const marker = /^([ \t]*(?:>[ \t]?)*)([-*+]|(\d{1,9})([.)]))( +)(\[[ xX]\] +)?/;

/** Enter inside a list starts the next row; on an empty row it ends the list. */
export function continueList(field: HTMLTextAreaElement) {
  const { value, selectionStart: from, selectionEnd: to } = field;
  const line = value.lastIndexOf("\n", from - 1) + 1;
  const row = marker.exec(value.slice(line));
  if (!row || from < line + row[0].length || fenced(value.slice(0, line)))
    return false;
  const eol = value.indexOf("\n", from);
  const rest = value.slice(line + row[0].length, eol < 0 ? undefined : eol);
  if (from === to && !rest.trim()) {
    field.setSelectionRange(line, from);
    type(field, "");
    return true;
  }
  const [, indent, bullet, number, dot, gap, box] = row;
  type(
    field,
    "\n" +
      indent +
      (number ? +number + 1 + dot : bullet) +
      gap +
      (box ? "[ ] " : ""),
  );
  return true;
}

/** Turns the selected lines into checklist rows, or back into plain ones. */
export function checkLines(field: HTMLTextAreaElement) {
  const { value, selectionStart: from, selectionEnd: to } = field;
  const line = value.lastIndexOf("\n", from - 1) + 1;
  const eol = value.indexOf("\n", to);
  const end = eol < 0 ? value.length : eol;
  const rows = value.slice(line, end).split("\n");
  const filled = rows.filter((r) => r.trim());
  const undo = filled.length > 0 && filled.every((r) => marker.exec(r)?.[6]);
  const next = rows
    .map((row) => {
      if (!row.trim() && rows.length > 1) return row;
      const found = marker.exec(row);
      if (undo) return row.replace(marker, "$1");
      if (found?.[6]) return row;
      if (found) return found[0] + "[ ] " + row.slice(found[0].length);
      const indent = /^\s*/.exec(row)![0];
      return indent + "- [ ] " + row.slice(indent.length);
    })
    .join("\n");
  // Straight after a paragraph's last line is still a list, so no gap needed.
  field.setSelectionRange(line, end);
  type(field, next);
}
