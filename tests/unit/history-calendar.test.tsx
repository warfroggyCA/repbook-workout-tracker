import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  HistoryCalendar,
  HistoryDayRecordList,
} from "@/components/history/history-calendar";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
}));

type CalendarRecord = Parameters<typeof HistoryCalendar>[0]["records"][number];

function calendarSession(
  id: string,
  name: string,
  startedAtISO = "2026-07-08T21:15:00.000Z",
  calendarDateKey = startedAtISO.slice(0, 10)
): Extract<CalendarRecord, { recordType: "workout" }> {
  return {
    recordType: "workout",
    id,
    name,
    status: "completed",
    source: "tracker",
    performedTimePrecision: "instant",
    startedAtISO,
    timezone: "America/Toronto",
    calendarDateKey,
    durationMin: 45,
    durationExcluded: false,
    sets: 12,
    volume: 5000,
    hasLoadedVolume: true,
    targetOutcomes: {
      algorithmVersion: "prescription-outcome-v2",
      below: 1,
      at: 7,
      above: 2,
      unknown: 0,
      supported: 10,
      atOrAboveRate: 90,
    },
    targetDenominatorComplete: true,
    targetHitRate: 90,
    skipped: 0,
    painEvents: 0,
  };
}

function activityRecord(
  id: string,
  name: string,
  startedAtISO = "2026-07-08T22:15:00.000Z"
): Extract<CalendarRecord, { recordType: "activity" }> {
  return {
    recordType: "activity",
    id,
    name,
    activityType: "walk",
    startedAtISO,
    timezone: "America/Toronto",
    calendarDateKey: "2026-07-08",
    durationMin: 42,
    distanceKm: 3.5,
    averagePaceSecondsPerKm: 720,
    intensity: "moderate",
    elevationGainM: null,
    averageHeartRateBpm: 116,
    energyKcal: null,
    source: "manual",
  };
}

function renderCalendar(
  records: CalendarRecord[],
  initialDate = "2026-07-08",
  initialView: "month" | "week" | "year" = "month"
) {
  return renderToStaticMarkup(
    <HistoryCalendar
      records={records}
      unit="lb"
      range="all"
      initialView={initialView}
      initialDate={initialDate}
      ownerToday="2026-07-10"
    />
  );
}

describe("choosing between similar records on one day", () => {
  const render = (...records: CalendarRecord[]) => renderToStaticMarkup(
    <HistoryDayRecordList
      records={records}
      range="all"
      view="month"
      date={records[0].calendarDateKey}
      unit="lb"
    />
  );

  it("distinguishes two starts in one minute without changing the records or links", () => {
    const later = { ...calendarSession("later", "Upper body", "2026-07-08T11:05:48.000Z"), hasLoadedVolume: false };
    const earlier = { ...calendarSession("earlier", "Upper body", "2026-07-08T11:05:13.000Z"), hasLoadedVolume: false };
    const html = render(later, earlier);
    const [first, second] = html.split("</a>");
    expect(first).toContain('href="/history/later?range=all&amp;calendarView=month&amp;calendarDate=2026-07-08"');
    expect(first).toContain("7:05:48 AM");
    expect(second).toContain('href="/history/earlier?');
    expect(second).toContain("7:05:13 AM");
    expect(html).not.toContain("lb lifted");
    expect(html).not.toContain("GMT");
    expect(html).not.toContain("Record 1 of");
    expect(render(later, { ...earlier, name: "Legs" })).not.toContain("7:05:48 AM");
  });

  it("keeps a repeated local hour distinct in the recorded timezone", () => {
    const html = render(
      calendarSession("fall-a", "Upper body", "2026-11-01T05:30:00.000Z"),
      calendarSession("fall-b", "Upper body", "2026-11-01T06:30:00.000Z")
    );
    expect(html).toContain("1:30 AM GMT-04:00");
    expect(html).toContain("1:30 AM GMT-05:00");
    expect(html).not.toContain("1:30:00");
  });

  it("separates date-only choices without showing a stored time or implying chronology", () => {
    const entry = { ...calendarSession("first", "Recorded later", "2026-07-08T16:00:00.000Z"),
      source: "history_manual", performedTimePrecision: "date_only" as const };
    const html = render(entry, { ...entry, id: "second", startedAtISO: "2026-07-08T16:00:41.000Z" });
    expect(html.match(/Time unknown/g)).toHaveLength(2);
    expect(html).toContain("Record 1 of 2");
    expect(html).toContain("Record 2 of 2");
    expect(html).not.toMatch(/12:00|GMT|Earlier|Later time/);
  });

  it("numbers only the remaining ties, including apparently identical activities", () => {
    const walk = activityRecord("a", "Park walk");
    const html = render(walk, { ...walk, id: "b", distanceKm: 3.5001 },
      { ...walk, id: "c", startedAtISO: "2026-07-08T22:15:18.000Z" });
    expect(html).toContain("6:15:18 PM");
    expect(html).not.toContain("6:15:00 PM");
    expect(html).toContain("Record 1 of 3");
    expect(html).toContain("Record 2 of 3");
    expect(html).not.toContain("Record 3");
    expect(html).toContain('href="/activity/b?range=all&amp;calendarView=month&amp;calendarDate=2026-07-08"');
  });

  it("uses the values actually shown, including rounded weights, hidden values and badge text", () => {
    const a = calendarSession("a", "Strength");
    const b = { ...a, id: "b", name: "  Strength ", volume: a.volume + 0.1 };
    expect(render(a, b)).toContain("Record 1 of 2");
    expect(render(a, { ...b, volume: a.volume + 1 })).not.toContain("Record 1 of");
    expect(render(a, { ...b, painEvents: 1 })).not.toContain("Record 1 of");
    expect(render(a, { ...b, durationMin: null })).not.toContain("Record 1 of");
    const hidden = render({ ...a, hasLoadedVolume: false }, { ...b, hasLoadedVolume: false, volume: 23 });
    expect(hidden).toContain("Record 2 of 2");
    expect(hidden).not.toContain("lb lifted");
  });

  it("keeps missing or invalid time evidence visible without falling back to device time", () => {
    const html = render(
      { ...calendarSession("one", "Workout"), timezone: "not-a-zone" },
      { ...calendarSession("two", "Workout"), startedAtISO: "unavailable" }
    );
    expect(html.match(/Time unknown/g)).toHaveLength(2);
    expect(html).not.toContain("Invalid Date");
    expect(html).toContain("Record 2 of 2");
  });
});

