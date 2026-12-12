import { describe, expect, it } from "vitest";
import {
  buildHistoryHref,
  buildNewActivityHref,
  buildRetrospectiveWorkoutHref,
  buildWorkoutHistoryHref,
  firstSearchParam,
  parseHistoryCalendarDate,
  parseHistoryCalendarView,
  parseHistoryInsightLens,
  parseHistoryView,
  parseHistoryExerciseEvidenceTier,
  parseHistoryExerciseId,
  parseHistoryEvidencePage,
  historyCalendarWindow,
  historyReturnContext,
  reviewDecisionAnchor,
} from "@/lib/history-navigation";

describe("history navigation", () => {
  it("returns only to the exact Coach decision, never an arbitrary fragment", () => {
    const id = "a0000000-0000-4000-8000-000000000001";
    expect(reviewDecisionAnchor(id.toUpperCase())).toBe("recommendation-" + id);
    for (const value of [null, undefined, "", "wrong", id + "#another", id + "/workout", "https://example.com/" + id]) {
      expect(reviewDecisionAnchor(value)).toBeNull();
    }
  });

  it("retains a bounded set page through source and return links only in Exercises", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const context = {
      range: "all", view: "exercises", exerciseId: id, evidenceTier: "manual", evidencePage: `older.${id}`,
    } as const;
    expect(parseHistoryEvidencePage([`newer.${id}`, "other"])).toBe(`newer.${id}`);
    for (const input of ["", "older.-1", `after.${id}`, `older.${id}#x`, "newer.example.com"]) {
      expect(parseHistoryEvidencePage(input)).toBeNull();
    }
    const source = buildWorkoutHistoryHref(id, context, `history-set-${id}`);
    expect(source).toContain(`evidencePage=older.${id}&returnRow=history-set-${id}`);
    const back = buildHistoryHref(context, { returnRow: `history-set-${id}` });
    expect(historyReturnContext(back)).toMatchObject(context);
    expect(back).toContain(`evidencePage=older.${id}#history-set-${id}`);
    expect(buildHistoryHref({ ...context, view: "calendar" })).not.toContain("evidencePage");
  });

  it("bounds each calendar view to the dates it renders", () => {
    expect(historyCalendarWindow("week", "2026-07-13")).toEqual({
      start: "2026-07-12",
      end: "2026-07-18",
    });
    expect(historyCalendarWindow("month", "2026-07-13")).toEqual({
      start: "2026-06-28",
      end: "2026-08-08",
    });
    expect(historyCalendarWindow("week", "2026-01-01")).toEqual({
      start: "2025-12-28",
      end: "2026-01-03",
    });
    expect(historyCalendarWindow("month", "2026-11-01")).toEqual({
      start: "2026-11-01",
      end: "2026-12-12",
    });
    expect(historyCalendarWindow("year", "2026-07-13")).toEqual({
      start: "2026-01-01",
      end: "2026-12-31",
    });
  });
  it("returns to the same exercise row without changing active filters", () => {
    const id = "f1728232-4fae-4e62-8e37-0cf4aa277ff9";
    const context = { range: "all", view: "exercises", evidenceTier: "legacy" } as const;
    const base = buildHistoryHref(context);
    for (const type of ["set", "trend", "best", "comparison"]) {
      const returnRow = `history-${type}-${id}`;
      const source = buildWorkoutHistoryHref("workout", context, returnRow);
      expect(source).toContain(`&returnRow=${returnRow}`);
      expect(source.includes(`#performed-set-${id}`)).toBe(type === "set");
      const url = buildHistoryHref(context, { returnRow });
      expect(url).toBe(`${base}#${returnRow}`);
      expect(historyReturnContext(url)).toMatchObject(context);
    }
    for (const returnRow of ["/today", `history-set-${id}#other`, "history-set-NaN", `other-${id}`]) {
      expect(buildHistoryHref(context, { returnRow })).toBe(base);
      expect(buildWorkoutHistoryHref("workout", context, returnRow)).toBe(
        buildWorkoutHistoryHref("workout", context),
      );
    }
    expect(buildHistoryHref({ range: "all" }, {
      focusCalendar: true, returnRow: `history-set-${id}`,
    })).toBe("/history?range=all#history-calendar");
  });
  it("accepts only supported calendar views", () => {
    expect(parseHistoryCalendarView("week")).toBe("week");
    expect(parseHistoryCalendarView(["year", "month"])).toBe("year");
    expect(parseHistoryCalendarView("agenda")).toBe("month");
    expect(parseHistoryCalendarView(undefined)).toBe("month");
  });

  it("defaults invalid workspace views and insight lenses safely", () => {
    expect(parseHistoryView("insights")).toBe("insights");
    expect(parseHistoryView(["exercises", "calendar"])).toBe("exercises");
    expect(parseHistoryView("report")).toBe("calendar");
    expect(parseHistoryInsightLens("pain-constraints")).toBe(
      "pain-constraints",
    );
    expect(parseHistoryInsightLens("recovery")).toBe("overview");
  });

  it("parses only supported evidence filters and exact UUID identities", () => {
    expect(parseHistoryExerciseEvidenceTier("corrected")).toBe("corrected");
    expect(parseHistoryExerciseEvidenceTier("derived")).toBe("all");
    expect(parseHistoryExerciseId("11111111-1111-4111-8111-111111111111")).toBe(
      "11111111-1111-4111-8111-111111111111",
    );
    expect(parseHistoryExerciseId("Bench Press")).toBeNull();
  });

  it("accepts real date keys and rejects malformed or impossible dates", () => {
    expect(parseHistoryCalendarDate("2024-02-29")).toBe("2024-02-29");
    expect(parseHistoryCalendarDate("2026-02-29")).toBeNull();
    expect(parseHistoryCalendarDate("2026-13-01")).toBeNull();
    expect(parseHistoryCalendarDate("July 10, 2026")).toBeNull();
  });

  it("uses the first value when a query parameter is repeated", () => {
    expect(firstSearchParam(["4w", "all"])).toBe("4w");
    expect(firstSearchParam("12w")).toBe("12w");
  });

  it("builds a calendar return address with the full report context", () => {
    expect(
      buildHistoryHref(
        {
          range: "all",
          calendarView: "year",
          calendarDate: "2025-11-18",
        },
        { focusCalendar: true },
      ),
    ).toBe(
      "/history?range=all&calendarView=year&calendarDate=2025-11-18#history-calendar",
    );
  });

  it("carries the same context into a workout detail address", () => {
    expect(
      buildWorkoutHistoryHref("workout id", {
        range: "6m",
        calendarView: "week",
        calendarDate: "2026-07-10",
      }),
    ).toBe(
      "/history/workout%20id?range=6m&calendarView=week&calendarDate=2026-07-10",
    );
  });

  it("canonicalizes workspace links without leaking irrelevant lens state", () => {
    expect(
      buildHistoryHref({
        range: "12w",
        view: "insights",
        lens: "progress",
        calendarView: "month",
        calendarDate: "2026-07-10",
      }),
    ).toBe(
      "/history?range=12w&view=insights&lens=progress&calendarView=month&calendarDate=2026-07-10",
    );
    expect(
      buildWorkoutHistoryHref("workout-id", {
        range: "all",
        view: "exercises",
        exerciseId: "11111111-1111-4111-8111-111111111111",
        evidenceTier: "imported",
      }),
    ).toBe(
      "/history/workout-id?range=all&view=exercises&exerciseId=11111111-1111-4111-8111-111111111111&evidenceTier=imported",
    );
    expect(
      buildHistoryHref({
        range: "12w",
        view: "exercises",
        lens: "records",
        calendarView: "month",
        calendarDate: "2026-07-10",
      }),
    ).toBe(
      "/history?range=12w&view=exercises&calendarView=month&calendarDate=2026-07-10",
    );
    expect(
      buildHistoryHref({
        range: "12w",
        view: "calendar",
        lens: "records",
      }),
    ).toBe("/history?range=12w");
  });

  it("carries a selected past date into the retrospective workout route", () => {
    expect(
      buildRetrospectiveWorkoutHref("2026-07-08", {
        range: "all",
        calendarView: "month",
        calendarDate: "2026-07-08",
      }),
    ).toBe(
      "/history/record?range=all&calendarView=month&calendarDate=2026-07-08&date=2026-07-08",
    );
  });

  it("carries a selected past date and calendar return context into activity entry", () => {
    expect(
      buildNewActivityHref("2026-07-08", {
        range: "all",
        calendarView: "month",
        calendarDate: "2026-07-08",
      }),
    ).toBe(
      "/activity/new?range=all&calendarView=month&calendarDate=2026-07-08&date=2026-07-08",
    );
  });
});
