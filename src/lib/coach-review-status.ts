import { TRAINING_CADENCE_ALGORITHM_VERSION } from "@/lib/training-cadence";
import { PRESCRIPTION_OUTCOME_ALGORITHM_VERSION } from "@/lib/set-metric-semantics";
import { isValidIanaTimezone, workoutLocalDate } from "@/lib/workout-calendar";

export const COACHING_WINDOW_DAYS = 84;

export function coachingWindowStart(now: Date) {
  return new Date(now.getTime() - COACHING_WINDOW_DAYS * 86_400_000);
}

function hasRecordedWindow(value: Record<string, unknown>, now: Date, timezone: string) {
  if (
    value.windowDays !== COACHING_WINDOW_DAYS ||
    typeof value.generatedAt !== "string" ||
    !timezone || !isValidIanaTimezone(timezone)
  ) return false;
  const generated = new Date(value.generatedAt);
  // The writer subtracts elapsed hours. A daylight-saving transition can
  // move the first local date by a day relative to calendar subtraction.
  return generated.getTime() <= now.getTime() &&
    generated.toISOString() === value.generatedAt &&
    value.sinceLocalDate === workoutLocalDate(coachingWindowStart(generated), timezone) &&
    value.untilLocalDate === workoutLocalDate(generated, timezone);
}

export function coachReviewStatus(
  digest: unknown,
  revision: string,
  now: Date,
  timezone: string,
) {
  const value =
    digest && typeof digest === "object" && !Array.isArray(digest)
      ? (digest as Record<string, unknown>)
      : {};
  if (
    value.cadenceAlgorithmVersion !== TRAINING_CADENCE_ALGORITHM_VERSION ||
    value.prescriptionOutcomeAlgorithmVersion !==
      PRESCRIPTION_OUTCOME_ALGORITHM_VERSION
  ) {
    return {
      current: false,
      message:
        "This older review may use calculations that have since changed.",
    };
  }
  if (
    ("schemaVersion" in value && value.schemaVersion !== "2") ||
    typeof value.sourceEvidenceRevision !== "string" ||
    !/^(0|[1-9][0-9]*)$/.test(value.sourceEvidenceRevision) ||
    !Number.isSafeInteger(Number(value.sourceEvidenceRevision)) ||
    !/^(0|[1-9][0-9]*)$/.test(revision) ||
    !Number.isSafeInteger(Number(revision)) ||
    !hasRecordedWindow(value, now, timezone)
  ) {
    return {
      current: false,
      message:
        "This saved review has not been checked against your current training records.",
    };
  }
  if (value.sourceEvidenceRevision !== revision) {
    return {
      current: false,
      message: "Your training records have changed since this review.",
    };
  }
  if (value.untilLocalDate !== workoutLocalDate(now, timezone)) {
    return {
      current: false,
      message:
        "This review covers an earlier period. Update it for your current training window.",
    };
  }
  return { current: true, message: null };
}

export function hasReviewableTraining(
  workouts: { completedSessions: number; abandonedSessions: number },
  activities: number,
): boolean {
  return workouts.completedSessions > 0 || workouts.abandonedSessions > 0 || activities > 0;
}