describe("HistoryCalendar date actions", () => {
  it("omits unavailable loaded volume without hiding a known zero", () => {
    const render = (hasLoadedVolume: boolean) => renderToStaticMarkup(
      <HistoryDayRecordList
        records={[{ ...calendarSession("one", "Workout"), volume: 0, hasLoadedVolume }]}
        range="all"
        view="month"
        date="2026-07-08"
        unit="lb"
      />,
    );
    expect(render(false)).not.toContain("0 lb");
    expect(render(false)).toContain("12 sets");
    expect(render(true)).toContain("0 lb lifted");
  });

  it.each([
    ["month", "2026-07-08", "2026-06-28", "2026-07-04"],
    ["week", "2026-07-08", "2026-07-05", "2026-07-11"],
    ["month", "2026-03-01", "2026-03-01", "2026-03-07"],
    ["week", "2026-01-01", "2025-12-28", "2026-01-03"],
  ] as const)("aligns %s at %s from Sunday through Saturday", (view, anchor, sunday, saturday) => {
    const html = renderCalendar([], anchor, view);
    const dates = [...html.matchAll(/(?:data-calendar-date|dateTime)="([0-9-]+)"/g)].map((match) => match[1]);
    expect(dates[0]).toBe(sunday);
    expect(dates[6]).toBe(saturday);
    // At larger text sizes the third letter can be screen-reader only.
    const text = html.replace(/<\/?span\b[^>]*>/g, "");
    const headings = [...text.matchAll(/>(Sun|Mon|Tue|Wed|Thu|Fri|Sat)<\/div>/g)].map((match) => match[1]);
    expect(headings).toEqual(["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]);
  });

  it("aligns the year view's January grid with Thursday in the fifth column", () => {
    const html = renderCalendar([], "2026-01-01", "year");
    const beforeJanuaryFirst = html.split('data-calendar-date="2026-01-01"')[0];
    expect(beforeJanuaryFirst.match(/<span aria-hidden="true"><\/span>/g)).toHaveLength(4);
  });

  it("keeps the calendar heading and controls without the redundant instructions", () => {
    const html = renderCalendar([calendarSession("workout-one", "Day One")]);

    expect(html).toContain("<h2>Training calendar</h2>");
    expect(html).toContain("Today");
    expect(html).not.toContain(
      "One record opens directly; multiple records open a chooser",
    );
  });

  it("places a workout on its recorded local date instead of its UTC date", () => {
    const html = renderCalendar(
      [
        calendarSession(
          "late-workout",
          "Late workout",
          "2026-01-01T01:00:00.000Z",
          "2025-12-31"
        ),
      ],
      "2025-12-31"
    );

    expect(html).toContain(
      'href="/history/late-workout?range=all&amp;calendarView=month&amp;calendarDate=2025-12-31"'
    );
    expect(html).not.toContain(
      'href="/history/late-workout?range=all&amp;calendarView=month&amp;calendarDate=2026-01-01"'
    );
  });

  it("renders a single-workout date as a direct detail link", () => {
    const html = renderCalendar([calendarSession("workout-one", "Day One")]);

    expect(html).toContain(
      'href="/history/workout-one?range=all&amp;calendarView=month&amp;calendarDate=2026-07-08"'
    );
    expect(html).toContain(": Open Day One");
  });

  it("renders a multiple-workout date as a chooser button", () => {
    const html = renderCalendar([
      calendarSession("workout-one", "Day One"),
      calendarSession("workout-two", "Day Two", "2026-07-08T23:15:00.000Z"),
    ]);

    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain("Choose from 2 records");
    expect(html).not.toContain('href="/history/workout-one?');
    expect(html).not.toContain('href="/history/workout-two?');
  });

  it("renders past empty dates as workout-or-activity chooser actions", () => {
    const html = renderCalendar([calendarSession("workout-one", "Day One")]);

    expect(html).toContain(
      "Tuesday, July 7, 2026: Add a workout or activity"
    );
    expect(html).toContain('aria-haspopup="dialog"');
  });

  it("routes an empty owner-today date to Today and keeps future dates inert", () => {
    const html = renderCalendar([calendarSession("workout-one", "Day One")]);

    expect(html).toContain('href="/today"');
    expect(html).toContain("Friday, July 10, 2026: Open Today to record a workout");
    expect(html).toContain("Saturday, July 11, 2026: No history");
  });

  it.each(["week", "year"] as const)(
    "keeps past empty dates actionable and future dates inert in %s view",
    (view) => {
      const html = renderCalendar(
        [calendarSession("workout-one", "Day One")],
        "2026-07-08",
        view
      );

      expect(html).toContain(
        "Tuesday, July 7, 2026: Add a workout or activity",
      );
      expect(html).toContain("Saturday, July 11, 2026: No history");
      expect(html).toContain('href="/today"');
    }
  );

  it("renders a single activity as a direct activity link", () => {
    const html = renderCalendar([
      activityRecord("activity-one", "Evening power walk"),
    ]);

    expect(html).toContain(
      'href="/activity/activity-one?range=all&amp;calendarView=month&amp;calendarDate=2026-07-08"'
    );
    expect(html).toContain(": Open Evening power walk");
  });

  it("uses one chooser for a workout and activity on the same date", () => {
    const html = renderCalendar([
      calendarSession("workout-one", "Strength day"),
      activityRecord("activity-one", "Evening walk"),
    ]);

    expect(html).toContain("Choose from 2 records");
    const list = renderToStaticMarkup(
      <HistoryDayRecordList
        records={[
          calendarSession("workout-one", "Strength day"),
          activityRecord("activity-one", "Evening walk"),
        ]}
        range="all"
        view="month"
        date="2026-07-08"
        unit="lb"
      />
    );
    expect(list).toContain("Evening walk");
    expect(list).toContain("Workout");
    expect(list).toContain("Walk");
  });

  it("formats workout time in the retained workout timezone", () => {
    const workout = {
      ...calendarSession(
        "travel-workout",
        "Travel workout",
        "2026-07-08T01:15:00.000Z",
      ),
      timezone: "Pacific/Kiritimati",
    } satisfies Extract<CalendarRecord, { recordType: "workout" }>;
    const list = renderToStaticMarkup(
      <HistoryDayRecordList
        records={[workout]}
        range="all"
        view="month"
        date="2026-07-08"
        unit="lb"
      />,
    );

    expect(list).toContain("3:15 PM");
  });

  it("labels date-only retrospective records without exposing the storage anchor", () => {
    const retrospective = {
      ...calendarSession(
        "retrospective-one",
        "Recorded later",
        "2026-07-08T16:00:00.000Z",
      ),
      source: "history_manual",
      performedTimePrecision: "date_only",
    } satisfies Extract<CalendarRecord, { recordType: "workout" }>;
    const list = renderToStaticMarkup(
      <HistoryDayRecordList
        records={[retrospective]}
        range="all"
        view="month"
        date="2026-07-08"
        unit="lb"
      />,
    );

    expect(list).toContain("Entered later");
    expect(list).toContain("Time unknown");
    expect(list).not.toContain("12:00");
  });
});
