import { HistoryPatterns } from "@/components/history/history-patterns";
import type { HistoryPattern } from "@/lib/history-patterns";
import Link from "next/link";
import {
  CalendarDays,
  Dumbbell,
  Footprints,
  HeartPulse,
  Lightbulb,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { HistoryCalendarWorkspace } from "@/components/history/history-calendar-workspace";
import { HistoryExercisesWorkspace } from "@/components/history/history-exercises-workspace";
import { HistoryInsightsWorkspace } from "@/components/history/history-insights-workspace";
import { HistoryMoreMenu } from "@/components/history/history-more-menu";
import { HistoryRangeNav } from "@/components/history/history-range-nav";
import {
  buildHistoryHref,
  type HistoryCalendarView,
  type HistoryContext,
  type HistoryInsightLens,
  type HistoryView,
  type HistoryExerciseEvidenceTier,
} from "@/lib/history-navigation";
import { cn } from "@/lib/utils";
import type { ActivityReport } from "@/services/activity-report";
import type {
  BulkActivityArchivePreview,
  SampleHistoryArchivePreview,
} from "@/services/archive";
import {
  HISTORY_RANGES,
  type HistoryCalendarRecord,
  type HistoryRangeKey,
  type HistoryReport,
} from "@/services/history-report";

const viewOptions = [
  {
    key: "calendar",
    label: "Calendar",
    icon: CalendarDays,
  },
  {
    key: "insights",
    label: "Insights",
    icon: Lightbulb,
  },
  {
    key: "exercises",
    label: "Exercises",
    icon: Dumbbell,
  },
] as const;

export function HistoryWorkspace({
  patterns = [],
  report,
  activityReport,
  calendarRecords,
  range,
  view,
  lens,
  calendarView,
  calendarDate,
  exerciseId,
  evidenceTier,
  evidencePage,
  ownerToday,
  unit,
  testSessionCount,
  samplePreview,
  activityArchivePreview,
}: {
  patterns?: HistoryPattern[];
  report: HistoryReport | null;
  activityReport: ActivityReport | null;
  calendarRecords: HistoryCalendarRecord[] | null;
  range: HistoryRangeKey;
  view: HistoryView;
  lens: HistoryInsightLens;
  calendarView: HistoryCalendarView;
  calendarDate: string | null;
  exerciseId: string | null;
  evidenceTier: HistoryExerciseEvidenceTier;
  evidencePage?: HistoryContext["evidencePage"];
  ownerToday: string;
  unit: string;
  testSessionCount: number;
  samplePreview: SampleHistoryArchivePreview | null;
  activityArchivePreview: BulkActivityArchivePreview;
}) {
  const rangeLabel =
    HISTORY_RANGES.find((option) => option.key === range)?.label ??
    "Selected period";
  const context: HistoryContext & { range: HistoryRangeKey } = {
    range,
    view,
    lens,
    calendarView,
    calendarDate,
    exerciseId,
    evidenceTier,
    evidencePage,
  };
  return (
    <main
      data-ui-core-surface="history"
      className="athlete-workflow mx-auto flex max-w-6xl flex-col gap-5 p-4 sm:p-6 lg:p-8"
    >
      <header className="@container flex min-w-0 flex-col gap-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <h1 className="ui-page-title">History</h1>
          <div className="flex flex-wrap gap-2 sm:justify-end">
            <Button
              render={<Link href="/activity/new" />}
              nativeButton={false}
              className="min-h-11"
            >
              <Footprints className="hidden size-4 @min-[15rem]:block" aria-hidden="true" />
              Record activity
            </Button>
            <HistoryMoreMenu
              briefRange={range}
              testSessionCount={testSessionCount}
              samplePreview={samplePreview}
              activityArchivePreview={activityArchivePreview}
            />
          </div>
        </div>

        {testSessionCount > 0 && (
          <p className="-mt-3 text-xs font-medium text-primary" role="status">
            Sample history is active ({testSessionCount} workouts). Use More to
            manage it.
          </p>
        )}

        <nav
          aria-label="History views"
          data-ui-surface="inset"
          className="ui-surface @container grid grid-cols-3 gap-1 p-1"
        >
          {viewOptions.map((option) => {
            const Icon = option.icon;
            const selected = option.key === view;
            return (
              <Link
                key={option.key}
                href={buildHistoryHref({
                  ...context,
                  view: option.key,
                  lens:
                    option.key === "insights" && view === "insights"
                      ? lens
                      : "overview",
                })}
                scroll={false}
                prefetch={false}
                aria-current={selected ? "page" : undefined}
                className={cn(
                  "flex min-h-11 min-w-0 items-center justify-center gap-1.5 rounded-xl py-2 text-center text-xs font-medium transition-shadow @min-[18rem]:px-1 sm:text-sm",
                  selected
                    ? "bg-primary text-primary-foreground shadow-sm"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                <Icon className="hidden size-4 shrink-0 @min-[18rem]:block" aria-hidden="true" />
                <span className="min-w-0 [overflow-wrap:anywhere]">{option.label}</span>
              </Link>
            );
          })}
        </nav>
      </header>

      {view !== "calendar" && (
        <div className="pointer-events-none sticky top-2 z-30 flex justify-end">
          <div className="pointer-events-auto w-full rounded-xl sm:w-auto">
            <HistoryRangeNav
              options={HISTORY_RANGES}
              currentRange={range}
              context={context}
            />
          </div>
        </div>
      )}

      {view === "calendar" && calendarRecords && (
        <HistoryCalendarWorkspace
          records={calendarRecords}
          context={{ ...context, calendarView }}
          calendarDate={calendarDate}
          ownerToday={ownerToday}
          unit={unit}
        />
      )}

      {view === "calendar" && (
        <HistoryPatterns patterns={patterns} context={context} />
      )}

      {view === "insights" && report && activityReport && (
        <HistoryInsightsWorkspace
          report={report}
          activityReport={activityReport}
          lens={lens}
          context={context}
          rangeLabel={rangeLabel}
          unit={unit}
        />
      )}

      {view === "exercises" && report && (
        <HistoryExercisesWorkspace
          report={report}
          context={context}
          unit={unit}
        />
      )}

      <p className="flex items-start gap-2 px-1 text-xs leading-relaxed text-muted-foreground">
        <HeartPulse className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
        Strength estimates use weight and reps. They are most useful when you
        record effort consistently. Pain notes are a record, not a diagnosis.
      </p>
    </main>
  );
}
