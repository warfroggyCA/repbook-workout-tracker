import Link from "next/link";
import { HistoryRecordReturn } from "./history-record-return";
import { ArrowUpRight, Dumbbell, Trophy } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  EXERCISE_EVIDENCE_TIER_LABELS,
  EXERCISE_HISTORY_ALGORITHM_VERSION,
  type ExerciseEvidenceTier,
} from "@/lib/history-exercise-evidence";
import {
  buildWorkoutHistoryHref,
  buildHistoryHref,
  type HistoryContext,
} from "@/lib/history-navigation";
import { formatHistoryComparison, formatHistorySetMeasurement } from "@/lib/history-set-measurement";
import { formatRecordedLocalDate } from "@/lib/dates";
import { setMetricExclusionLabel } from "@/lib/set-metric-semantics";
import { cn } from "@/lib/utils";
import type { HistoryRangeKey, HistoryReport } from "@/services/history-report";

const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });

function titleCase(value: string) {
  return value
    .replaceAll("_", " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function HistoryExercisesWorkspace({
  report,
  context,
  unit,
}: {
  report: HistoryReport;
  context: HistoryContext & { range: HistoryRangeKey };
  unit: string;
}) {
  const detailContext: HistoryContext = {
    ...context,
    view: "exercises",
    lens: "overview",
  };
  const filterContext = { ...detailContext, evidencePage: null };
  const allRecordsHref = buildHistoryHref({
    ...filterContext, range: "all", exerciseId: null, evidenceTier: "all",
  });
  const maxMuscleSets = Math.max(
    1,
    ...report.muscles.map((muscle) => muscle.sets),
  );
  const selectedExercise = context.exerciseId
    ? (report.exerciseEvidence.find(
        (exercise) => exercise.exerciseId === context.exerciseId,
      ) ?? null)
    : null;
  const comparison = selectedExercise && (!context.evidenceTier || context.evidenceTier === "all")
    ? report.exerciseProgress.find((item) => item.exerciseId === selectedExercise.exerciseId && item.changePercent != null)
    : null;
  const visibleExercises = context.exerciseId
    ? selectedExercise
      ? [selectedExercise]
      : []
    : report.exerciseEvidence;
  const visibleEvidence = visibleExercises.flatMap((exercise) =>
    exercise.evidence
      .filter(
        (entry) =>
          context.evidenceTier == null ||
          context.evidenceTier === "all" ||
          entry.tier === context.evidenceTier,
      )
      .map((entry) => ({ ...entry, exercise })),
  ).sort((a, b) => a.displayOrder - b.displayOrder);
  const first = visibleEvidence[0];
  const last = visibleEvidence.at(-1);
  const movingNewer = context.evidencePage?.startsWith("newer.");
  const hasNewer = movingNewer ? report.hasMoreExerciseEvidence : !!context.evidencePage;
  const hasOlder = movingNewer || report.hasMoreExerciseEvidence;
  const newestHref = buildHistoryHref(filterContext);
  const tiers: Array<"all" | ExerciseEvidenceTier> = [
    "all",
    "native",
    "manual",
    "imported",
    "corrected",
    "legacy",
    "unsupported",
  ];

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <Card>
        <CardHeader>
          <CardTitle>
            <h3>Exercise records</h3>
          </CardTitle>
          <CardDescription>
            Each variation has its own history.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <HistoryRecordReturn key={buildHistoryHref(detailContext)} allRecordsHref={allRecordsHref} />
          <details className="min-w-0 rounded-xl border px-3">
            <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium text-primary [overflow-wrap:anywhere]">
              Filter records
              <span className="ml-2 text-xs font-normal text-muted-foreground">
                {selectedExercise?.exercise ?? (context.exerciseId ? "Selected exercise" : "All exercises")}
                {" · "}
                {!context.evidenceTier || context.evidenceTier === "all"
                  ? "All types"
                  : EXERCISE_EVIDENCE_TIER_LABELS[context.evidenceTier]}
              </span>
            </summary>
            <nav
              aria-label="Record types"
              className="mb-3 flex flex-wrap gap-2"
            >
              {tiers.map((tier) => (
                <Link
                  key={tier}
                  href={buildHistoryHref({
                    ...filterContext,
                    exerciseId: context.exerciseId,
                    evidenceTier: tier,
                  })}
                  scroll={false}
                  prefetch={false}
                  aria-current={
                    (context.evidenceTier ?? "all") === tier ? "page" : undefined
                  }
                  className={cn(
                    "inline-flex min-h-11 items-center rounded-full border px-3 text-xs font-medium",
                    (context.evidenceTier ?? "all") === tier
                      ? "border-primary bg-primary text-primary-foreground"
                      : "bg-background hover:border-primary/40",
                  )}
                >
                  {tier === "all"
                    ? "All evidence"
                    : EXERCISE_EVIDENCE_TIER_LABELS[tier]}
                </Link>
              ))}
            </nav>

            {report.exerciseEvidence.length > 0 && (
              <div
                className="mb-2 flex max-h-56 flex-wrap gap-2 overflow-y-auto py-1"
                aria-label="Exact exercises"
              >
                <Link
                  aria-current={!context.exerciseId ? "page" : undefined}
                  href={buildHistoryHref({ ...filterContext, exerciseId: null })}
                  scroll={false}
                  prefetch={false}
                  className={cn(
                    "inline-flex min-h-11 max-w-full items-center [overflow-wrap:anywhere] rounded-xl border px-3 text-sm font-medium",
                    !context.exerciseId && "border-primary bg-primary/10",
                  )}
                >
                  All exercises
                </Link>
                {report.exerciseEvidence.map((exercise) => (
                  <Link
                    key={exercise.exerciseId}
                    aria-current={context.exerciseId === exercise.exerciseId ? "page" : undefined}
                    href={buildHistoryHref({
                      ...filterContext,
                      exerciseId: exercise.exerciseId,
                      evidenceTier: context.evidenceTier,
                    })}
                    scroll={false}
                    prefetch={false}
                    className={cn(
                      "inline-flex min-h-11 max-w-full items-center [overflow-wrap:anywhere] rounded-xl border px-3 text-sm font-medium",
                      context.exerciseId === exercise.exerciseId &&
                        "border-primary bg-primary/10",
                    )}
                  >
                    {exercise.exercise}
                  </Link>
                ))}
              </div>
            )}
          </details>

          {selectedExercise && (
            <div className="rounded-xl border bg-muted/15 p-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold">
                  {selectedExercise.exercise}
                </span>
                <Badge variant="outline">
                  {titleCase(selectedExercise.scope)}
                </Badge>
                {selectedExercise.familyName && (
                  <Badge variant="outline">
                    Family: {selectedExercise.familyName}
                  </Badge>
                )}
              </div>
              {comparison && (
                <div id={`history-comparison-${selectedExercise.exerciseId}`} tabIndex={-1} className="mt-2 scroll-mt-40 min-[22rem]:scroll-mt-28 sm:scroll-mt-20">
                  <p className="text-xs text-muted-foreground">First and latest top sets</p>
                  <p className="font-medium">
                    {comparison.metric === "reps"
                      ? `${(comparison.repChange ?? 0) >= 0 ? "+" : ""}${comparison.repChange} reps`
                      : `${comparison.changePercent! >= 0 ? "+" : ""}${comparison.changePercent}% estimated strength`}
                  </p>
                  <div className="flex flex-wrap items-center gap-x-4 tabular-nums">
                    {[comparison.first, comparison.latest].map((point) => (
                      <Link
                        key={point.sourceSessionId}
                        href={buildWorkoutHistoryHref(
                          point.sourceSessionId, detailContext, `history-comparison-${selectedExercise.exerciseId}`,
                        )}
                        prefetch={false}
                        className="inline-flex min-h-11 items-center text-primary underline underline-offset-4"
                      >
                        {formatRecordedLocalDate(point.localDate)} · {formatHistoryComparison(point, unit)}
                        {point.setNo != null && ` · set ${point.setNo}`}
                      </Link>
                    ))}
                  </div>
                </div>
              )}
              <p className="mt-1 text-xs text-muted-foreground">
                {selectedExercise.exactLinkedSets} of{" "}
                {selectedExercise.retainedSets} saved sets can be matched to the workout.{" "}
                {selectedExercise.comparisonEligibleSets} qualify for comparison.
              </p>
              <details className="mt-1 break-words text-xs text-muted-foreground">
                <summary className="min-h-11 cursor-pointer py-3 font-medium text-primary">
                  Exercise and import details
                </summary>
                <p>Exact ID: {selectedExercise.exerciseId}</p>
                <p>
                  {selectedExercise.sourceExerciseKeys.length > 0 &&
                    ` Frozen source occurrence IDs: ${selectedExercise.sourceExerciseKeys.join(", ")} (this page).`}
                </p>
                {selectedExercise.reviewedMappings.length > 0 && (
                  <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
                    {selectedExercise.reviewedMappings.map((mapping) => (
                      <li key={mapping.id} className="break-all">
                        Reviewed {mapping.source} mapping {mapping.normalizedKey},
                        confirmed {mapping.confirmedAtISO}
                      </li>
                    ))}
                  </ul>
                )}
              </details>
            </div>
          )}

          <div id="history-exercise-records" tabIndex={-1} className="divide-y scroll-mt-40 min-[22rem]:scroll-mt-28 sm:scroll-mt-20">
            {visibleEvidence.map(({ exercise, ...entry }) => (
              <article
                key={entry.setId}
                id={`history-set-${entry.setId}`}
                tabIndex={-1}
                className="grid scroll-mt-40 min-[22rem]:scroll-mt-28 sm:scroll-mt-20 gap-1 py-4 first:pt-0 target:bg-primary/5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"
              >
                <div className="min-w-0">
                  <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                    {formatRecordedLocalDate(entry.localDate)} · {exercise.exercise} · set {entry.setNo}
                  </p>
                  <p className="mt-1 font-semibold tabular-nums [overflow-wrap:anywhere]">
                    {formatHistorySetMeasurement(entry, entry)}
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                    <Badge variant="outline">
                      {EXERCISE_EVIDENCE_TIER_LABELS[entry.tier]}
                    </Badge>
                    {!entry.exactLinked && <span>Could not match to a set</span>}
                    <span>
                      {entry.comparisonEligible ? "Eligible for comparison" : "Saved for reference"}
                    </span>
                  </div>
                  {(entry.sourceExerciseName || entry.mappingStatus !== "not_applicable") && (
                    <details className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                      <summary className="min-h-11 cursor-pointer py-3 font-medium text-primary">
                        Original exercise details
                      </summary>
                      {entry.sourceExerciseName && <p>{entry.sourceExerciseName}</p>}
                      {entry.mappingStatus !== "not_applicable" && (
                        <p>
                          Reviewed source mapping: {titleCase(entry.mappingStatus)}
                          {entry.reviewedMapping &&
                            ` · ${entry.reviewedMapping.source}:${entry.reviewedMapping.normalizedKey} · confirmed ${entry.reviewedMapping.confirmedAtISO}`}
                        </p>
                      )}
                    </details>
                  )}
                  {entry.plannedExerciseId &&
                    entry.plannedExerciseId !== entry.performedExerciseId && (
                      <details className="mt-1 text-xs text-muted-foreground">
                        <summary className="min-h-11 cursor-pointer py-3 font-medium text-primary">
                          Substitute exercise · kept separate
                        </summary>
                        <p className="break-all">Planned exercise ID: {entry.plannedExerciseId}</p>
                        <p className="break-all">Performed exercise ID: {entry.performedExerciseId}</p>
                      </details>
                    )}
                </div>
                <Link
                  href={buildWorkoutHistoryHref(
                    entry.sessionId, detailContext, `history-set-${entry.setId}`,
                  )}
                  prefetch={false}
                  className="inline-flex min-h-11 items-center font-medium text-primary underline-offset-4 hover:underline"
                >
                  Source workout{" "}
                  <ArrowUpRight className="ml-1 size-3" aria-hidden="true" />
                </Link>
              </article>
            ))}
            {visibleEvidence.length === 0 && context.evidencePage && (
              <div role="status" className="py-3 text-sm text-muted-foreground">
                This page of records is no longer available.{" "}
                <Link className="inline-flex min-h-11 items-center font-medium text-primary" prefetch={false} href={newestHref}>
                  Show newest sets
                </Link>
              </div>
            )}
            {visibleEvidence.length === 0 && !context.evidencePage && (
              <div role="status" className="py-3 text-sm text-muted-foreground">
                {context.exerciseId && !selectedExercise
                  ? "No records for that exercise were found in these dates."
                  : report.exerciseEvidence.length === 0
                    ? "No exercise records for these dates."
                    : "No records match this filter."}
                <div>
                  {context.range === "all" && !report.exerciseEvidence.length ? (
                    <Link className="inline-flex min-h-11 items-center font-medium text-primary" href="/today">
                      Go to Today to log a workout
                    </Link>
                  ) : (
                    <Link className="inline-flex min-h-11 items-center font-medium text-primary" prefetch={false} href={allRecordsHref}>
                      Show all exercises and dates
                    </Link>
                  )}
                </div>
              </div>
            )}
          </div>
          {first && last && (
            <div className="flex flex-wrap items-center justify-between gap-x-3">
              <p role="status" className="text-xs text-muted-foreground">
                Showing {visibleEvidence.length} matching {visibleEvidence.length === 1 ? "set" : "sets"}.
              </p>
              {(hasNewer || hasOlder) && (
                <nav aria-label="Exercise records" className="flex flex-wrap items-center gap-2 text-sm font-medium text-primary">
                  {hasNewer && (
                    <Link
                      href={`${buildHistoryHref({ ...detailContext, evidencePage: `newer.${first.setId}` })}#history-exercise-records`}
                      prefetch={false}
                      className="inline-flex min-h-11 items-center rounded-xl border px-3"
                    >
                      Newer sets
                    </Link>
                  )}
                  {hasOlder && (
                    <Link
                      href={`${buildHistoryHref({ ...detailContext, evidencePage: `older.${last.setId}` })}#history-exercise-records`}
                      prefetch={false}
                      className="inline-flex min-h-11 items-center rounded-xl border px-3"
                    >
                      Older sets
                    </Link>
                  )}
                </nav>
              )}
            </div>
          )}
          {visibleEvidence.length > 0 && (
            <details className="text-xs text-muted-foreground">
              <summary className="min-h-11 cursor-pointer py-3 font-medium text-primary">
                How progress is calculated
              </summary>
              Only sets with matching exercise and measurement details can be compared.
              Your saved workouts stay unchanged. Calculation version: {EXERCISE_HISTORY_ALGORITHM_VERSION}.
            </details>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>
            <h3>Exact-exercise progression</h3>
          </CardTitle>
          <CardDescription>
            First and latest comparable workouts for each exercise. Sets without a match stay visible for reference.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {report.exerciseProgress.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Complete workouts in this range to see exercise trends.
            </p>
          ) : (
            <div className="divide-y">
              {report.exerciseProgress.map((exercise) => {
                const change = exercise.changePercent;
                return (
                  <article
                    key={exercise.exerciseId}
                    id={`history-trend-${exercise.exerciseId}`}
                    tabIndex={-1}
                    className="grid min-w-0 scroll-mt-40 min-[22rem]:scroll-mt-28 sm:scroll-mt-20 gap-3 py-4 target:bg-primary/5 first:pt-0 last:pb-0 lg:grid-cols-[minmax(12rem,1fr)_minmax(15rem,auto)_auto] lg:items-center"
                  >
                    <div className="min-w-0">
                      <h3 className="text-sm font-semibold">
                        {exercise.exercise}
                      </h3>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {exercise.sessions} sessions · {exercise.sets} sets
                      </p>
                    </div>
                    <div className="min-w-0 text-xs tabular-nums text-muted-foreground">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span>
                          {formatHistoryComparison(exercise.first, unit)}
                        </span>
                        <span aria-hidden="true">→</span>
                        <span className="font-medium text-foreground">
                          {formatHistoryComparison(exercise.latest, unit)}
                        </span>
                      </div>
                      {exercise.exclusionReason != null && (
                        <p className="mt-1 max-w-xl text-xs text-muted-foreground">
                          {setMetricExclusionLabel(exercise.exclusionReason)}
                        </p>
                      )}
                      <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
                        <Link
                          href={buildWorkoutHistoryHref(
                            exercise.first.sourceSessionId,
                            detailContext,
                            `history-trend-${exercise.exerciseId}`,
                          )}
                          prefetch={false}
                          className="inline-flex items-center font-medium text-primary underline-offset-4 hover:underline"
                        >
                          First workout
                          {exercise.first.localDate &&
                            ` · ${formatRecordedLocalDate(exercise.first.localDate)}`}
                          <ArrowUpRight
                            className="ml-1 size-3"
                            aria-hidden="true"
                          />
                        </Link>
                        {exercise.latest.sourceSessionId !==
                          exercise.first.sourceSessionId && (
                          <Link
                            href={buildWorkoutHistoryHref(
                              exercise.latest.sourceSessionId,
                              detailContext,
                              `history-trend-${exercise.exerciseId}`,
                            )}
                            prefetch={false}
                            className="inline-flex items-center font-medium text-primary underline-offset-4 hover:underline"
                          >
                            Latest workout
                            {exercise.latest.localDate &&
                              ` · ${formatRecordedLocalDate(exercise.latest.localDate)}`}
                            <ArrowUpRight
                              className="ml-1 size-3"
                              aria-hidden="true"
                            />
                          </Link>
                        )}
                      </div>
                    </div>
                    <Badge
                      variant="outline"
                      className={cn(
                        "w-fit tabular-nums",
                        change != null &&
                          change > 0 &&
                          "border-success/30 bg-success/10 text-success",
                        change != null &&
                          change < 0 &&
                          "border-destructive/30 bg-destructive/10 text-destructive",
                      )}
                    >
                      {exercise.exclusionReason != null
                        ? "Not comparable"
                        : change == null
                          ? "needs 2+"
                          : exercise.metric === "reps"
                            ? `${(exercise.repChange ?? 0) >= 0 ? "+" : ""}${exercise.repChange ?? 0} reps`
                            : `${change >= 0 ? "+" : ""}${change}% est.`}
                    </Badge>
                  </article>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Trophy className="size-4 text-primary" aria-hidden="true" />
            <CardTitle>
              <h3>Best observed performances</h3>
            </CardTitle>
          </div>
          <CardDescription>
            Your best results for these dates. These are not all-time records. Warm-ups, assisted exercises, timed or distance-based work, and sets excluded from progress are not counted.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {report.records.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No results to compare for these dates.
            </p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2">
              {report.records.map((record) => (
                <Link
                  key={record.exerciseId}
                  id={`history-best-${record.exerciseId}`}
                  href={buildWorkoutHistoryHref(
                    record.sourceSessionId,
                    detailContext,
                    `history-best-${record.exerciseId}`,
                  )}
                  prefetch={false}
                  className="group scroll-mt-40 min-[22rem]:scroll-mt-28 sm:scroll-mt-20 rounded-xl border target:border-primary bg-muted/15 p-3 transition-shadow hover:border-primary/35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className="text-sm font-semibold group-hover:text-primary">
                        {record.exercise}
                      </h3>
                      <p className="mt-1 text-sm font-medium tabular-nums">
                        {formatHistoryComparison(record, unit)}
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {formatRecordedLocalDate(record.localDate)}
                        {record.estimatedStrength != null &&
                          ` · ${record.estimatedStrength} ${unit} estimated strength`}
                        {` · ${record.sessions} session${record.sessions === 1 ? "" : "s"}`}
                      </p>
                    </div>
                    <ArrowUpRight
                      className="size-4 shrink-0 text-muted-foreground group-hover:text-primary"
                      aria-hidden="true"
                    />
                  </div>
                </Link>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <section aria-labelledby="movement-context-heading">
        <div className="mb-3">
          <h3
            id="movement-context-heading"
            className="font-semibold tracking-tight"
          >
            Movement context
          </h3>
          <p className="mt-1 text-sm text-muted-foreground">
            Families group related variants only for context; they never merge
            exact-exercise progression or records.
          </p>
        </div>
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.35fr)_minmax(18rem,0.8fr)]">
          <Card>
            <CardHeader>
              <div className="flex items-center gap-2">
                <Dumbbell className="size-4 text-primary" aria-hidden="true" />
                <CardTitle>
                  <h3>Exercise families</h3>
                </CardTitle>
              </div>
            </CardHeader>
            <CardContent>
              {report.families.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No family data yet.
                </p>
              ) : (
                <div className="grid gap-2 sm:grid-cols-2">
                  {report.families.map((family) => (
                    <div
                      key={family.familyKey}
                      className="rounded-xl border bg-muted/20 p-3"
                    >
                      <p className="text-sm font-medium">{family.family}</p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {family.sessions} sessions · {family.sets} sets ·{" "}
                        {family.exercises} variant
                        {family.exercises === 1 ? "" : "s"}
                      </p>
                      {family.volume > 0 && (
                        <p className="mt-1 text-xs tabular-nums text-muted-foreground">
                          {number.format(family.volume)} {unit} loaded volume
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>
                <h3>Muscle distribution</h3>
              </CardTitle>
              <CardDescription>
                Sets involving each muscle. A compound set can count toward more
                than one muscle.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {report.muscles.map((muscle) => (
                <div key={muscle.muscle}>
                  <div className="mb-1 flex items-center justify-between gap-3 text-xs">
                    <span className="font-medium">
                      {titleCase(muscle.muscle)}
                    </span>
                    <span className="tabular-nums text-muted-foreground">
                      {muscle.sets} sets · {muscle.share}%
                    </span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-primary"
                      style={{
                        width: `${(muscle.sets / maxMuscleSets) * 100}%`,
                      }}
                    />
                  </div>
                </div>
              ))}
              {report.muscles.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  No muscle data yet.
                </p>
              )}
            </CardContent>
          </Card>
        </div>
      </section>
    </div>
  );
}
