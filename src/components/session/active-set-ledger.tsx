import type { ReactNode } from "react";
import { Check } from "lucide-react";
import type {
  ActiveSetExactResult,
  ActiveSetFrozenPrescription,
  ActiveSetRow,
  ActiveSetRowProjection,
  ActiveSetVersionEvidence,
} from "@/lib/active-set-row-projection";
import type { TimedPrescription } from "@/lib/program-document";
import type { PerformedMetricType } from "@/lib/set-metric-semantics";
import { effortChoiceForLegacyRpe } from "@/lib/active-workout-language";
import {
  LIMITATION_CAUSE_LABELS,
  TECHNIQUE_ISSUE_LABELS,
} from "@/lib/set-exception-context";
import { activeSetVersionEvidenceLabel } from "@/lib/active-set-version-evidence";
import { cn } from "@/lib/utils";

type CurrentRow = Extract<ActiveSetRow, { state: "current_editable" }>;
type PlannedRow = Extract<ActiveSetRow, { state: "planned" }>;
type RetainedRow = Extract<
  ActiveSetRow,
  { state: "retained_locally" | "saving" | "retrying" | "failed" }
>;
type SavedRow = Extract<ActiveSetRow, { state: "saved" }>;
type OutcomeRow = Extract<
  ActiveSetRow,
  { state: "skipped" | "abandoned" }
>;

export type ActiveSetLedgerDiagnosticRow = {
  key: string;
  label: string;
  summary: string;
  result: ActiveSetExactResult;
  message: string;
  version: ActiveSetVersionEvidence | null;
};

type Props = {
  focused?: boolean;
  exerciseId: string;
  exerciseName: string;
  metricType: PerformedMetricType;
  editablePlan?: {
    weightSuffix: string;
    timedPrescription?: TimedPrescription | null;
  };
  rows: readonly ActiveSetRow[];
  diagnostics: ActiveSetRowProjection["diagnostics"];
  diagnosticRows?: readonly ActiveSetLedgerDiagnosticRow[];
  renderCurrentRow: (row: CurrentRow) => ReactNode;
  renderPlannedRow?: (row: PlannedRow) => ReactNode;
  renderPlannedRowDetail?: (row: PlannedRow) => ReactNode;
  renderSaveRecovery?: (row: RetainedRow) => ReactNode;
  renderOutcomeStatus?: (row: OutcomeRow) => ReactNode;
  /**
   * Row-level entry to an existing correction flow for an acknowledged set.
   * Returning null keeps the row read-only.
   */
  renderSavedRowAction?: (row: SavedRow) => ReactNode;
};

function formatDuration(durationSeconds: number) {
  const minutes = Math.floor(durationSeconds / 60);
  const seconds = durationSeconds % 60;
  return minutes > 0
    ? `${minutes}:${String(seconds).padStart(2, "0")}`
    : `${seconds} sec`;
}

function formatRepetitions(reps: number) {
  return `${reps} rep${reps === 1 ? "" : "s"}`;
}

function prescriptionReps({ repsMin, repsMax }: ActiveSetFrozenPrescription) {
  if (repsMin != null && repsMax != null) {
    return repsMin === repsMax
      ? formatRepetitions(repsMin)
      : `${repsMin}–${repsMax} reps`;
  }
  if (repsMin != null) return `At least ${formatRepetitions(repsMin)}`;
  if (repsMax != null) return `Up to ${formatRepetitions(repsMax)}`;
  return null;
}

function prescriptionLoad(
  { load, loadUnit, loadPercent, loadText }: ActiveSetFrozenPrescription,
  suffix = "",
) {
  if (load != null && loadUnit != null) return `${load} ${loadUnit}${suffix}`;
  if (loadPercent != null) return `${loadPercent}%`;
  return loadText?.trim() || null;
}

export function formatActiveSetPrescription(prescription: ActiveSetFrozenPrescription) {
  return [prescriptionReps(prescription), prescriptionLoad(prescription)]
    .filter(Boolean).join(" · ") || "No numeric target";
}

