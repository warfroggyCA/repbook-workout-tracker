import type { AthleteInsightCandidate } from "@/lib/athlete-insights";
import {
  incompleteSessionReasonSchema,
  INCOMPLETE_SESSION_REASON_LABELS,
} from "@/lib/session-completion-semantics";

export type WorkoutSummaryTerminalState =
  | "in_progress"
  | "completed"
  | "completed_without_prescription"
  | "completed_with_remaining_work"
  | "legacy_incomplete_outcome_unknown"
  | "abandoned";

export type WorkoutSummaryTone =
  | "neutral"
  | "positive"
  | "attention";

export type WorkoutSummaryAnswer = {
  value: string;
  detail: string;
  tone: WorkoutSummaryTone;
  href?: string;
  actionLabel?: string;
};

export type WorkoutSummaryViewModel = {
  happened: WorkoutSummaryAnswer;
  changed: WorkoutSummaryAnswer;
  notable: WorkoutSummaryAnswer;
  next: WorkoutSummaryAnswer;
  recordContext: string[];
};

type TargetOutcomes = {
  below: number;
  at: number;
  above: number;
  unknown: number;
  supported: number;
};

export type WorkoutSummaryInput = {
  terminalState: WorkoutSummaryTerminalState;
  terminalLabel: string;
  performedExerciseCount: number;
  workingSetCount: number;
  plannedWork?: ReturnType<typeof describePlannedWork>;
  warmupCount: number;
  durationSummary: string;
  durationExcluded: boolean;
  targetOutcomes: TargetOutcomes;
  targetDenominatorComplete: boolean;
  positivePainEvidenceCount: number;
  setExceptionEvidenceCount: number;
  explicitNoIssueEvidenceCount: number;
  painEvidenceUnknown: boolean;
  hasUnclearPainEntry?: boolean;
  correctionLabel: string;
  hasCorrections: boolean;
  provenanceLabel: string;
  showProvenance: boolean;
  programLinkLabel: string | null;
  hasMixedWeightUnits: boolean;
  pendingDecisionCount: number;
  incompleteReasonLabel: string | null;
  timingCanBeReviewed: boolean;
  sessionResultInsight?: AthleteInsightCandidate | null;
};

function countLabel(count: number, singular: string, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}

/** Keep unfinished work separate from a completed set with no usable target. */
export function describePlannedWork(
  occurrences: ReadonlyArray<{
    kind: string;
    origin: string;
    outcome: string;
    resolutionSemanticsVersion: number | null;
    resolutionReasonCode: string | null;
    completedSetId: string | null;
  }>,
  matchedSetIds: ReadonlySet<string>,
  unknownTargets: number,
) {
  const groups = new Map<string, number>();
  let completedWithoutTarget = unknownTargets;
  for (const item of occurrences) {
    if (item.kind !== "working_set" || item.origin !== "planned") continue;
    if (item.outcome === "completed" && item.completedSetId && matchedSetIds.has(item.completedSetId)) continue;
    const reason = incompleteSessionReasonSchema.safeParse(item.resolutionReasonCode);
    const label = item.outcome === "skipped"
      ? "skipped"
      : item.outcome === "abandoned" ? "unfinished" : "outcome unknown";
    const detail = item.resolutionSemanticsVersion === 1 && reason.success
      ? INCOMPLETE_SESSION_REASON_LABELS[reason.data]
      : "reason unknown";
    const key = label === "outcome unknown" ? label : `${label} (${detail})`;
    groups.set(key, (groups.get(key) ?? 0) + 1);
    completedWithoutTarget--;
  }
  return {
    reasons: [...groups].map(([label, count]) => `${count} ${label}`),
    unassessed: Math.max(0, completedWithoutTarget),
  };
}

function changedAnswer(input: WorkoutSummaryInput): WorkoutSummaryAnswer {
  if (
    input.terminalState === "abandoned" ||
    input.terminalState === "in_progress"
  ) {
    return {
      value: input.terminalState === "abandoned" ? "Workout not completed" : "Finish to see a comparison",
      detail:
        input.terminalState === "abandoned"
          ? "Your saved work is kept, but this unfinished workout does not count toward progress."
          : "Finish the workout to compare your sets with their targets.",
      tone: "neutral",
    };
  }

  if (input.sessionResultInsight != null) {
    return {
      value: input.sessionResultInsight.headline,
      detail:
        input.sessionResultInsight.detail ??
        "Only sets with matching measurements were compared.",
      tone: "neutral",
      href: input.sessionResultInsight.action?.href,
      actionLabel: input.sessionResultInsight.action?.label,
    };
  }

  const outcomes = input.targetOutcomes;
  if (outcomes.supported === 0) {
    const limitation = input.plannedWork && outcomes.unknown
      ? input.plannedWork.unassessed > 0
        ? `${countLabel(input.plannedWork.unassessed, "planned set")} could not be assessed against a target.`
        : "No completed sets have matching targets."
      : outcomes.unknown > 0
      ? `${countLabel(outcomes.unknown, "planned set")} could not be compared because details are missing.`
      : "This workout has no matching targets to compare with its saved sets.";
    return {
      value: "Not enough detail to compare",
      detail: limitation,
      tone: "neutral",
    };
  }

  const parts = [
    outcomes.above > 0 ? `${outcomes.above} above target` : null,
    outcomes.at > 0 ? `${outcomes.at} at target` : null,
    outcomes.below > 0 ? `${outcomes.below} below target` : null,
  ].filter((part): part is string => part != null);
  const limitations = [
    (input.plannedWork?.unassessed ?? outcomes.unknown) > 0
      ? `${countLabel(input.plannedWork?.unassessed ?? outcomes.unknown, "target outcome")} unknown`
      : null,
    !input.targetDenominatorComplete
      ? "some planned sets are missing"
      : null,
  ].filter((part): part is string => part != null);

  return {
    value:
      outcomes.below > 0
        ? "Some sets were below target"
        : outcomes.above > 0
          ? "Some sets were above target"
          : "Recorded targets met",
    detail: `${parts.join(" · ")}${
      limitations.length > 0 ? `. Limits: ${limitations.join("; ")}.` : "."
    }`,
    tone: outcomes.below > 0 ? "attention" : "positive",
  };
}

