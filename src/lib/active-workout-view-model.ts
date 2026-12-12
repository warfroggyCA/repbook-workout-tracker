import type {
  SessionExerciseData,
  SessionOccurrenceData,
} from "@/components/session/types";
import {
  formatSessionGuidanceAction,
  type EquipmentPreparationCue,
  type SessionGuidanceFocusAction,
  type SessionGuidanceAction,
  type SessionGuidanceProjection,
} from "@/lib/session-guidance";
import {
  resolveFutureSetWriterMetricType,
  type PerformedMetricType,
  type SetLoadEntryMeaning,
} from "@/lib/set-metric-semantics";
import {
  resolvePreviousSetComparison,
  type PreviousSetComparisonReason,
  resolveSetStartingLoad,
  resolveSetStartingReps,
  type SetStartingLoadPreview,
} from "@/lib/set-starting-load";
import type { LoadUnit } from "@/lib/units";
import { workingSetOccurrenceOrderIsEligible } from "@/lib/session-occurrences";
import type {
  PreviousComparableSetEvidence,
  PreviousComparableSetResult,
} from "@/services/previous-comparable-sets";

export type ActiveWorkoutSaveState =
  | "retained_locally"
  | "saving"
  | "retrying"
  | "failed"
  | "acknowledged";

export type ActiveWorkoutQueueItem = {
  sessionExerciseId: string;
  exerciseName: string;
  order: number;
  status: SessionGuidanceProjection["exercises"][number]["status"];
  planned: number;
  total: number;
  extra: number;
  workoutOnly: number;
  performed: number;
  plannedPerformed: number;
  extraPerformed: number;
  workoutOnlyPerformed: number;
  pending: number;
  skipped: number;
  abandoned: number;
  legacyUnknown: number;
  completedWithoutResult: number;
  warmups: {
    total: number;
    pending: number;
    completed: number;
    skipped: number;
  };
  modification: SessionExerciseData["modificationType"];
  plannedExerciseName: string | null;
  group: {
    id: string;
    name: string;
  } | null;
  isCurrent: boolean;
  isNext: boolean;
};

export type ActiveWorkoutRecoveryItem = { label: string } & (
  | { kind: "failed_set"; clientKey: string; sessionExerciseId: string }
  | { kind: "failed_change"; clientKey: string }
  | { kind: "unreadable_recorded_work" | "occurrence_queue_error" }
  | { kind: "unresolved_exercise_skip"; sessionExerciseId: string }
);

export type ActiveWorkoutComparableUnavailableReason =
  | PreviousSetComparisonReason
  | "no_current_working_set";

export type ActiveWorkoutInputDefaults = {
  metricType: PerformedMetricType;
  load: SetStartingLoadPreview;
  reps: number | null;
  distanceKm: number | null;
  durationSeconds: number | null;
  note: string;
};

export type ActiveWorkoutViewModel = {
  displayMode: "action" | "rest" | "finish";
  currentAction: {
    action: SessionGuidanceFocusAction;
    label: string;
    occurrenceId: string | null;
    sessionExerciseId: string | null;
    exerciseName: string | null;
    setLabel: string | null;
    target: SessionGuidanceAction["planned"] | null;
    inputDefaults: ActiveWorkoutInputDefaults | null;
    blockingReason: string | null;
  } | null;
  previousComparable: {
    state: "available" | "temporarily_unavailable" | "unavailable";
    sessionExerciseId: string | null;
    set: PreviousComparableSetEvidence | null;
    source: Extract<
      PreviousComparableSetResult,
      { status: "available" }
    >["source"] | null;
    reason: ActiveWorkoutComparableUnavailableReason | null;
  };
  progress: SessionGuidanceProjection["totals"];
  rest: {
    phase: "running" | "ready" | "skipped";
    remainingSeconds: number | null;
    totalSeconds: number;
    destinationLabel: string | null;
  } | null;
  queue: ActiveWorkoutQueueItem[];
  saveState: {
    state: ActiveWorkoutSaveState;
    occurrenceId: string | null;
    sessionExerciseId: string;
  } | null;
  equipmentAttention: Array<{
    placement: "current" | "upcoming";
    sessionExerciseId: string | null;
    cue: EquipmentPreparationCue;
  }>;
  recovery: ActiveWorkoutRecoveryItem[];
  completion: {
    ready: boolean;
    blocked: boolean;
    blocker: string | null;
    pendingActions: number;
    evidenceLimited: boolean;
  };
};