function EditablePlan({
  row,
  metricType,
  context,
}: {
  row: CurrentRow | PlannedRow;
  metricType: PerformedMetricType;
  context: Props["editablePlan"];
}) {
  const prescription = row.prescription;
  const timed = row.membership === "planned" && metricType === "weight_duration_per_side"
    ? context?.timedPrescription
    : null;
  const load = prescriptionLoad(
    prescription,
    metricType === "assisted_reps" ? " assistance" : context?.weightSuffix,
  );
  let value: string;
  if (row.membership === "extra") {
    // This copy may come from another setup. The editor checks a starting
    // load separately. A copied result is never a target for an extra set.
    value = "Not set";
  } else if (timed) {
    const seconds = timed.minSeconds === timed.maxSeconds
      ? timed.minSeconds
      : `${timed.minSeconds}–${timed.maxSeconds}`;
    value = [load, `${seconds} sec/side`].filter(Boolean).join(" · ");
  } else {
    const reps = prescriptionReps(prescription);
    const weightedReps = prescription.load != null && prescription.loadUnit != null &&
      prescription.repsMin != null && prescription.repsMax != null;
    value = weightedReps ? `${load} × ${reps}`
      : [reps, load].filter(Boolean).join(" · ") || "No numeric target";
  }
  const extra = row.membership === "extra" || row.membership === "workout_only";
  return (
    <p
      data-testid={row.state === "current_editable" ? "current-set-target" : undefined}
      className="flex flex-wrap items-baseline justify-between gap-x-2 rounded-t-lg border border-b-0 bg-muted/50 px-2.5 py-1.5 text-sm"
    >
      <span className="font-medium text-muted-foreground">{extra ? "Workout target" : "Plan"}</span>
      <span className="ml-auto min-w-0 text-right font-semibold tabular-nums [overflow-wrap:anywhere]">
        {value}
      </span>
    </p>
  );
}

export function formatActiveSetResult(
  result: ActiveSetExactResult,
  fallbackMetricType: PerformedMetricType,
) {
  const metricType = result.metricType ?? fallbackMetricType;
  if (metricType === "weight_duration_per_side") return `${result.weight ?? "—"} ${result.weightUnit ?? ""} · ${result.durationSeconds ?? "—"} sec/side`;
  if (metricType === "duration" && result.durationSeconds != null) {
    return formatDuration(result.durationSeconds);
  }
  if (metricType === "distance_duration" && result.distanceKm != null) {
    const duration = result.durationSeconds == null
      ? ""
      : ` · ${formatDuration(result.durationSeconds)}`;
    return `${result.distanceKm} km${duration}`;
  }
  if (result.reps == null) return "No numeric result";
  const repetitions = formatRepetitions(result.reps);
  if (
    metricType === "assisted_reps" &&
    result.weight != null &&
    result.weightUnit != null
  ) {
    return `Assistance: ${result.weight} ${result.weightUnit} · ${repetitions}`;
  }
  return result.weight != null && result.weightUnit != null
    ? `${result.weight} ${result.weightUnit} × ${result.reps}`
    : repetitions;
}

function retainedResultDetails(result: ActiveSetExactResult) {
  const details: string[] = [];
  if (result.rpe != null) {
    details.push(
      `Effort: ${effortChoiceForLegacyRpe(result.rpe)?.label ?? `RPE ${result.rpe}`}`,
    );
  }
  if (result.rir != null) details.push(`RIR ${result.rir}`);
  if (result.techniqueIssue != null) {
    details.push(`Technique: ${TECHNIQUE_ISSUE_LABELS[result.techniqueIssue]}`);
  }
  if (result.limitationCause != null) {
    details.push(`Limited by: ${LIMITATION_CAUSE_LABELS[result.limitationCause]}`);
  }
  if (result.pain != null) {
    details.push(`Pain: ${result.pain.bodyPart} ${result.pain.severity}/10`);
    if (result.pain.note?.trim()) {
      details.push(`Pain note: ${result.pain.note.trim()}`);
    }
  }
  return details;
}

