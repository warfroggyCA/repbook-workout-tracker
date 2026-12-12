import { describe, expect, it } from "vitest";
import { entryMeasureError, parseEntryMeasure } from "@/lib/set-entry-number";

describe("active set measurements", () => {
  it.each(["weight", "distanceKm"] as const)("keeps decimal %s edits separate from malformed input", field => {
    expect(parseEntryMeasure(field, "92.5")).toBe(92.5);
    expect(parseEntryMeasure(field, "92,5")).toBe(92.5);
    expect(parseEntryMeasure(field, ".25")).toBe(0.25);
    expect(parseEntryMeasure(field, "0")).toBe(0);
    expect(parseEntryMeasure(field, "")).toBeNull();
    expect(entryMeasureError(field, "")).toBeNull();
    for (const text of [" ", ".", "92.", ",", "-1", "NaN", "Infinity", "10 lb", "1.2.3", "1,2.3", "1e2", "0x10", "9".repeat(400)]) {
      expect(parseEntryMeasure(field, text)).toBeNull();
      expect(entryMeasureError(field, text)).toBeTruthy();
    }
  });
  it.each(["reps", "durationSeconds"] as const)("rejects fractional or malformed %s", field => {
    expect(parseEntryMeasure(field, "09")).toBe(9);
    expect(entryMeasureError(field, "1.5")).toBeTruthy();
    expect(entryMeasureError(field, "12x")).toBeTruthy();
  });
});
