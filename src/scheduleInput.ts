// An empty field is a deliberate clear. Incomplete or invalid input must
// never clear the current deadline or reminders.
export function parseDateInput(
  raw: string,
  min = "1970-01-01",
  max = "9999-12-31",
): string | undefined {
  const value = raw.trim();
  if (!value) return "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < min || value > max)
    return undefined;
  // Compare in UTC to catch rollover (e.g. February 30) without a zone shift.
  const day = new Date(value + "T00:00:00Z");
  if (Number.isFinite(day.getTime()) && day.toISOString().startsWith(value))
    return value;
}

export function parseTimeInput(raw: string): string | undefined {
  const value = raw.trim();
  if (!value) return "";
  const parts = /^([01]?\d|2[0-3])[:：]?([0-5]\d)$/.exec(value);
  if (parts) return parts[1].padStart(2, "0") + ":" + parts[2];
}