function ExactResultContext({ result }: { result: ActiveSetExactResult }) {
  const details = retainedResultDetails(result);
  if (!result.note?.trim() && details.length === 0) return null;
  return (
    <div className="mt-1 space-y-1 text-xs text-muted-foreground">
      {result.note?.trim() && <p className="break-words">{result.note.trim()}</p>}
      {details.length > 0 && (
        <p className="break-words">{details.join(" · ")}</p>
      )}
    </div>
  );
}

function membershipLabel(row: ActiveSetRow) {
  switch (row.membership) {
    case "planned":
    case "extra":
    case "legacy":
    case "unknown":
      return null;
    case "workout_only":
      return "Workout only";
    case "imported":
      return "Imported";
  }
}

function knownReason(reason: string | null) {
  if (reason == null || reason.trim() === "") return "Reason not recorded";
  const labels: Record<string, string> = {
    time_limit_reached: "Session time limit reached",
    time: "Time",
    fatigue: "Fatigue",
    pain_discomfort: "Pain or discomfort",
    equipment_unavailable_incompatible:
      "Equipment unavailable or incompatible",
    user_choice: "User choice",
    technical_app_issue: "Technical or app issue",
    technical_failure: "Technical failure",
    interruption: "Interruption",
    program_change: "Program change",
    finished_early: "Workout finished early",
  };
  return labels[reason] ?? reason;
}

function CompactRowStatus({
  row,
  status,
  tone,
  announcement,
}: {
  row: ActiveSetRow;
  status: string;
  tone: "neutral" | "saved" | "attention";
  announcement?: "status" | "alert";
}) {
  return (
    <span
      role={announcement}
      aria-label={announcement ? `${row.label}: ${status}` : undefined}
      className={cn(
        "text-right text-xs font-medium",
        tone === "saved" && "text-success",
        tone === "attention" && "text-amber-900 dark:text-amber-100",
        tone === "neutral" && "text-muted-foreground",
      )}
    >
      {tone === "saved" && (
        <Check className="mr-1 inline size-3.5" aria-hidden="true" />
      )}
      {status}
    </span>
  );
}

function CompactRow({
  row,
  metricType,
  status,
  tone = "neutral",
  detail,
  announcement,
  action,
  children,
}: {
  row: ActiveSetRow;
  metricType: PerformedMetricType;
  status: string;
  tone?: "neutral" | "saved" | "attention";
  detail?: string | null;
  announcement?: "status" | "alert";
  action?: ReactNode;
  children?: ReactNode;
}) {
  const result = "result" in row && row.result != null
    ? formatActiveSetResult(row.result, metricType)
    : row.membership !== "extra" && "prescription" in row && row.prescription != null
      ? formatActiveSetPrescription(row.prescription)
      : null;
  const membership = membershipLabel(row);

  return (
    <li
      id={"clientKey" in row ? `retained-set-${row.clientKey}` : undefined}
      tabIndex={"clientKey" in row ? -1 : undefined}
      data-set-row-state={row.state}
      data-set-membership={row.membership}
      className={cn(
        "px-2.5 py-1.5 text-sm",
        action != null && "@container",
        tone === "attention" && "bg-[var(--surface-attention)]",
      )}
    >
      {action != null ? (
        // With a row action, narrow rows keep the result on one line and put
        // status and action together underneath, so the row is no taller than
        // a wrapped three-column row. Wide rows keep a single line.
        <div className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1 @min-[15rem]:grid-cols-[auto_minmax(0,1fr)_auto_auto]">
          <span className="font-medium text-muted-foreground">{row.label}</span>
          <span className="min-w-0 break-words font-medium tabular-nums">
            {result}
          </span>
          <div className="col-span-2 flex min-w-0 items-center justify-between gap-3 @min-[15rem]:contents">
            <CompactRowStatus
              row={row}
              status={status}
              tone={tone}
              announcement={announcement}
            />
            <span className="mr-1 flex shrink-0 self-center">{action}</span>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-1">
          <span className="font-medium text-muted-foreground">{row.label}</span>
          <span className="min-w-0 break-words font-medium tabular-nums">
            {result}
          </span>
          <CompactRowStatus
            row={row}
            status={status}
            tone={tone}
            announcement={announcement}
          />
        </div>
      )}
      {(membership || detail) && (
        <p className="mt-1 break-words text-xs text-muted-foreground">
          {[membership, detail].filter(Boolean).join(" · ")}
        </p>
      )}
      {children}
    </li>
  );
}