function notableAnswer(input: WorkoutSummaryInput): WorkoutSummaryAnswer {
  if (input.positivePainEvidenceCount > 0) {
    return {
      value: "Pain or limitation was recorded",
      detail: `${countLabel(
        input.positivePainEvidenceCount,
        "pain observation",
      )} remains attached to the performed record.`,
      tone: "attention",
      href: input.pendingDecisionCount > 0 ? "#pain-evidence" : undefined,
      actionLabel:
        input.pendingDecisionCount > 0 ? "See pain details" : undefined,
    };
  }

  if (input.setExceptionEvidenceCount > 0) {
    return {
      value: "Technique or limitation was recorded",
      detail: `Retained technique or limitation context is attached to ${countLabel(
        input.setExceptionEvidenceCount,
        "performed set",
      )}.`,
      tone: "attention",
      href: "#technical-record",
      actionLabel: "Review set context",
    };
  }

  if (input.terminalState === "abandoned") {
    return {
      value: "The workout was abandoned",
      detail:
        "You can edit your saved sets. The workout stays unfinished.",
      tone: "attention",
    };
  }

  if (
    input.terminalState === "completed_with_remaining_work" ||
    input.terminalState === "legacy_incomplete_outcome_unknown"
  ) {
    return {
      value: "Planned work remained",
      detail:
        input.incompleteReasonLabel == null
          ? "The historical cause is unsupported; completed work remains intact."
          : `Recorded finish reason: ${input.incompleteReasonLabel}.`,
      tone: "attention",
    };
  }

  if (input.durationExcluded) {
    return {
      value: "Active time is unavailable",
      detail:
        "This workout is left out of time comparisons. Its original times are kept.",
      tone: "attention",
      href:
        input.pendingDecisionCount > 0 && input.timingCanBeReviewed
          ? "#technical-record"
          : undefined,
      actionLabel:
        input.pendingDecisionCount > 0 && input.timingCanBeReviewed
          ? "Review timing options"
          : undefined,
    };
  }

  if (input.hasCorrections) {
    return {
      value: "This record has corrections",
      detail: `${input.correctionLabel}. Earlier values remain available in its edit history.`,
      tone: "neutral",
      href: "#technical-record",
      actionLabel: "Open technical record",
    };
  }

  if (input.painEvidenceUnknown) {
    return {
      value: "Pain status unknown",
      detail: input.hasUnclearPainEntry
        ? "Some saved pain details could not be interpreted."
        : "No pain details were recorded.",
      tone: "neutral",
    };
  }

  return {
    value: "No notable issue was recorded",
    detail:
      input.explicitNoIssueEvidenceCount > 0
        ? "You recorded no issues for this workout."
        : "No issues were found in the recorded details.",
    tone: "positive",
  };
}

function nextAnswer(input: WorkoutSummaryInput): WorkoutSummaryAnswer {
  if (input.pendingDecisionCount > 0) {
    return {
      value: `${countLabel(input.pendingDecisionCount, "Program decision")} ${
        input.pendingDecisionCount === 1 ? "needs" : "need"
      } review`,
      detail: "Nothing changes unless you approve it.",
      tone: "attention",
      href: "/coach",
      actionLabel: "Review decisions",
    };
  }

  if (input.positivePainEvidenceCount > 0) {
    return {
      value: "Review the recorded issue before next time",
      detail:
        "You can review the details. Your plan is unchanged.",
      tone: "attention",
      href: "#pain-evidence",
      actionLabel: "See pain details",
    };
  }

  if (input.durationExcluded && input.timingCanBeReviewed) {
    return {
      value: "Check the workout time",
      detail:
        "You can correct the time if it is wrong.",
      tone: "neutral",
      href: "#technical-record",
      actionLabel: "Review timing options",
    };
  }

  return {
    value: "Nothing needs a decision",
    detail: "Repbook has not proposed a Program change from this workout.",
    tone: "positive",
  };
}

export function buildWorkoutSummaryViewModel(
  input: WorkoutSummaryInput,
): WorkoutSummaryViewModel {
  const performedParts = [
    countLabel(input.performedExerciseCount, "exercise"),
    countLabel(input.workingSetCount, "working set"),
    ...(input.plannedWork?.reasons ?? []),
    input.warmupCount > 0
      ? countLabel(input.warmupCount, "completed warm-up")
      : null,
    input.durationSummary,
  ].filter((part): part is string => part != null);

  const recordContext = [
    input.showProvenance ? input.provenanceLabel : null,
    input.programLinkLabel,
    input.hasCorrections ? input.correctionLabel : null,
    input.hasMixedWeightUnits
      ? "Mixed recorded load units remain separate"
      : null,
  ].filter((part): part is string => part != null);

  return {
    happened: {
      value: input.terminalLabel,
      detail: performedParts.join(" · "),
      tone:
        input.terminalState === "completed" ||
        input.terminalState === "completed_without_prescription"
          ? "positive"
          : input.terminalState === "abandoned"
            ? "attention"
            : "neutral",
    },
    changed: changedAnswer(input),
    notable: notableAnswer(input),
    next: nextAnswer(input),
    recordContext,
  };
}