export type ActiveWorkoutViewModelInput = {
  guidance: SessionGuidanceProjection;
  exercises: SessionExerciseData[];
  occurrences: SessionOccurrenceData[] | ReturnType<typeof indexExerciseOccurrences>;
  unit: LoadUnit;
  loadEntryMeaningByExerciseId?: Record<string, SetLoadEntryMeaning | null>;
  comparisonUnavailableByExerciseId?: Record<string, boolean>;
  currentActionBlockingReason?: string | null;
  restRemainingSeconds?: number | null;
  finishBlocked?: boolean;
  completionBlocker?: string | null;
  unreadableRecordedWork?: boolean;
  occurrenceQueueError?: boolean;
  unresolvedExerciseSkip?: boolean;
  skipRecoveryExerciseId?: string | null;
  failedSetCopies?: ReadonlyArray<{
    clientKey: string;
    sessionExerciseId: string;
    exerciseName: string;
    setNo: number;
  }>;
  failedWorkoutChanges?: ReadonlyArray<{ clientKey: string; label: string; status: string }>;
};

function inputDefaults(
  action: SessionGuidanceFocusAction | null,
  exercise: SessionExerciseData | null,
  occurrence: SessionOccurrenceData | null,
  input: ActiveWorkoutViewModelInput,
): ActiveWorkoutInputDefaults | null {
  if (action?.kind !== "working_set" || exercise == null) return null;
  const metricType = resolveFutureSetWriterMetricType({
    metricType: exercise.metricType ?? "weight_reps",
    loadSemantics: exercise.loadSemantics,
  });
  return {
    metricType,
    load: resolveSetStartingLoad({
      exercise,
      setNumber: action.planned.setNumber,
      unit: input.unit,
      loadEntryMeaning:
        input.loadEntryMeaningByExerciseId?.[exercise.id] ?? null,
      occurrence,
      comparisonTemporarilyUnavailable:
        input.comparisonUnavailableByExerciseId?.[exercise.id] === true,
    }),
    reps: resolveSetStartingReps(exercise, action.planned.setNumber, metricType, occurrence),
    distanceKm: null,
    durationSeconds: null,
    note: "",
  };
}

function currentActionBlockingReason(
  action: SessionGuidanceFocusAction | null,
  exercises: SessionExerciseData[],
  input: ActiveWorkoutViewModelInput,
) {
  if (input.currentActionBlockingReason?.trim()) {
    return input.currentActionBlockingReason.trim();
  }
  if (input.unresolvedExerciseSkip) {
    return "Resolve the exercise skip before continuing.";
  }
  if (action?.kind !== "working_set") return null;
  const exactRetainedFailure = exercises.some((exercise) =>
    exercise.sets.some(
      (set) =>
        set.occurrenceId === action.occurrenceId && set.saveState === "failed",
    ),
  );
  return exactRetainedFailure
    ? "Retry or discard the unsaved copy of this set."
    : null;
}

function previousComparableProjection(
  action: SessionGuidanceFocusAction | null,
  exercise: SessionExerciseData | null,
  occurrence: SessionOccurrenceData | null,
  input: ActiveWorkoutViewModelInput,
): ActiveWorkoutViewModel["previousComparable"] {
  const sessionExerciseId = exercise?.id ?? null;
  if (action?.kind !== "working_set" || exercise == null) {
    return {
      state: "unavailable",
      sessionExerciseId,
      set: null,
      source: null,
      reason: "no_current_working_set",
    };
  }
  const comparison = resolvePreviousSetComparison({
    exercise,
    setNumber: action.planned.setNumber,
    unit: input.unit,
    loadEntryMeaning: input.loadEntryMeaningByExerciseId?.[exercise.id] ?? null,
    occurrence,
    comparisonTemporarilyUnavailable: input.comparisonUnavailableByExerciseId?.[exercise.id],
  });
  return {
    state: comparison.status === "loading" ? "temporarily_unavailable" : comparison.status,
    sessionExerciseId,
    set: comparison.set,
    source: comparison.source,
    reason: comparison.reason,
  };
}

function actionOccurrenceId(action: SessionGuidanceFocusAction | null) {
  if (!action) return null;
  return action.kind === "rest"
    ? action.source?.occurrenceId ?? null
    : action.occurrenceId;
}