/**
 * Compact visual size with a 44 by 44 CSS-pixel hit area, so a row-level
 * action does not push the current set's controls out of the usable viewport.
 */
export const SET_FIX_CONTROL_CLASS =
  "relative -my-1.5 inline-flex h-8 min-h-0 items-center rounded-md border bg-background px-3 text-sm font-medium text-primary before:absolute before:-inset-x-1 before:-inset-y-1.5 before:content-[''] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-default disabled:border-dashed disabled:text-muted-foreground";

function renderExhaustiveRow(
  row: ActiveSetRow,
  props: Pick<
    Props,
    | "exerciseName"
    | "metricType"
    | "editablePlan"
    | "renderCurrentRow"
    | "renderPlannedRow"
    | "renderPlannedRowDetail"
    | "renderSaveRecovery"
    | "renderOutcomeStatus"
    | "renderSavedRowAction"
  >,
) {
  // Correction needs server acknowledgement. Keep the control in place but
  // unavailable, so the row does not change height when the save lands.
  const pendingFixHint = props.renderSavedRowAction ? (
    <button
      type="button"
      disabled
      data-testid="set-fix-pending"
      aria-label="Fix after it saves"
      title="Fix after it saves"
      className={SET_FIX_CONTROL_CLASS}
    >
      Fix
    </button>
  ) : null;
  switch (row.state) {
    case "planned": {
      const plannedContent = row.membership === "extra"
        ? props.renderPlannedRow?.(row)
        : null;
      if (plannedContent != null) {
        return (
          <li
            key={row.key}
            id={`added-set-entry-${row.sessionExerciseId}-${row.occurrenceId}`}
            data-active-workout-focus-target="true"
            tabIndex={-1}
            data-testid="added-set-entry"
            data-set-row-state={row.state}
            data-set-membership={row.membership}
            className="bg-[var(--surface-inset)] px-2.5 py-2"
          >
            <p className="mb-1 text-sm font-semibold">
              {row.label}
              <span className="font-normal text-muted-foreground"> · Added to this workout</span>
            </p>
            {row.prescription.note?.trim() && (
              <details className="mb-1 text-xs text-muted-foreground">
                <summary className="min-h-11 cursor-pointer content-center">Form and safety notes</summary>
                <p className="whitespace-pre-line break-words pb-2">{row.prescription.note.trim()}</p>
              </details>
            )}
            <EditablePlan row={row} metricType={props.metricType} context={props.editablePlan} />
            {plannedContent}
          </li>
        );
      }
      return (
        <CompactRow
          key={row.key}
          row={row}
          metricType={props.metricType}
          status="Planned"
        >
          {row.prescription.note?.trim() && (
            <p className="mt-1 break-words text-xs text-muted-foreground">
              {row.prescription.note.trim()}
            </p>
          )}
          {props.renderPlannedRowDetail?.(row)}
        </CompactRow>
      );
    }
    case "current_editable": {
      const currentIsExtra = row.membership === "extra";
      return (
        <li
          key={row.key}
          data-set-row-state={row.state}
          data-set-membership={row.membership}
          className="bg-[var(--surface-selected)] px-2.5 py-2"
        >
          <section
            id={`${currentIsExtra ? "added-set-entry" : "set-entry"}-${row.sessionExerciseId}-${row.occurrenceId}`}
            data-testid={currentIsExtra ? "added-set-entry" : "current-set-entry"}
            data-active-workout-focus-target="true"
            tabIndex={-1}
            aria-label={`${props.exerciseName}, ${row.label}`}
            className="scroll-mt-24"
          >
            <p className="mb-1 text-sm font-semibold text-primary">
              <span className="sr-only">Current action · </span>
              {row.label}
              {currentIsExtra && (
                <span className="font-normal text-muted-foreground"> · Added to this workout</span>
              )}
            </p>
            {row.prescription.note?.trim() && (
              <details className="mb-1 text-xs text-muted-foreground">
                <summary className="min-h-11 cursor-pointer content-center">Form and safety notes</summary>
                <p className="whitespace-pre-line break-words pb-2">{row.prescription.note.trim()}</p>
              </details>
            )}
            {row.blockingReason && (
              <p
                role="status"
                className="mb-2 rounded-md bg-[var(--surface-attention)] px-2 py-1.5 text-xs"
              >
                {row.blockingReason}
              </p>
            )}
            <div
              data-testid="active-workout-primary"
              aria-label={`${props.exerciseName}, ${row.label}`}
            >
              <EditablePlan row={row} metricType={props.metricType} context={props.editablePlan} />
              {props.renderCurrentRow(row)}
            </div>
          </section>
        </li>
      );
    }
    case "retained_locally":
      return (
        <CompactRow
          key={row.key}
          row={row}
          metricType={props.metricType}
          status="Unsaved on this device"
          tone="attention"
          announcement="status"
          detail={activeSetVersionEvidenceLabel(row.version)}
          action={pendingFixHint}
        >
          <ExactResultContext result={row.result} />
          {props.renderSaveRecovery?.(row)}
        </CompactRow>
      );
    case "saving":
      return (
        <CompactRow
          key={row.key}
          row={row}
          metricType={props.metricType}
          status="Saving"
          tone="attention"
          announcement="status"
          detail={activeSetVersionEvidenceLabel(row.version)}
          action={pendingFixHint}
        >
          <ExactResultContext result={row.result} />
          {props.renderSaveRecovery?.(row)}
        </CompactRow>
      );
    case "retrying":
      return (
        <CompactRow
          key={row.key}
          row={row}
          metricType={props.metricType}
          status="Retrying"
          tone="attention"
          announcement="status"
          detail={activeSetVersionEvidenceLabel(row.version)}
          action={pendingFixHint}
        >
          <ExactResultContext result={row.result} />
          {props.renderSaveRecovery?.(row)}
        </CompactRow>
      );
    case "failed":
      return (
        <CompactRow
          key={row.key}
          row={row}
          metricType={props.metricType}
          status="Save failed"
          tone="attention"
          announcement="alert"
          detail={activeSetVersionEvidenceLabel(row.version)}
        >
          <ExactResultContext result={row.result} />
          {props.renderSaveRecovery?.(row)}
        </CompactRow>
      );
    case "saved":
      return (
        <CompactRow
          key={row.key}
          row={row}
          metricType={props.metricType}
          status="Saved"
          tone="saved"
          detail={activeSetVersionEvidenceLabel(row.version)}
          action={props.renderSavedRowAction?.(row) ?? null}
        />
      );
    case "skipped":
      return (
        <CompactRow
          key={row.key}
          row={row}
          metricType={props.metricType}
          status="Skipped"
          detail={[knownReason(row.reasonCode), row.note].filter(Boolean).join(" · ")}
        >
          {props.renderOutcomeStatus?.(row)}
        </CompactRow>
      );
    case "abandoned":
      return (
        <CompactRow
          key={row.key}
          row={row}
          metricType={props.metricType}
          status="Abandoned"
          detail={[knownReason(row.reasonCode), row.note].filter(Boolean).join(" · ")}
        >
          {props.renderOutcomeStatus?.(row)}
        </CompactRow>
      );
    case "completed_without_result":
      return (
        <CompactRow
          key={row.key}
          row={row}
          metricType={props.metricType}
          status="Needs review"
          tone="attention"
          announcement="alert"
          detail={row.message}
        />
      );
    case "unknown_legacy":
      return (
        <CompactRow
          key={row.key}
          row={row}
          metricType={props.metricType}
          status="Unknown"
          tone="attention"
          announcement="alert"
          detail={[row.version == null ? null : activeSetVersionEvidenceLabel(row.version), row.message]
            .filter(Boolean)
            .join(" · ")}
        >
          {row.result != null && <ExactResultContext result={row.result} />}
        </CompactRow>
      );
  }
}

