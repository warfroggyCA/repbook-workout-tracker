import { describe, expect, it } from "vitest";
import { formatRelativeDay, formatRelativeLocalDate } from "@/lib/dates";

describe("formatRelativeDay", () => {
  it("keeps future events distinct from today across DST and year changes", () => {
    expect(formatRelativeLocalDate("2027-01-01", "2026-12-31")).toBe("tomorrow");
    expect(formatRelativeLocalDate("2026-11-02", "2026-10-31")).toBe("in 2 days");
    expect(formatRelativeLocalDate("2026-03-12", "2026-03-06")).toBe("in 6 days");
    expect(formatRelativeLocalDate("2027-01-03", "2026-12-27")).toContain("2027");
    expect(formatRelativeDay(new Date("2026-03-09T04:15Z"), "America/Toronto",
      new Date("2026-03-08T05:15Z"))).toBe("tomorrow");
  });

  it("uses the profile timezone across a UTC date boundary", () => {
    const now = new Date("2026-07-14T00:30:00.000Z");
    const recorded = new Date("2026-07-13T22:30:00.000Z");

    expect(formatRelativeDay(recorded, "America/Toronto", now)).toBe("today");
    expect(formatRelativeDay(recorded, "Europe/London", now)).toBe("yesterday");
  });

  it("uses the intended 0, 1, 6, and 7 day relative-date boundaries", () => {
    expect(formatRelativeLocalDate("2026-07-18", "2026-07-18")).toBe("today");
    expect(formatRelativeLocalDate("2026-07-17", "2026-07-18")).toBe("yesterday");
    expect(formatRelativeLocalDate("2026-07-12", "2026-07-18")).toBe("6 days ago");
    expect(formatRelativeLocalDate("2026-07-11", "2026-07-18")).not.toContain("days ago");
  });
});
