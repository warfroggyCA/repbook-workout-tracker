import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { formatRecordedLocalDate } from "@/lib/dates";
import type { ReviewedLoadComparison } from "@/lib/reviewed-load-comparison";
import { localDateToUtcDate } from "@/lib/workout-calendar";
import type { OutcomeReadyDecision } from "@/services/review-decisions";

type Props = {
  outcomes: readonly OutcomeReadyDecision[];
  comparisons: readonly ReviewedLoadComparison[] | null;
  acceptedDecisionCount: number;
  outcomeSupportedDecisionCount: number;
  timezone: string;
};

const linkStyle = "inline-flex min-h-11 max-w-full items-center text-sm font-medium text-primary underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring";
const columns = "grid grid-cols-[repeat(auto-fit,minmax(min(100%,7.25rem),1fr))] gap-2";
const summaryStyle = "min-h-11 cursor-pointer py-3 text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring";
const statusLabels = {
  ready: "Comparable workouts",
  insufficient: "Not enough results to compare",
  incompatible: "Workouts can’t be compared",
  unavailable: "Comparison unavailable",
};

function count(value: number, noun: string) {
  return value + " " + noun + (value === 1 ? "" : "s");
}

function historyLink(sessionId: string, recommendationId: string) {
  const params = new URLSearchParams({ range: "12w", returnTo: "review", recommendationId });
  return "/history/" + encodeURIComponent(sessionId) + "?" + params;
}

function RecordedDate({ value, includeYear = false }: { value: string; includeYear?: boolean }) {
  let label: string;
  try {
    label = includeYear
      ? localDateToUtcDate(value).toLocaleDateString("en-CA", { timeZone: "UTC", dateStyle: "medium" })
      : formatRecordedLocalDate(value);
  } catch {
    return <>Date unavailable</>;
  }
  return <time dateTime={value}>{label}</time>;
}

function ComparisonSide({ when, weight, unit, side }: {
  when: "Before" | "After";
  weight: number;
  unit: ReviewedLoadComparison["unit"];
  side: ReviewedLoadComparison["before"];
}) {
  return (
    <div className="min-w-0 rounded-lg bg-muted/55 p-3 tabular-nums">
      <dt className="text-sm font-medium">{when} · {weight} {unit} target</dt>
      <dd className="mt-1">
        {side.measuredSets > 0 ? (
          <>
            <p className="text-sm">
              <strong className="ui-value block">{side.targetsMet} of {side.measuredSets}</strong>
              measured {side.measuredSets === 1 ? "set" : "sets"} met target
            </p>
            {side.missedSets > 0 && (
              <p className="ui-supporting">{side.missedSets} below target</p>
            )}
          </>
        ) : (
          <p className="text-sm font-medium">
            {side.sessions === 0 ? "No matching workouts" : "No measurable sets"}
          </p>
        )}
        {side.sessions > 0 && (
          <p className="ui-supporting mt-1">
            {count(side.sessions, "workout")} · {count(side.plannedSets, "planned set")}
          </p>
        )}
        {side.unmeasuredSets > 0 && (
          <p className="mt-1 text-sm font-medium">{count(side.unmeasuredSets, "set")} without a verified result</p>
        )}
      </dd>
    </div>
  );
}

function WorkoutSources({ comparison }: { comparison: ReviewedLoadComparison }) {
  const sourceCount = comparison.before.sources.length + comparison.after.sources.length;
  if (!sourceCount) return null;
  return (
    <details className="mt-3 border-t">
      <summary className={summaryStyle}>View {count(sourceCount, "workout")} in History</summary>
      <div className={columns}>
        {(["before", "after"] as const).map((side) =>
          comparison[side].sources.map((source, index, sources) => (
            <Link
              key={side + source.sessionId}
              prefetch={false}
              data-ui-touch
              className={linkStyle}
              href={historyLink(source.sessionId, comparison.recommendationId)}
            >
              <span>
                {side === "before" ? "Before" : "After"} ·{" "}
                <RecordedDate value={source.localDate} includeYear />
                {sources.some((other) => other !== source && other.localDate === source.localDate) &&
                  " · workout " + (index + 1)}
                <span className="sr-only"> · {comparison.exerciseName}</span>
              </span>
            </Link>
          )),
        )}
      </div>
    </details>
  );
}