function actionSessionExerciseId(action: SessionGuidanceFocusAction | null) {
  if (!action) return null;
  if (action.kind === "working_set") return action.sessionExerciseId;
  if (action.kind === "exercise_warmup") return action.sessionExerciseId;
  if (action.kind === "rest") {
    return action.destination?.sessionExerciseId ??
      action.source?.sessionExerciseId ??
      null;
  }
  return null;
}

function saveStatePriority(state: ActiveWorkoutSaveState) {
  const priorities: Record<ActiveWorkoutSaveState, number> = {
    failed: 5,
    retrying: 4,
    saving: 3,
    retained_locally: 2,
    acknowledged: 1,
  };
  return priorities[state];
}

function projectSaveState(
  exercises: SessionExerciseData[],
  currentOccurrenceId: string | null,
) {
  const candidates = exercises.flatMap((exercise) =>
    exercise.sets.flatMap((set) => {
      const state: ActiveWorkoutSaveState | null =
        set.saveState === "failed"
          ? "failed"
          : set.saveState === "retrying"
            ? "retrying"
            : set.saveState === "saving"
              ? "saving"
              : set.saveState === "pending"
                ? "retained_locally"
                : set.saveState === "saved"
                  ? "acknowledged"
                  : null;
      return state == null
        ? []
        : [{
            state,
            occurrenceId: set.occurrenceId ?? null,
            sessionExerciseId: exercise.id,
          }];
    }),
  );
  return candidates.sort((left, right) => {
    const leftCurrent = left.occurrenceId === currentOccurrenceId ? 1 : 0;
    const rightCurrent = right.occurrenceId === currentOccurrenceId ? 1 : 0;
    return rightCurrent - leftCurrent ||
      saveStatePriority(right.state) - saveStatePriority(left.state);
  })[0] ?? null;
}

function cueNeedsAttention(cue: EquipmentPreparationCue) {
  return cue.status === "pending_confirmation" ||
    cue.status === "choice_required" ||
    cue.status === "configuration_incomplete" ||
    cue.status === "unavailable" ||
    cue.status === "updating" ||
    (cue.status === "broad_only" && !cue.preciseClaimAllowed);
}

function equipmentCueChanged(
  current: EquipmentPreparationCue,
  upcoming: EquipmentPreparationCue,
) {
  if (current.status !== "selected" || upcoming.status !== "selected") {
    return false;
  }
  return current.equipmentLabel !== upcoming.equipmentLabel ||
    current.attachmentLabel !== upcoming.attachmentLabel;
}

// Use the frozen working-set sequence for queue order, but keep the original
// occurrence order and identities inside each card. Warm-ups never rank a lift.
export function indexExerciseOccurrences(occurrences: SessionOccurrenceData[]) {
  const index = new Map<string, {
    firstWorkingSequence: number;
    workingOccurrences: SessionOccurrenceData[];
    exerciseWarmups: SessionOccurrenceData[];
  }>();
  for (const occurrence of occurrences) {
    const { sessionExerciseId, kind } = occurrence;
    if (sessionExerciseId == null || kind === "day_warmup") continue;
    let rows = index.get(sessionExerciseId);
    if (!rows) {
      rows = {
        firstWorkingSequence: Number.POSITIVE_INFINITY,
        workingOccurrences: [],
        exerciseWarmups: [],
      };
      index.set(sessionExerciseId, rows);
    }
    if (kind === "working_set") {
      rows.firstWorkingSequence = Math.min(rows.firstWorkingSequence, occurrence.sequenceIdx);
      rows.workingOccurrences.push(occurrence);
    } else if (kind === "exercise_warmup") {
      rows.exerciseWarmups.push(occurrence);
    }
  }
  return { all: occurrences, byExercise: index };
}

