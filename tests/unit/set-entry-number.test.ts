import { describe, expect, it } from "vitest";
import { entryMeasureError, parseEntryMeasure } from "@/lib/set-entry-number";

describe("active set measurements", () => {
  it.each([
    ["weight", "2000", "2000,01", "Enter a weight of 2,000 or less."],
    ["reps", "100", "101", "Enter 100 reps or fewer."],
    ["distanceKm", "10000", "10000.1", "Enter a distance of 10,000 km or less."],
    ["durationSeconds", "604800", "604801", "Enter a duration of 604,800 seconds or less."],
  ] as const)("checks the %s limit without rounding or clamping the edit", (field, limit, over, message) => {
    expect(parseEntryMeasure(field, limit)).toBe(Number(limit));
    expect(entryMeasureError(field, limit)).toBeNull();
    expect(parseEntryMeasure(field, over)).toBeNull();
    expect(entryMeasureError(field, over)).toBe(message);
    // A stepper or suggested value may have no text buffer.
    expect(entryMeasureError(field, undefined, Number(limit))).toBeNull();
    expect(entryMeasureError(field, undefined, Number(limit) + 1)).toBe(message);
  });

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
