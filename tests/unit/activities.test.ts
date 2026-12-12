import { describe, expect, it } from "vitest";
import {
  activityFingerprint,
  activityInputSchema,
  normalizeActivityInput,
  recentNamedActivityPresets,
} from "@/services/activities";
import type { ActivityInput } from "@/lib/activities";
import {
  activityDateKey,
  dateTimeLocalInZoneToDate,
  formatActivityDuration,
  formatActivityDurationInput,
  formatActivitySpeed,
  formatDateTimeLocalInZone,
  parseActivityDurationInput,
  parseActivityDurationParts,
  resolveActivityStart,
} from "@/lib/activities";

const now = new Date("2026-07-10T18:00:00.000Z");

type LegacyActivityInput = Extract<ActivityInput, { durationMinutes: number }>;

function input(
  overrides: Partial<Omit<LegacyActivityInput, "durationMinutes">> = {},
): LegacyActivityInput {
  return {
    activityType: "walk",
    title: "Power walk",
    startedAtISO: "2026-07-10T14:00:00.000Z",
    timezone: "America/Toronto",
    durationMinutes: 42,
    distanceValue: 3.5,
    distanceUnit: "km",
    intensity: "moderate",
    elevationValue: 120,
    elevationUnit: "ft",
    averageHeartRateBpm: 116,
    energyKcal: 280,
    notes: "Steady effort.",
    ...overrides,
  };
}

describe("manual health activities", () => {
  it("preserves seconds and the recorded instant on either side of a repeated hour", () => {
    for (const original of ["2026-11-01T05:30:12.040Z", "2026-11-01T06:30:27.345Z"]) {
      const start = resolveActivityStart("2026-11-01T01:30", "America/Toronto", original);
      expect(start).toEqual({ outcome: "unique", instant: new Date(original) });
    }
  });

  it("refuses guessed offsets for new or changed times, gaps and invalid dates", () => {
    const zone = "America/Toronto";
    expect(resolveActivityStart("2026-11-01T01:30", zone, "2026-11-01T06:31:00Z")).toEqual({
      outcome: "ambiguous",
      earlier: new Date("2026-11-01T05:30:00Z"),
      later: new Date("2026-11-01T06:30:00Z"),
    });
    expect(dateTimeLocalInZoneToDate("2026-11-01T01:30", zone)).toBeNull();
    expect(resolveActivityStart("2026-03-08T02:30", zone)).toEqual({ outcome: "nonexistent" });
    expect(resolveActivityStart("2026-02-29T12:00", zone)).toBeNull();
    expect(resolveActivityStart("2026-01-01T12:00", "invalid")).toBeNull();
    expect(resolveActivityStart("2026-01-01T00:05", "Asia/Kathmandu")).toEqual({
      outcome: "unique", instant: new Date("2025-12-31T18:20:00Z"),
    });
  });

  it("normalizes duration, distance, pace, elevation, and provenance", () => {
    const activity = normalizeActivityInput(input(), now);

    expect(activity.durationSeconds).toBe(2520);
    expect(activity.distanceKm).toBe(3.5);
    expect(activity.averagePaceSecondsPerKm).toBe(720);
    expect(activity.elevationGainM).toBeCloseTo(36.576);
    expect(activity.originalMetrics).toEqual({
      distanceValue: 3.5,
      distanceUnit: "km",
      elevationValue: 120,
      elevationUnit: "ft",
    });
    expect(activity.source).toBe("manual");
  });

  it("preserves an exact minute-and-second duration without changing legacy minute input", () => {
    const base = input();
    const precise = normalizeActivityInput(
      {
        ...base,
        durationMinutes: undefined,
        durationSeconds: 2_235,
        distanceValue: 3.6,
      } satisfies ActivityInput,
      now,
    );

    expect(precise.durationSeconds).toBe(2_235);
    expect(precise.averagePaceSecondsPerKm).toBeCloseTo(620.833333);
    expect(formatActivityDuration(precise.durationSeconds)).toBe(
      "37 min 15 sec",
    );
    expect(formatActivityDurationInput(precise.durationSeconds)).toBe("37:15");
    expect(parseActivityDurationInput("37:15")).toBe(2_235);
    expect(parseActivityDurationInput("37")).toBe(2_220);
    expect(parseActivityDurationInput("37:75")).toBeNull();
    expect(parseActivityDurationParts("42", "30")).toBe(2_550);
    expect(parseActivityDurationParts("42", "")).toBe(2_520);
    expect(parseActivityDurationParts("0", "30")).toBe(30);
    expect(parseActivityDurationParts("42", "60")).toBeNull();
    expect(parseActivityDurationParts("10080", "1")).toBeNull();
    expect(normalizeActivityInput(input(), now).durationSeconds).toBe(2_520);
  });

  it("rejects ambiguous activity duration representations", () => {
    expect(
      activityInputSchema.safeParse({
        ...input(),
        durationSeconds: 2_235,
      }).success,
    ).toBe(false);
  });

  it("converts miles to kilometers without losing the entered measurement", () => {
    const activity = normalizeActivityInput(
      input({ distanceValue: 2, distanceUnit: "mi" }),
      now
    );

    expect(activity.distanceKm).toBeCloseTo(3.218688);
    expect(activity.originalMetrics).toMatchObject({
      distanceValue: 2,
      distanceUnit: "mi",
    });
  });

  it("rejects future activities and implausible measurements", () => {
    expect(() =>
      normalizeActivityInput(
        input({ startedAtISO: "2026-07-11T14:00:00.000Z" }),
        now
      )
    ).toThrow("future");
    expect(
      activityInputSchema.safeParse(input({ averageHeartRateBpm: 300 })).success
    ).toBe(false);
  });

  it("uses stable identity fields and ignores editable notes and titles", () => {
    const first = normalizeActivityInput(input(), now);
    const second = normalizeActivityInput(
      input({ title: "Evening walk", notes: "Different note" }),
      now
    );

    expect(first.fingerprint).toBe(second.fingerprint);
    expect(first.fingerprint).toBe(
      activityFingerprint({
        activityType: first.activityType,
        startedAt: first.startedAt,
        durationSeconds: first.durationSeconds,
        distanceKm: first.distanceKm,
      })
    );
  });

  it("can present the same normalized pace as cycling speed", () => {
    expect(formatActivitySpeed(180)).toBe("20.0 km/h");
  });

  it("offers recent named manual activities without copying measurements", () => {
    expect(recentNamedActivityPresets([
      { activityType: "walk", title: " Power   Walk " },
      { activityType: "walk", title: "power walk" },
      { activityType: "hike", title: "Power Walk" },
      { activityType: "unknown", title: "Unsupported" },
      { activityType: "run", title: null },
    ])).toEqual([
      { activityType: "walk", title: "Power Walk" },
      { activityType: "hike", title: "Power Walk" },
    ]);
  });

  it("round-trips the recorded wall time and date in its own timezone", () => {
    const instant = dateTimeLocalInZoneToDate(
      "2026-03-30T21:00",
      "America/Toronto"
    );

    expect(instant?.toISOString()).toBe("2026-03-31T01:00:00.000Z");
    expect(
      formatDateTimeLocalInZone(instant!, "America/Toronto")
    ).toBe("2026-03-30T21:00");
    expect(activityDateKey(instant!, "America/Toronto")).toBe("2026-03-30");
  });

  it("rejects a local time that does not exist during daylight saving change", () => {
    expect(
      dateTimeLocalInZoneToDate("2026-03-08T02:30", "America/Toronto")
    ).toBeNull();
  });
});
