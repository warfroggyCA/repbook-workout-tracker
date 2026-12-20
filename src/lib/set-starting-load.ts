import type {
  SessionExerciseData,
  SessionOccurrenceData,
} from "@/components/session/types";
import {
  buildPerformedSetMeasurement,
  isSupportedSetWriterSemanticDefinition,
  resolveFutureSetWriterMetricType,
  type PerformedMetricType,
  type SetLoadEntryMeaning,
} from "@/lib/set-metric-semantics";
import type {
  PreviousComparableSetEvidence,
  PreviousComparableSetResult,
} from "@/services/previous-comparable-sets";
import { isAppendedExtraSetOccurrence } from "@/lib/session-occurrences";
import { isHandheldPerImplement } from "@/lib/previous-set-comparison";
import { convertWeight, type LoadUnit } from "@/lib/units";

export type SetStartingLoadSource =
  | "Previous set in this workout"
  | "Program target"
  | "Same set last workout"
  | "Previous comparable set";

export type SetStartingLoadPreview =
  | {
      status: "available";
      weight: number;
      unit: LoadUnit;
      source: SetStartingLoadSource;
    }
  | {
      status: "loading";
    }
  | {
      status: "not_applicable";
    }
  | {
      status: "unavailable";
      canConfirmRecordedWeight?: true;
    };

type Available = Extract<PreviousComparableSetResult, { status: "available" }>;
type Unavailable = Extract<PreviousComparableSetResult, { status: "unavailable" }>;
type ComparisonInput = {
  exercise: SessionExerciseData;
  setNumber: number;
  unit?: LoadUnit;
  loadEntryMeaning: SetLoadEntryMeaning | null;
  occurrence?: SessionOccurrenceData | null;
  comparisonTemporarilyUnavailable?: boolean;
};

export type PreviousSetComparisonReason = Unavailable["reason"]
  | "handheld_convention_unavailable"
  | "comparison_loading"
  | "incompatible_load_entry_meaning"
  | "incompatible_measurement"
  | "no_comparable_set_for_position"
  | "ambiguous_set_position"
  | "invalid_measurement";

export type PreviousSetComparison =
  | {
      status: "available";
      reason: null;
      explanation: string;
      set: PreviousComparableSetEvidence;
      source: Available["source"];
      previousRecorded: null;
      matchesCurrentPrescription: boolean;
    }
  | {
      status: "unavailable" | "loading";
      reason: PreviousSetComparisonReason;
      explanation: string;
      set: null;
      source: Available["source"] | null;
      previousRecorded: NonNullable<Unavailable["previousRecorded"]> | null;
      matchesCurrentPrescription: false;
    };

const unavailableReasons: Record<PreviousSetComparisonReason, string> = {
  handheld_convention_unavailable: "We can’t confirm how the earlier weight was counted.",
  comparison_loading: "Checking previous comparable set…",
  current_exercise_unavailable: "Previous comparison unavailable.",
  unsupported_current_semantics: "This exercise uses a measurement we can’t compare yet.",
  load_entry_meaning_unavailable: "Choose the equipment and how you enter weight to compare sets.",
  no_comparable_history: "There isn’t enough information to compare an earlier set.",
  incompatible_load_entry_meaning: "The weight was entered differently.",
  incompatible_measurement: "The exercise or measurement doesn’t match this set.",
  no_comparable_set_for_position: "There’s no matching set at this position in that workout.",
  ambiguous_set_position: "More than one set has this number. We can’t tell which one matches.",
  invalid_measurement: "The earlier measurement is missing or incomplete.",
};

function unavailable(
  reason: PreviousSetComparisonReason,
  source: Available["source"] | null = null,
  previousRecorded: NonNullable<Unavailable["previousRecorded"]> | null = null,
): PreviousSetComparison {
  return {
    status: reason === "comparison_loading" ? "loading" : "unavailable",
    reason,
    explanation: unavailableReasons[reason],
    source,
    previousRecorded,
    set: null,
    matchesCurrentPrescription: false,
  };
}

// A repeated exercise can have two set 1s. Only a unique server match can
// disambiguate them. A set at another position is never a substitute.
export function previousSetForPosition(sets: PreviousComparableSetEvidence[], setNumber: number) {
  const atPosition = sets.filter((set) => set.setNo === setNumber);
  const matched = atPosition.filter((set) => set.matchesCurrentPrescription === true);
  const exact = matched.length === 1 ? matched[0] : null;
  return {
    exact,
    display: exact ?? (atPosition.length === 1 ? atPosition[0] : null),
    ambiguous: atPosition.length > 1 && !exact,
  };
}

function loadUnit(value: unknown): value is LoadUnit {
  return value === "lb" || value === "kg";
}

function usesWeight(metric: PerformedMetricType) {
  return metric === "weight_reps" || metric === "assisted_reps" || metric === "weight_duration_per_side";
}

