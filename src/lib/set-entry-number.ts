export type EntryMeasure = "weight" | "distanceKm" | "durationSeconds" | "reps";

// Keep the edit buffer separate from the number used for equipment guidance.
// A partial or malformed edit must never fall back to a previous measurement.
export function parseEntryMeasure(field: EntryMeasure, text: string) {
  if (text === "") return null;
  const decimal = field === "weight" || field === "distanceKm";
  if (!(decimal ? /^\d*(?:[.,]\d+)?$/ : /^\d+$/).test(text)) return null;
  const value = Number(text.replace(",", "."));
  return Number.isFinite(value) ? value : null;
}

export function entryMeasureError(field: EntryMeasure, text: string | undefined) {
  if (!text || parseEntryMeasure(field, text) != null) return null;
  switch (field) {
    case "weight": return "Enter a load like 25 or 22.5.";
    case "distanceKm": return "Enter a distance like 1.2 km. Use numbers only.";
    case "reps": return "Enter a whole number of reps.";
    case "durationSeconds": return "Enter a whole number of seconds.";
  }
}
