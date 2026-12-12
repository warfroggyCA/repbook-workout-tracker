import { SET_MEASURE_MAX } from "@/lib/set-metric-semantics";

export type EntryMeasure = keyof typeof SET_MEASURE_MAX;

// Keep the edit buffer separate from the number used for equipment guidance.
// A partial or malformed edit must never fall back to a previous measurement.
function parseNumber(field: EntryMeasure, text: string) {
  if (text === "") return null;
  const decimal = field === "weight" || field === "distanceKm";
  if (!(decimal ? /^\d*(?:[.,]\d+)?$/ : /^\d+$/).test(text)) return null;
  const value = Number(text.replace(",", "."));
  return Number.isFinite(value) ? value : null;
}

export function parseEntryMeasure(field: EntryMeasure, text: string) {
  const value = parseNumber(field, text);
  return value != null && value <= SET_MEASURE_MAX[field] ? value : null;
}

export function entryMeasureError(
  field: EntryMeasure,
  text: string | undefined,
  // Steppers and suggestions can supply a number without a text buffer.
  numericValue?: number | null,
) {
  if (text === "") return null;
  const value = text == null ? numericValue : parseNumber(field, text);
  if (value != null && value > SET_MEASURE_MAX[field]) {
    const limit = SET_MEASURE_MAX[field].toLocaleString("en-US");
    switch (field) {
      case "weight": return `Enter a weight of ${limit} or less.`;
      case "reps": return `Enter ${limit} reps or fewer.`;
      case "distanceKm": return `Enter a distance of ${limit} km or less.`;
      case "durationSeconds": return `Enter a duration of ${limit} seconds or less.`;
    }
  }
  if (text == null || value != null) return null;
  switch (field) {
    case "weight": return "Enter a load like 25 or 22.5.";
    case "distanceKm": return "Enter a distance like 1.2 km. Use numbers only.";
    case "reps": return "Enter a whole number of reps.";
    case "durationSeconds": return "Enter a whole number of seconds.";
  }
}