/** The card, focus view and starting weight all use the same position and source. */
export function resolvePreviousSetComparison(input: ComparisonInput): PreviousSetComparison {
  if (input.comparisonTemporarilyUnavailable) return unavailable("comparison_loading");
  const { exercise, setNumber, occurrence, loadEntryMeaning } = input;
  const previous = exercise.previousComparable;
  if (!previous || previous.currentSessionExerciseId !== exercise.id) {
    return unavailable("current_exercise_unavailable");
  }
  if (previous.status === "unavailable") {
    const handheld = isHandheldPerImplement(exercise.loadType, exercise.loadSemantics, exercise.metricType ?? null);
    const reason = handheld && loadEntryMeaning == null &&
      (previous.reason === "load_entry_meaning_unavailable" || (previous.reason === "no_comparable_history" && previous.previousRecorded))
      ? "handheld_convention_unavailable" : previous.reason;
    return unavailable(reason, null, previous.previousRecorded ?? null);
  }
  const { semantics, source } = previous;
  if (previous.exerciseId !== exercise.exerciseId || semantics.version !== 1 ||
      !exercise.metricType || semantics.metricType !== resolveFutureSetWriterMetricType({
        metricType: exercise.metricType, loadSemantics: exercise.loadSemantics,
      }) || !exercise.loadType.trim() || semantics.loadType !== exercise.loadType ||
      !exercise.loadSemantics || semantics.loadSemantics !== exercise.loadSemantics ||
      !isSupportedSetWriterSemanticDefinition(semantics)) {
    return unavailable("incompatible_measurement");
  }
  if (semantics.snapshotFreeHandheld) {
    if (loadEntryMeaning !== null || semantics.loadEntryMeaning !== null ||
        !isHandheldPerImplement(semantics.loadType, semantics.loadSemantics, semantics.metricType)) {
      return unavailable("incompatible_load_entry_meaning");
    }
  } else if (usesWeight(semantics.metricType)) {
    if (!loadEntryMeaning || loadEntryMeaning === "legacy_unknown") {
      return unavailable("load_entry_meaning_unavailable");
    }
    if (semantics.loadEntryMeaning !== loadEntryMeaning) {
      return unavailable("incompatible_load_entry_meaning");
    }
  }
  const { display: set, exact, ambiguous } = previousSetForPosition(previous.sets, setNumber);
  if (ambiguous) return unavailable("ambiguous_set_position", source);
  if (!set || !Number.isInteger(setNumber) || setNumber < 1) {
    return unavailable("no_comparable_set_for_position", source);
  }
  if ((set.weight != null && !loadUnit(set.weightUnit)) ||
      !buildPerformedSetMeasurement({ ...set, metricType: semantics.metricType, loadSemantics: semantics.loadSemantics }).ok) {
    return unavailable("invalid_measurement", source);
  }
  const matchesCurrentPrescription = !semantics.snapshotFreeHandheld && exact != null && set.hasPainOrLimitation === false &&
    usesWeight(semantics.metricType) && exercise.modificationType === "as_planned" &&
    occurrence?.kind === "working_set" && occurrence.origin === "planned" &&
    occurrence.outcome === "pending" && occurrence.sessionExerciseId === exercise.id &&
    occurrence.plannedExerciseId === exercise.exerciseId && occurrence.kindOrdinal + 1 === setNumber &&
    occurrence.plannedLoad != null && occurrence.plannedLoad === exercise.targetLoad &&
    loadUnit(occurrence.plannedLoadUnit) && occurrence.plannedLoadUnit === exercise.targetLoadUnit &&
    occurrence.plannedRepsMin === exercise.targetRepsMin && occurrence.plannedRepsMax === exercise.targetRepsMax;
  return {
    status: "available",
    set,
    source,
    reason: null,
    previousRecorded: null,
    matchesCurrentPrescription,
    explanation: set.hasPainOrLimitation
      ? "Pain, a technique issue or a limitation was recorded. This set won’t set your starting weight."
      : matchesCurrentPrescription
        ? "The same set, target and equipment matched your last workout."
        : "Same exercise and measurement. The workout or target may differ.",
  };
}

/** A deliberate draft edit only. No conversion or guessing how a pair was counted. */
export function confirmableHandheldWeight(comparison: PreviousSetComparison, unit: LoadUnit) {
  const prior = comparison.previousRecorded;
  if (comparison.reason !== "handheld_convention_unavailable" || !prior?.canConfirmPerImplement ||
      prior.weightUnit !== unit || !loadUnit(unit) || prior.weight == null || prior.weight <= 0 ||
      !buildPerformedSetMeasurement({
        metricType: "weight_reps", loadSemantics: "per_implement", weight: prior.weight,
        weightUnit: unit, reps: prior.reps, distanceKm: null, durationSeconds: null,
      }).ok) return null;
  return prior.weight;
}

