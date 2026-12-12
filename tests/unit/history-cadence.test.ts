import { expect, it, vi } from "vitest";
import { buildTrainingCadence } from "@/lib/training-cadence";
import * as calendar from "@/lib/workout-calendar";

it("counts each completed workout once by saved local week, even across DST and empty weeks", () => {
  const weekStart = vi.spyOn(calendar, "localWeekStart");
  try {
    const sessions = [
      "2026-02-25T08:00:00-05:00", // partial first week
      "2026-03-08T01:00:00-05:00",
      "2026-03-08T23:30:00-04:00", // Monday in UTC, still Sunday in Toronto
      "2026-03-11T08:00:00-04:00", // abandoned
      "2026-03-16T09:00:00-04:00",
      "2026-03-23T09:00:00-04:00", // partial current week
    ].map((value, index) => ({
      id: String(index),
      status: index === 3 ? "abandoned" as const : "completed" as const,
      startedAt: new Date(value),
      timezone: "America/Toronto",
      localDate: value.slice(0, 10),
    }));
    const cadence = buildTrainingCadence({
      sessions: sessions.reverse(),
      rangeStartLocalDate: "2026-02-25",
      now: new Date("2026-03-24T16:00:00Z"),
      currentTimezone: "America/Toronto",
      currentWeeklyFrequency: 3,
    });
    expect(cadence.completedSessions).toBe(5);
    expect(cadence.weekly).toEqual([
      { weekStart: "2026-03-02", sessions: 2 },
      { weekStart: "2026-03-09", sessions: 0 },
      { weekStart: "2026-03-16", sessions: 1 },
    ]);
    expect(cadence.currentGapDays).toBe(1);
    expect(cadence.averageSessionsPerCompleteWeek).toBe(1);
    // A date lookup per workout, plus the two boundaries, independent of weeks shown.
    expect(weekStart.mock.calls.length).toBeLessThanOrEqual(cadence.completedSessions + 2);
  } finally {
    weekStart.mockRestore();
  }
});