// The existing exact-weight follow-up has different inclusion rules from
// the before/after sample. Keep its own denominators, pain and effort records.
function FollowupDetails({ outcome }: { outcome: OutcomeReadyDecision }) {
  return (
    <>
      <dl className={columns + " mt-3 text-xs"}>
        <div className="rounded-lg bg-muted/55 p-2">
          <dt className="text-muted-foreground">Follow-up</dt>
          <dd className="mt-0.5 font-medium">
            {count(outcome.followupSessions, "workout")} · {count(outcome.workingSets, "set")}
          </dd>
        </div>
        <div className="rounded-lg bg-muted/55 p-2">
          <dt className="text-muted-foreground">Targets recorded</dt>
          <dd className="mt-0.5 font-medium">
            {outcome.measurableSets > 0
              ? `${outcome.targetsMet}/${outcome.measurableSets} met · ${outcome.measurableSets}/${outcome.workingSets} recorded`
              : "Not recorded"}
          </dd>
        </div>
        <div className="rounded-lg bg-muted/55 p-2">
          <dt className="text-muted-foreground">Effort recorded</dt>
          <dd className="mt-0.5 font-medium">
            {outcome.averageRpe == null
              ? "Not recorded"
              : `${outcome.averageRpe} avg. RPE · ${outcome.rpeCount}/${outcome.workingSets} recorded`}
          </dd>
        </div>
        <div className="rounded-lg bg-muted/55 p-2">
          <dt className="text-muted-foreground">Pain details</dt>
          <dd className="mt-0.5 font-medium">
            {outcome.positivePainReports === 0
              ? "No positive pain reports found"
              : count(outcome.positivePainReports, "positive report") +
                (outcome.maxPainSeverity == null ? "" : ` · max ${outcome.maxPainSeverity}/10`)}
          </dd>
        </div>
      </dl>
      {outcome.evidenceLimited && (
        <p className="mt-3 rounded-lg border border-amber-500/35 bg-amber-500/5 p-2 text-xs text-amber-800 dark:text-amber-300">
          Some results or effort ratings are missing. There is not enough information to tell whether the change helped.
        </p>
      )}
      <Link href={historyLink(outcome.latestSessionId, outcome.recommendationId)}
        data-ui-touch prefetch={false} className={linkStyle}>
        <span>Open {outcome.latestSessionName} · <RecordedDate value={outcome.latestLocalDate} /></span>
      </Link>
    </>
  );
}

function Comparison({ comparison, followup, timezone }: {
  comparison: ReviewedLoadComparison;
  followup?: OutcomeReadyDecision;
  timezone: string;
}) {
  return (
    <>
      <h3 className="font-semibold">{comparison.exerciseName}</h3>
      <p className="ui-supporting">
        {comparison.decisionStatus} ·{" "}
        {comparison.appliedAt.toLocaleDateString("en-CA", { timeZone: timezone, dateStyle: "medium" })}
      </p>
      <p className="mt-3 text-sm font-medium">{statusLabels[comparison.status]}</p>
      {comparison.status !== "ready" && (
        <p className="ui-supporting mt-1">{comparison.explanation}</p>
      )}
      <dl className={columns + " mt-3"}>
        <ComparisonSide when="Before" weight={comparison.fromLoad} unit={comparison.unit} side={comparison.before} />
        <ComparisonSide when="After" weight={comparison.toLoad} unit={comparison.unit} side={comparison.after} />
      </dl>
      <WorkoutSources comparison={comparison} />
      {followup && (
        <details className="border-t">
          <summary className={summaryStyle}>
            Effort and pain in follow-up workouts
            {followup.positivePainReports > 0 && " · " + count(followup.positivePainReports, "pain report")}
          </summary>
          <p className="ui-supporting">
            Effort covers sets at {comparison.toLoad} {comparison.unit}. Pain reports can refer to the whole exercise. These workouts may differ from those above.
          </p>
          <FollowupDetails outcome={followup} />
        </details>
      )}
    </>
  );
}

export function ReviewOutcomes({
  outcomes, comparisons: results, acceptedDecisionCount, outcomeSupportedDecisionCount, timezone,
}: Props) {
  const comparisons = results ?? [];
  const compared = new Set(comparisons.map((item) => item.recommendationId));
  const title = results == null ? "Follow-up workouts" : compared.size ? "After a weight change" : "Outcomes ready to assess";
  const cardClass = "ui-surface min-w-0 scroll-mt-20 p-3 [overflow-wrap:anywhere] sm:p-4";
  return (
    <section className="flex min-w-0 flex-col gap-3" aria-labelledby="outcomes-heading">
      <div>
        <h2 id="outcomes-heading" className="ui-section-title">{title}</h2>
        <p className="ui-supporting mt-1">
          {results == null
            ? "The weight comparison couldn’t load. Reload to try again."
            : compared.size
            ? "Each side includes up to four workouts. A set meets its target when both weight and reps reach the plan. These results can’t tell you what caused a change."
            : "These details cover completed workouts with sets at the accepted weight. Pain reports can refer to the whole exercise."}
        </p>
      </div>
      {!outcomes.length && !comparisons.length ? results != null && (
        <p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">
          {acceptedDecisionCount === 0
            ? "No accepted decision has follow-up training to assess yet."
            : outcomeSupportedDecisionCount === 0
              ? "Accepted decisions remain in history, but current data cannot support automatic outcome assessment for those decision types."
              : "No outcomes are ready yet. Check back after your next planned workout."}
        </p>
      ) : (
        <ol className="grid min-w-0 items-start gap-3 md:grid-cols-2" aria-label={title}>
          {comparisons.map((comparison) => (
            <li key={comparison.recommendationId} id={"recommendation-" + comparison.recommendationId}
              tabIndex={-1} className={cardClass} data-ui-surface="inset">
              <Comparison
                comparison={comparison}
                followup={outcomes.find((entry) => entry.recommendationId === comparison.recommendationId)}
                timezone={timezone}
              />
            </li>
          ))}
          {outcomes.filter((item) => !compared.has(item.recommendationId)).map((outcome) => (
            <li key={outcome.recommendationId} id={"recommendation-" + outcome.recommendationId}
              tabIndex={-1} className={cardClass} data-ui-surface="inset">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="font-medium">{outcome.exerciseName}</h3>
                  <p className="text-sm text-muted-foreground">{outcome.changeSummary}</p>
                </div>
                <Badge variant="secondary">Ready to assess</Badge>
              </div>
              <FollowupDetails outcome={outcome} />
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