export function resolveRepDefault(
  exercise: SessionExerciseData,
  setNumber: number,
  metricType: PerformedMetricType,
  occurrence?: SessionOccurrenceData | null,
) {
  if (metricType !== "reps" && metricType !== "weight_reps" && metricType !== "assisted_reps") {
    return { reps: null, source: null };
  }
  const prior = [...exercise.sets]
    .filter((set) => set.setNo < setNumber)
    .sort((left, right) => right.setNo - left.setNo)[0];
  if (prior?.reps != null) return { reps: prior.reps, source: "previous set here" };
  const plan = occurrence?.plannedExerciseId === exercise.exerciseId &&
    (occurrence.plannedRepsMin != null || occurrence.plannedRepsMax != null) ? occurrence : null;
  const min = plan ? plan.plannedRepsMin : exercise.targetRepsMin;
  const max = plan ? plan.plannedRepsMax : exercise.targetRepsMax;
  const reps = max ?? min ?? null;
  const source = reps == null ? null
    : exercise.modificationType === "added" ? "workout target"
    : min != null && max != null && min < max ? "top of plan range" : "plan";
  return { reps, source };
}

export function resolveSetStartingReps(...args: Parameters<typeof resolveRepDefault>) {
  return resolveRepDefault(...args).reps;
}

function startingLoad(
  weight: number | null | undefined,
  from: LoadUnit | null | undefined,
  to: LoadUnit,
  source: SetStartingLoadSource,
): SetStartingLoadPreview | null {
  if (weight == null || !Number.isFinite(weight) || weight < 0 || weight > 2000 ||
      !loadUnit(from) || !loadUnit(to)) return null;
  const converted = convertWeight(weight, from, to);
  if (converted > 2000) return null;
  return { status: "available", weight: converted, unit: to, source };
}

// These are editable defaults only. A prior set can take precedence over the
// plan only when the server matched its prescription, slot and performed setup.
export function resolveSetStartingLoad(
  input: ComparisonInput & { unit: LoadUnit },
): SetStartingLoadPreview {
  const { exercise, setNumber, occurrence, unit } = input;
  const metricType = resolveFutureSetWriterMetricType({
    metricType: exercise.metricType ?? "weight_reps",
    loadSemantics: exercise.loadSemantics,
  });
  if (!usesWeight(metricType)) return { status: "not_applicable" };

  const comparison = resolvePreviousSetComparison(input);
  const last = comparison.set;
  if (comparison.matchesCurrentPrescription && last) {
    const exact = startingLoad(last.weight, last.weightUnit, unit, "Same set last workout");
    if (exact) return exact;
  }

  const earlier = [...exercise.sets]
    .filter((set) => set.setNo < setNumber)
    .sort((left, right) => right.setNo - left.setNo)[0];
  if (earlier && earlier.matchesCurrentSetup !== false &&
      (!earlier.metricType || earlier.metricType === metricType) &&
      !earlier.pain && !earlier.techniqueIssue && !earlier.limitationCause) {
    const previous = startingLoad(earlier.weight, earlier.weightUnit, unit, "Previous set in this workout");
    if (previous) return previous;
  }

  // Keep the amount and its unit together. A stale occurrence cannot supply a
  // missing unit for a newer exercise target.
  if (exercise.targetLoad != null || exercise.targetLoadUnit != null) {
    return startingLoad(exercise.targetLoad, exercise.targetLoadUnit, unit, "Program target") ??
      { status: "unavailable" };
  }
  // An appended set copies the preceding load, including its old setup.
  // Only the checked earlier set above may supply that performed weight.
  if (occurrence?.plannedExerciseId === exercise.exerciseId &&
      !isAppendedExtraSetOccurrence(occurrence) &&
      (occurrence.plannedLoad != null || occurrence.plannedLoadUnit != null)) {
    return startingLoad(occurrence.plannedLoad, occurrence.plannedLoadUnit, unit, "Program target") ??
      { status: "unavailable" };
  }
  if (comparison.status === "loading") return { status: "loading" };
  if (last?.hasPainOrLimitation === false) {
    const previous = startingLoad(last.weight, last.weightUnit, unit, "Previous comparable set");
    if (previous) return previous;
  }
  if (confirmableHandheldWeight(comparison, unit) != null) {
    return { status: "unavailable", canConfirmRecordedWeight: true };
  }
  return { status: "unavailable" };
}

export function setStartingLoadPreviewText(preview: SetStartingLoadPreview) {
  if (preview.status === "available") {
    return `${preview.weight} ${preview.unit} · ${preview.source}`;
  }
  if (preview.status === "loading") return "Checking previous comparable load…";
  if (preview.status === "not_applicable") return "No weight entry for this exercise";
  if (preview.canConfirmRecordedWeight) return "Check the last recorded weight before logging";
  return "No starting load available";
}