export function ActiveSetLedger({
  focused = false,
  exerciseId,
  exerciseName,
  metricType,
  editablePlan,
  rows,
  diagnostics,
  diagnosticRows = [],
  renderCurrentRow,
  renderPlannedRow,
  renderPlannedRowDetail,
  renderSaveRecovery,
  renderOutcomeStatus,
  renderSavedRowAction,
}: Props) {
  const unresolvedDiagnosticCount =
    diagnostics.unlinkedSetIds.length +
    diagnostics.duplicateSetIds.length;
  const secondaryRows = focused ? rows.filter((row) =>
    row.state === "saved" || row.state === "skipped" || row.state === "abandoned" ||
    (row.state === "planned" && row.membership !== "extra"),
  ) : [];
  const secondaryKeys = new Set(secondaryRows.map((row) => row.key));
  const renderRow = (row: ActiveSetRow) => renderExhaustiveRow(row, {
    exerciseName, metricType, editablePlan, renderCurrentRow, renderPlannedRow,
    renderPlannedRowDetail, renderSaveRecovery, renderOutcomeStatus, renderSavedRowAction,
  });

  return (
    <div
      role="group"
      data-testid="active-set-ledger"
      aria-labelledby={`active-set-ledger-${exerciseId}`}
      className="overflow-hidden rounded-lg border bg-[var(--surface-primary)]"
    >
      <span
        id={`active-set-ledger-${exerciseId}`}
        className="sr-only"
      >
        {exerciseName} set ledger
      </span>
      <ol className="divide-y">
        {rows.filter((row) => !secondaryKeys.has(row.key)).map(renderRow)}
        {diagnosticRows.map((row) => (
          <li
            key={row.key}
            data-set-row-state="unknown_legacy"
            data-set-membership="unknown"
            className="bg-[var(--surface-attention)] px-2.5 py-2 text-sm"
          >
            <div role="alert">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="font-medium">{row.label}</span>
                <span className="font-medium tabular-nums">{row.summary}</span>
                <span className="text-xs font-medium text-amber-900 dark:text-amber-100">
                  Unknown
                </span>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {[row.version == null ? null : activeSetVersionEvidenceLabel(row.version), row.message]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              <ExactResultContext result={row.result} />
            </div>
          </li>
        ))}
      </ol>
      {secondaryRows.length > 0 && (
        <details className="border-t px-2.5 text-sm" data-testid="focused-set-history">
          <summary className="flex min-h-11 cursor-pointer items-center font-medium text-primary">
            Set history &amp; planned sets · {secondaryRows.length}
          </summary>
          <ol className="divide-y">{secondaryRows.map(renderRow)}</ol>
        </details>
      )}
      {rows.length === 0 && diagnosticRows.length === 0 && (
        <p className="px-3 py-2 text-sm text-muted-foreground">
          No working sets are available.
        </p>
      )}
      {unresolvedDiagnosticCount > diagnosticRows.length && (
        <p
          role="alert"
          data-testid="active-set-ledger-diagnostics"
          className="border-t bg-[var(--surface-attention)] px-3 py-2 text-xs"
        >
          Some saved results could not be matched to their sets. Check them before counting them as completed.
        </p>
      )}
    </div>
  );
}