// Re-evaluate order when the ledger or the local outbox changes. Eligibility
// must still see all exercises, including other members of a group.
export function nextExerciseActions(
  ledger: ReturnType<typeof indexExerciseOccurrences>,
  locallyRecordedOccurrenceIds: ReadonlySet<string>,
) {
  const actions = new Map<string, {
    pending: SessionOccurrenceData;
    loggable: SessionOccurrenceData | null;
    preparation: SessionOccurrenceData | null;
  }>();
  for (const [exerciseId, rows] of ledger.byExercise) {
    const pending = rows.workingOccurrences.find((row) =>
      row.outcome === "pending" && !locallyRecordedOccurrenceIds.has(row.id),
    );
    if (!pending) continue;
    actions.set(exerciseId, {
      pending,
      loggable: workingSetOccurrenceOrderIsEligible(
        pending, ledger.all, locallyRecordedOccurrenceIds,
      ) ? pending : null,
      preparation: rows.exerciseWarmups.find((row) =>
        row.outcome === "pending" && row.sequenceIdx < pending.sequenceIdx,
      ) ?? null,
    });
  }
  return actions;
}

export function projectActiveWorkoutViewModel(
  input: ActiveWorkoutViewModelInput,
): ActiveWorkoutViewModel {
  const ledger = Array.isArray(input.occurrences)
    ? indexExerciseOccurrences(input.occurrences)
    : input.occurrences;
  const current = input.guidance.currentAction;
  const currentOccurrenceId = actionOccurrenceId(current);
  const currentSessionExerciseId = actionSessionExerciseId(current);
  const currentExercise = currentSessionExerciseId == null
    ? null
    : input.exercises.find(
        (exercise) => exercise.id === currentSessionExerciseId,
      ) ?? null;
  const currentOccurrence = currentOccurrenceId == null
    ? null
    : ledger.all.find(
        (occurrence) => occurrence.id === currentOccurrenceId,
      ) ?? null;
  const nextSessionExerciseId = actionSessionExerciseId(
    input.guidance.nextAction,
  );
  const groupByExerciseId = new Map(
    input.guidance.groups.flatMap((group) =>
      group.members.map((member) => [
        member.sessionExerciseId,
        { id: group.groupId, name: group.name },
      ] as const),
    ),
  );
  const progressByExerciseId = new Map(
    input.guidance.exercises.map((progress) => [
      progress.sessionExerciseId,
      progress,
    ]),
  );
  const queue = [...input.exercises]
    .sort((left, right) => {
      const leftOrder = ledger.byExercise.get(left.id)?.firstWorkingSequence ?? Number.POSITIVE_INFINITY;
      const rightOrder = ledger.byExercise.get(right.id)?.firstWorkingSequence ?? Number.POSITIVE_INFINITY;
      if (leftOrder !== rightOrder) return leftOrder - rightOrder;
      return left.orderIdx - right.orderIdx;
    })
    .map((exercise, index): ActiveWorkoutQueueItem => {
      const progress = progressByExerciseId.get(exercise.id);
      const warmups = ledger.byExercise.get(exercise.id)?.exerciseWarmups ?? [];
      return {
        sessionExerciseId: exercise.id,
        exerciseName: exercise.name,
        order: index + 1,
        status: progress?.status ?? "not_started",
        planned: progress?.planned ?? 0,
        total: progress?.total ?? 0,
        extra: progress?.extra ?? 0,
        workoutOnly: progress?.workoutOnly ?? 0,
        performed: progress?.performed ?? 0,
        plannedPerformed: progress?.plannedPerformed ?? 0,
        extraPerformed: progress?.extraPerformed ?? 0,
        workoutOnlyPerformed: progress?.workoutOnlyPerformed ?? 0,
        pending: progress?.pending ?? 0,
        skipped: progress?.skipped ?? 0,
        abandoned: progress?.abandoned ?? 0,
        legacyUnknown: progress?.legacyUnknown ?? 0,
        completedWithoutResult: progress?.completedWithoutResult ?? 0,
        warmups: {
          total: warmups.length,
          pending: warmups.filter(
            (occurrence) => occurrence.outcome === "pending",
          ).length,
          completed: warmups.filter(
            (occurrence) => occurrence.outcome === "completed",
          ).length,
          skipped: warmups.filter(
            (occurrence) => occurrence.outcome === "skipped",
          ).length,
        },
        modification: exercise.modificationType,
        plannedExerciseName: exercise.plannedExerciseName,
        group: groupByExerciseId.get(exercise.id) ?? null,
        isCurrent:
          current?.kind !== "rest" && exercise.id === currentSessionExerciseId,
        isNext: exercise.id === nextSessionExerciseId,
      };
    });
  // A failed command can outlive the exercise it was recorded against. Use
  // the scoped device copies when available, even if a row cannot be projected.
  const failedSets = input.failedSetCopies ?? input.exercises.flatMap((exercise) =>
    exercise.sets.flatMap((set) => set.saveState === "failed" && set.clientKey
      ? [{ clientKey: set.clientKey, sessionExerciseId: exercise.id, exerciseName: exercise.name, setNo: set.setNo }]
      : []),
  );
  const recovery: ActiveWorkoutRecoveryItem[] = failedSets.map((set) => ({
    kind: "failed_set",
    sessionExerciseId: set.sessionExerciseId,
    clientKey: set.clientKey,
    label: `${set.exerciseName} · Set ${set.setNo} failed to save`,
  }));
  for (const change of input.failedWorkoutChanges ?? []) {
    if (change.status !== "needs_attention") continue;
    recovery.push({
      kind: "failed_change",
      clientKey: change.clientKey,
      label: `${change.label} failed to save`,
    });
  }
  if (input.unreadableRecordedWork) {
    recovery.push({
      kind: "unreadable_recorded_work",
      label: "Recorded sets on this device need review",
    });
  }
  if (input.occurrenceQueueError) {
    recovery.push({
      kind: "occurrence_queue_error",
      label: "Workout changes on this device need review",
    });
  }
  if (input.unresolvedExerciseSkip && input.skipRecoveryExerciseId) {
    recovery.push({
      kind: "unresolved_exercise_skip",
      sessionExerciseId: input.skipRecoveryExerciseId,
      label: "Resolve the exercise skip before continuing",
    });
  }

  const previousComparable = previousComparableProjection(
    current,
    currentExercise,
    currentOccurrence,
    input,
  );
  const rest = current?.kind === "rest"
    ? {
        phase: current.phase,
        remainingSeconds: input.restRemainingSeconds ?? null,
        totalSeconds: current.totalSec,
        destinationLabel: current.destination
          ? formatSessionGuidanceAction(current.destination)
          : null,
      }
    : null;
  const equipmentAttention = [
    {
      placement: "current" as const,
      sessionExerciseId: currentSessionExerciseId,
      cue: input.guidance.currentEquipment,
    },
    {
      placement: "upcoming" as const,
      sessionExerciseId: nextSessionExerciseId,
      cue: input.guidance.upcomingEquipment,
    },
  ].filter(({ placement, sessionExerciseId, cue }, index, entries) =>
    (
      cueNeedsAttention(cue) ||
      (placement === "upcoming" && equipmentCueChanged(
        input.guidance.currentEquipment,
        cue,
      ))
    ) &&
    entries.findIndex(
      (candidate) =>
        candidate.sessionExerciseId === sessionExerciseId &&
        candidate.cue.exerciseName === cue.exerciseName &&
        candidate.cue.status === cue.status &&
        candidate.cue.equipmentLabel === cue.equipmentLabel &&
        candidate.cue.attachmentLabel === cue.attachmentLabel &&
        candidate.cue.message === cue.message,
    ) === index,
  );
  const finishBlocked = input.finishBlocked === true;

  return {
    displayMode: rest
      ? "rest"
      : current == null
        ? "finish"
        : "action",
    currentAction: current == null
      ? null
      : {
          action: current,
          label: formatSessionGuidanceAction(current),
          occurrenceId: currentOccurrenceId,
          sessionExerciseId: currentSessionExerciseId,
          exerciseName:
            current?.kind === "working_set"
              ? current.actualExerciseName
              : currentExercise?.name ?? null,
          setLabel:
            current?.kind === "working_set"
              ? current.position.label
              : null,
          target: current?.kind === "working_set" ? current.planned : null,
          inputDefaults: inputDefaults(
            current,
            currentExercise,
            currentOccurrence,
            input,
          ),
          blockingReason: currentActionBlockingReason(
            current,
            input.exercises,
            input,
          ),
        },
    previousComparable,
    progress: input.guidance.totals,
    rest,
    queue,
    saveState: projectSaveState(
      input.exercises,
      currentOccurrenceId,
    ),
    equipmentAttention,
    recovery,
    completion: {
      ready:
        input.guidance.completion.state === "ready_to_finish" &&
        !finishBlocked,
      blocked: finishBlocked,
      blocker: finishBlocked
        ? input.completionBlocker ?? "Recorded work needs review"
        : null,
      pendingActions: input.guidance.completion.pendingActions,
      evidenceLimited: input.guidance.completion.evidenceLimited,
    },
  };
}
