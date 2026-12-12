import type { WorkoutSetOutboxEntry } from "@/lib/workout-set-outbox";
import { effortChoiceForLegacyRpe } from "@/lib/active-workout-language";
import {
  LIMITATION_CAUSE_LABELS,
  TECHNIQUE_ISSUE_LABELS,
} from "@/lib/set-exception-context";
import { formatPainEvidence } from "@/lib/pain-evidence";
import type { SessionExerciseData, SessionOccurrenceData } from "@/components/session/types";
import { nextActionableOccurrence, workingSetDisplayPosition } from "@/lib/session-occurrences";

export const REVIEW_WORKOUT_SET_COPY = "review-workout-set-copy";

export type CurrentSetBlocker = { reason: string } & (
  | { kind: "exercise_skip" }
  | { kind: "preparation"; targetId: string }
  | { kind: "failed_set"; clientKey: string }
  | { kind: "choose_equipment" | "check_equipment" | "complete_setup" | "replace_equipment" | "measurement" }
);

export const currentSetRecoveryLabel: Record<CurrentSetBlocker["kind"], string> = {
  exercise_skip: "Resolve skipped exercise",
  preparation: "Complete preparation",
  failed_set: "Review save problem",
  choose_equipment: "Choose equipment",
  check_equipment: "Check equipment",
  complete_setup: "Complete equipment setup",
  replace_equipment: "Replace for today",
  measurement: "Review measurement",
};

export function workoutHashTarget(hash: string): string | null {
  if (!hash.startsWith("#") || hash.length > 512) return null;
  try {
    const id = decodeURIComponent(hash.slice(1));
    return /^[a-zA-Z0-9_-]+$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

// A link may reveal a card or the first unresolved action. It cannot make a
// future, replaced, already recorded or different exercise's set editable.
export function workoutRecoveryDestination(
  targetId: string,
  exercises: readonly Pick<SessionExerciseData, "id">[],
  occurrences: SessionOccurrenceData[],
  locallyRecorded: ReadonlySet<string>,
) {
  const exercise = exercises.find((row) => targetId === `exercise-${row.id}`);
  if (exercise) return { kind: "exercise" as const, exerciseId: exercise.id };
  const next = nextActionableOccurrence(occurrences.filter((row) => !locallyRecorded.has(row.id)));
  if (!next) return null;
  const exerciseId = next.sessionExerciseId;
  if (exerciseId != null && !exercises.some((row) => row.id === exerciseId)) return null;
  if (next.kind !== "working_set") {
    return targetId === `warmup-occurrence-${next.id}`
      ? { kind: "warmup" as const, exerciseId } : null;
  }
  if (exerciseId == null) return null;
  const prefix = workingSetDisplayPosition(next, occurrences).kind === "extra"
    ? "added-set-entry" : "set-entry";
  return targetId === `${prefix}-${exerciseId}-${next.id}`
    ? { kind: "set" as const, exerciseId, occurrenceId: next.id } : null;
}

export function formatRetainedContext(entry: WorkoutSetOutboxEntry) {
  const context: string[] = [];
  if (entry.rir != null) context.push(`RIR ${entry.rir}`);
  if (entry.rpe != null) {
    const category = effortChoiceForLegacyRpe(entry.rpe);
    context.push(category
      ? `${category.label} (RPE ${entry.rpe})`
      : `RPE ${entry.rpe}`);
  }
  if (entry.techniqueIssue != null) {
    context.push(`Technique: ${TECHNIQUE_ISSUE_LABELS[entry.techniqueIssue]}`);
  }
  if (entry.limitationCause != null) {
    context.push(`Limited by: ${LIMITATION_CAUSE_LABELS[entry.limitationCause]}`);
  }
  if (entry.pain != null) {
    context.push(formatPainEvidence({ ...entry.pain, source: "set_exception" }));
  }
  return context.length === 0 ? "" : ` · ${context.join(" · ")}`;
}

export function formatRetainedMeasurement(entry: WorkoutSetOutboxEntry) {
  if (entry.metricType === "weight_duration_per_side") return `${entry.weight} ${entry.weightUnit} · ${entry.durationSeconds} sec/side`;
  if (entry.metricType === "duration") {
    return `${entry.durationSeconds} sec`;
  }
  if (entry.metricType === "distance_duration") {
    return entry.durationSeconds == null
      ? `${entry.distanceKm} km`
      : `${entry.distanceKm} km · ${entry.durationSeconds} sec`;
  }
  const repetitions = `${entry.reps} reps`;
  if (entry.metricType === "assisted_reps") {
    return `Assistance: ${entry.weight} ${entry.weightUnit} · ${repetitions}`;
  }
  return entry.weight == null
    ? repetitions
    : `${entry.weight} ${entry.weightUnit} × ${repetitions}`;
}
