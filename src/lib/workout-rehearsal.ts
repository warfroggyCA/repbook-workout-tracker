import type {
  SessionEquipmentSetup,
  SessionExerciseData,
  SessionOccurrenceData,
} from "@/components/session/types";
import type { SessionGuidanceProjection } from "@/lib/session-guidance";

export type WorkoutRehearsalIntent = {
  priority: "must" | "should" | "could";
  minimumSets: number;
  protectedOrder: boolean;
  omissionPolicy: "never" | "if_minimum_met" | "allowed";
  anchor: boolean;
};

export type WorkoutRehearsalInput = {
  exercises: readonly SessionExerciseData[];
  occurrences: readonly SessionOccurrenceData[];
  guidance: SessionGuidanceProjection;
  equipmentSetups: Readonly<Record<string, SessionEquipmentSetup>>;
  equipmentItemBySessionExerciseId?: Readonly<Record<string, string>>;
  /** Intent, restrictions and busy choices all refer to session exercise IDs. */
  intents: Readonly<Record<string, WorkoutRehearsalIntent>>;
  holdExerciseIds: readonly string[];
  /** Zero means no current rest. Unknown remaining time is not zero. */
  restRemainingSec: number | null;
  pendingSave: boolean;
  failedSave: boolean;
  minutes: number;
  busyExerciseIds: readonly string[];
};

export type WorkoutRehearsalStep = {
  occurrenceId: string;
  sessionExerciseId: string | null;
  kind: SessionOccurrenceData["kind"];
  label: string;
  groupId: string | null;
  round: number | null;
  sequenceIdx: number;
};

export type WorkoutRehearsalPlan = {
  steps: WorkoutRehearsalStep[];
  sets: number;
  warmups: number;
  minSeconds: number | null;
  maxSeconds: number | null;
  activeRestSeconds: number | null;
  plannedRestSeconds: number;
  transitionSeconds: number;
};

export type WorkoutRehearsalDiagnosticCode =
  | "invalid_budget" | "save_failed" | "save_pending" | "hold" | "busy"
  | "equipment_unavailable" | "equipment_unknown" | "incomplete_evidence"
  | "timing_unknown" | "missing_intent" | "minimum_unreachable" | "protected_work";

export type WorkoutRehearsalDiagnostic = {
  code: WorkoutRehearsalDiagnosticCode;
  message: string;
  sessionExerciseId: string | null;
};

export type WorkoutRehearsalResult = {
  status: "fits" | "shorter" | "no_fit" | "remaining_only" | "blocked" | "complete" | "invalid";
  remaining: WorkoutRehearsalPlan;
  option: WorkoutRehearsalPlan | null;
  throughBudget: WorkoutRehearsalPlan | null;
  omitted: WorkoutRehearsalStep[];
  diagnostics: WorkoutRehearsalDiagnostic[];
};

export const WORKOUT_REHEARSAL_TIMING_NOTE =
  "Allow about 45 seconds for each set or exercise warm-up, with extra time for slower sets. " +
  "Timed sets count both sides. Allow five minutes for any remaining general warm-up and two minutes between exercises or groups. " +
  "Rest is included. Waiting for equipment is outside the estimate.";

type EquipmentInput = Pick<WorkoutRehearsalInput,
  "exercises" | "occurrences" | "equipmentSetups" | "equipmentItemBySessionExerciseId"
>;

export function workoutRehearsalEquipment(input: EquipmentInput) {
  const pending = new Set(input.occurrences
    .filter((row) => row.outcome === "pending")
    .map((row) => row.sessionExerciseId));
  const options = new Map<string, {
    id: string;
    label: string;
    scope: "station" | "exercise";
    sessionExerciseIds: string[];
  }>();
  for (const exercise of input.exercises) {
    if (!pending.has(exercise.id)) continue;
    const setup = input.equipmentSetups[exercise.id];
    const item = input.equipmentItemBySessionExerciseId?.[exercise.id];
    const station = setup?.currentEquipmentLabel;
    if (!station && !item && exercise.loadType === "bodyweight") continue;
    const id = item ? "item:" + item : "slot:" + exercise.id;
    const shared = options.get(id);
    if (shared) {
      shared.sessionExerciseIds.push(exercise.id);
      shared.label += ", " + exercise.name;
    } else {
      const label = station ? station + " · " + exercise.name : exercise.name;
      options.set(id, { id, label, scope: item ? "station" : "exercise", sessionExerciseIds: [exercise.id] });
    }
  }
  const labels = new Set<string>();
  return [...options.values()].map((option, index) => {
    if (labels.has(option.label)) return { ...option, label: option.label + " (" + (index + 1) + ")" };
    labels.add(option.label);
    return option;
  });
}

// This in-memory comparison excludes typed notes, the ticking countdown and
// choices made inside the preview. A new rest generation is owned by the runner.
export function workoutRehearsalEvidenceKey(
  input: Omit<WorkoutRehearsalInput, "minutes" | "busyExerciseIds" | "restRemainingSec">,
) {
  return JSON.stringify([
    input.pendingSave, input.failedSave, input.holdExerciseIds,
    input.occurrences.map((row) => [
      row.id, row.sessionExerciseId, row.kind, row.sequenceIdx, row.kindOrdinal,
      row.origin, row.outcome, row.revision, row.completedSetId, row.plannedRestSec,
      row.groupSnapshotId, row.groupRound, row.groupMemberOrderIdx,
    ]),
    input.exercises.map((exercise) => {
      const setup = input.equipmentSetups[exercise.id];
      return [
        exercise.id, exercise.exerciseId, exercise.sourceSlotLineageId, exercise.modificationType,
        exercise.targetSets, exercise.metricType, exercise.timedPrescription,
        exercise.cautionBodyParts.length, input.intents[exercise.id],
        setup?.currentSnapshotId, setup?.currentSelectionAvailable, setup?.decisionState, setup?.status,
        setup?.selectionRequired, input.equipmentItemBySessionExerciseId?.[exercise.id],
        exercise.sets.map((set) => [
          set.id, set.occurrenceId, set.saveState, set.correctionCount,
          !!set.pain, !!set.limitationCause, !!set.techniqueIssue,
        ]),
      ];
    }),
    input.guidance.actions.map((action) => [
      action.occurrenceId, action.truth, action.role, action.group?.memberCount,
    ]),
  ]);
}

type Step = WorkoutRehearsalStep & {
  unit: string | null;
  variableSeconds: number;
  timedMin: number;
  timedMax: number;
  rest: number | null;
  unknown: boolean;
};

function publicStep(step: Step): WorkoutRehearsalStep {
  const { occurrenceId, sessionExerciseId, kind, label, groupId, round, sequenceIdx } = step;
  return { occurrenceId, sessionExerciseId, kind, label, groupId, round, sequenceIdx };
}

const nonnegative = (value: number | null): value is number =>
  value != null && Number.isSafeInteger(value) && value >= 0;

// Same planned-work basis as session-compiler and program-preflight. Widen
// variable set handling only. Never scale or shorten prescribed rest.
function estimate(steps: Step[], activeRestSeconds: number | null): WorkoutRehearsalPlan {
  let variable = 0;
  let timedMin = 0;
  let timedMax = 0;
  let transitionSeconds = 0;
  let plannedRestSeconds = 0;
  let sets = 0;
  let generalWarmup = 0;
  let previousUnit: string | null = null;
  let unknown = activeRestSeconds == null;
  for (const [index, step] of steps.entries()) {
    if (step.kind === "day_warmup") generalWarmup = 300;
    if (step.kind === "working_set") sets++;
    if (step.unit && previousUnit && previousUnit !== step.unit) transitionSeconds += 120;
    if (step.unit) previousUnit = step.unit;
    if (step.unknown) unknown = true;
    variable += step.variableSeconds;
    timedMin += step.timedMin;
    timedMax += step.timedMax;
    if (index + 1 < steps.length) {
      if (step.rest == null) unknown = true;
      else plannedRestSeconds += step.rest;
    }
  }
  const fixed = (activeRestSeconds ?? 0) + plannedRestSeconds + transitionSeconds + generalWarmup;
  return {
    steps: steps.map(publicStep),
    sets,
    warmups: steps.length - sets,
    activeRestSeconds,
    plannedRestSeconds,
    transitionSeconds,
    minSeconds: unknown ? null : fixed + timedMin + Math.floor(variable * 0.85),
    maxSeconds: unknown ? null : fixed + timedMax + Math.ceil(variable * 1.25),
  };
}

function stepTiming(exercise?: SessionExerciseData) {
  const ordinary = { variableSeconds: 45, timedMin: 0, timedMax: 0, unknown: false };
  if (exercise?.metricType === "weight_duration_per_side") {
    const timed = exercise.timedPrescription;
    if (timed?.version === 1 && timed.metricType === exercise.metricType &&
        nonnegative(timed.minSeconds) && timed.minSeconds > 0 &&
        nonnegative(timed.maxSeconds) && timed.maxSeconds >= timed.minSeconds &&
        timed.maxSeconds <= 3600) {
      return { variableSeconds: 0, timedMin: timed.minSeconds * 2, timedMax: timed.maxSeconds * 2, unknown: false };
    }
  } else if (exercise && !exercise.timedPrescription &&
      (exercise.metricType === "weight_reps" || exercise.metricType === "reps" ||
        exercise.metricType === "assisted_reps")) {
    return ordinary;
  }
  return { ...ordinary, unknown: true };
}

function validIntent(intent: WorkoutRehearsalIntent | undefined): intent is WorkoutRehearsalIntent {
  return !!intent && ["must", "should", "could"].includes(intent.priority) &&
    ["never", "if_minimum_met", "allowed"].includes(intent.omissionPolicy) &&
    typeof intent.anchor === "boolean" && typeof intent.protectedOrder === "boolean" &&
    Number.isSafeInteger(intent.minimumSets) && intent.minimumSets > 0;
}

function roundKey(row: Pick<WorkoutRehearsalStep, "groupId" | "round" | "occurrenceId">) {
  return row.groupId ? "round:" + row.groupId + ":" + row.round : "set:" + row.occurrenceId;
}

export function rehearseWorkout(input: WorkoutRehearsalInput): WorkoutRehearsalResult {
  const diagnostics: WorkoutRehearsalDiagnostic[] = [];
  const warn = (code: WorkoutRehearsalDiagnosticCode, message: string, sessionExerciseId: string | null = null) => {
    diagnostics.push({ code, message, sessionExerciseId });
  };
  const actions = new Map(input.guidance.actions.map((action) => [action.occurrenceId, action]));
  const exercises = new Map(input.exercises.map((exercise) => [exercise.id, exercise]));
  const retained = new Set<string>();
  let saveFailed = input.failedSave;
  let savePending = input.pendingSave;
  for (const exercise of input.exercises) {
    for (const set of exercise.sets) {
      if (!set.saveState || set.saveState === "saved") continue;
      if (set.saveState === "failed") saveFailed = true;
      else savePending = true;
      if (set.occurrenceId) retained.add(set.occurrenceId);
    }
  }

  const ordered = [...input.occurrences].sort((a, b) => a.sequenceIdx - b.sequenceIdx);
  const steps: Step[] = [];
  const quantity = new Map<string, number>();
  const seen = new Set<string>();
  const performed = new Set<string>();
  let incomplete = actions.size !== input.guidance.actions.length ||
    exercises.size !== input.exercises.length ||
    actions.size !== ordered.filter((row) => row.kind === "working_set").length;
  let missingIntent = false;
  const groupByExercise = new Map<string, string>();
  const roundMembers = new Map<string, { expected: number; members: Set<string> }>();
  for (const action of actions.values()) {
    const group = action.group;
    if (!group) continue;
    groupByExercise.set(action.sessionExerciseId, group.id);
    const key = group.id + ":" + group.round;
    const round = roundMembers.get(key) ?? { expected: group.memberCount, members: new Set<string>() };
    if (!group.id || !nonnegative(group.round) || group.round < 1 || group.memberCount < 2 ||
        group.memberCount !== round.expected || group.member !== round.members.size + 1 ||
        round.members.has(action.sessionExerciseId)) incomplete = true;
    round.members.add(action.sessionExerciseId);
    roundMembers.set(key, round);
  }
  if ([...roundMembers.values()].some((group) => group.members.size !== group.expected)) incomplete = true;

  for (const [index, row] of ordered.entries()) {
    if (!row.id || seen.has(row.id) || !nonnegative(row.sequenceIdx) || !nonnegative(row.kindOrdinal) ||
        ordered[index - 1]?.sequenceIdx === row.sequenceIdx) incomplete = true;
    seen.add(row.id);
    const id = row.sessionExerciseId;
    const exercise = id ? exercises.get(id) : undefined;
    const action = actions.get(row.id);
    if (row.kind !== "day_warmup" && !exercise) incomplete = true;
    if (row.kind === "working_set") {
      if (!action || action.sessionExerciseId !== id || action.sequenceIdx !== row.sequenceIdx ||
          action.actualExerciseId !== exercise?.exerciseId ||
          action.truth !== (row.outcome === "completed" ? "performed" : row.outcome) ||
          (action.group?.id ?? null) !== row.groupSnapshotId ||
          (action.group?.round ?? null) !== row.groupRound) incomplete = true;
      if (row.outcome === "completed") {
        if (!row.completedSetId || performed.has(row.completedSetId) ||
            !exercise?.sets.some((set) => set.id === row.completedSetId &&
              (set.saveState == null || set.saveState === "saved"))) incomplete = true;
        if (row.completedSetId) performed.add(row.completedSetId);
      }
      // Only performed or still-pending planned sets count towards a minimum.
      if (id && action?.role === "planned" &&
          action.plannedExerciseId === exercise?.exerciseId) {
        const counts = action.truth === "performed" || action.truth === "pending";
        quantity.set(id, (quantity.get(id) ?? 0) + (counts ? 1 : 0));
      }
    }
    if (row.outcome !== "pending" || retained.has(row.id)) continue;
    if (row.kind === "working_set" &&
        (action?.role !== "planned" || action.plannedExerciseId !== exercise?.exerciseId ||
          exercise?.modificationType !== "as_planned" ||
          !id || !validIntent(input.intents[id]))) missingIntent = true;
    const position = action?.position.label ?? "Set " + (row.kindOrdinal + 1);
    const round = row.groupRound == null ? "" : "Round " + row.groupRound + " · ";
    const label = row.kind === "day_warmup"
      ? "General warm-up " + (row.kindOrdinal + 1)
      : (exercise?.name ?? "Exercise") + " · " + (row.kind === "exercise_warmup"
        ? "Warm-up " + (row.kindOrdinal + 1)
        : round + position);
    const groupId = row.groupSnapshotId;
    const unitGroup = groupId ?? (row.kind === "exercise_warmup" && id ? groupByExercise.get(id) : null);
    const rest = row.plannedRestSec == null && row.kind !== "working_set" ? 0 : row.plannedRestSec;
    steps.push({
      occurrenceId: row.id, sessionExerciseId: id, kind: row.kind, label,
      groupId, round: row.groupRound, sequenceIdx: row.sequenceIdx,
      unit: unitGroup ? "group:" + unitGroup : id ? "exercise:" + id : null,
      rest: nonnegative(rest) ? rest : null,
      ...(row.kind === "working_set" ? stepTiming(exercise) : {
        variableSeconds: row.kind === "exercise_warmup" ? 45 : 0,
        timedMin: 0, timedMax: 0, unknown: false,
      }),
    });
  }

  const rest = nonnegative(input.restRemainingSec) ? input.restRemainingSec : null;
  const remaining = estimate(steps, rest);
  const result = (status: WorkoutRehearsalResult["status"]): WorkoutRehearsalResult => ({
    status, remaining, diagnostics, option: null, throughBudget: null, omitted: [],
  });
  if (!Number.isInteger(input.minutes) || input.minutes < 5 || input.minutes > 600) {
    warn("invalid_budget", "Enter a whole number of minutes from 5 to 600.");
    return result("invalid");
  }
  if (saveFailed || savePending) {
    if (saveFailed) warn("save_failed", "A change didn’t save. Check it in the workout before trying again.");
    else warn("save_pending", "Waiting for changes to save. This preview will update automatically.");
    return result("blocked");
  }
  if (incomplete) {
    warn("incomplete_evidence", "Some workout steps don’t match the saved results. Check the workout before planning a shorter option.");
    return result("remaining_only");
  }
  if (!steps.length) return result("complete");

  const active = new Set(steps.map((step) => step.sessionExerciseId));
  const busy = new Set(input.busyExerciseIds);
  for (const choice of workoutRehearsalEquipment(input)) {
    if (choice.sessionExerciseIds.some((id) => busy.has(id))) {
      for (const id of choice.sessionExerciseIds) busy.add(id);
    }
  }
  const held = new Set(input.holdExerciseIds);
  let equipmentUnknown = false;
  for (const exercise of input.exercises) {
    const id = exercise.id;
    const intent = input.intents[id];
    if (validIntent(intent) && quantity.has(id) && quantity.get(id)! < intent.minimumSets) {
      warn("minimum_unreachable", "Too few sets remain to reach the minimum for " + exercise.name + ".", id);
      return result("no_fit");
    }
    if (!active.has(id)) continue;
    if (held.has(id) || exercise.cautionBodyParts.length ||
        exercise.sets.some((set) => set.pain || set.limitationCause || set.techniqueIssue)) {
      warn("hold", "Check the limitation for " + exercise.name + " in your workout before planning a shorter option.", id);
      return result("blocked");
    }
    const setup = input.equipmentSetups[id];
    if (setup?.decisionState === "unavailable" || setup?.decisionState === "incompatible" ||
        setup?.status === "unavailable") {
      warn("equipment_unavailable", "The equipment for " + exercise.name + " is unavailable or incompatible.", id);
      return result("no_fit");
    }
    if (busy.has(id)) {
      warn("busy", "The equipment for " + exercise.name + " is busy. There’s no confirmed alternative or wait time.", id);
      return result("no_fit");
    }
    if (exercise.loadType !== "bodyweight" &&
        (!setup || setup.decisionState !== "ready" || !setup.currentSelectionAvailable)) equipmentUnknown = true;
  }
  if (equipmentUnknown) warn("equipment_unknown", "Some equipment hasn’t been confirmed. The estimate assumes it’s available.");
  if (remaining.maxSeconds == null) {
    warn("timing_unknown", "A set duration or rest time is missing. A reliable time estimate isn’t available.");
    return result("remaining_only");
  }

  const budget = input.minutes * 60;
  if (missingIntent) {
    warn("missing_intent", "The plan doesn’t say which remaining sets can be left out. This shows how far the time may take you in order.");
    // Preparation for the second movement can sit between members of a round.
    const roundEnd = new Map<string, number>();
    steps.forEach((step, index) => {
      if (step.groupId) roundEnd.set(roundKey(step), index);
    });
    let through = 0;
    let throughBudget = estimate([], rest);
    for (let index = 0; index < steps.length; index++) {
      const step = steps[index];
      if (step.groupId) through = Math.max(through, roundEnd.get(roundKey(step))!);
      if (index < through) continue;
      const prefix = estimate(steps.slice(0, index + 1), rest);
      if (prefix.maxSeconds == null || prefix.maxSeconds > budget) break;
      throughBudget = prefix;
    }
    return { ...result("remaining_only"), throughBudget };
  }
  if (remaining.maxSeconds <= budget) return result("fits");

  // Reduce whole, untouched rounds only. A mixed group's highest priority
  // determines when it can be considered. Ties leave earlier steps intact.
  const bundles = new Map<string, Step[]>();
  for (const step of steps) {
    if (step.kind !== "working_set") continue;
    const key = roundKey(step);
    const bundle = bundles.get(key) ?? [];
    bundle.push(step);
    bundles.set(key, bundle);
  }
  const rank = (bundle: Step[]) => bundle.some((step) =>
    input.intents[step.sessionExerciseId!].priority === "should") ? 1 : 0;
  const candidates = [...bundles.values()].sort((a, b) =>
    rank(a) - rank(b) || b[0].sequenceIdx - a[0].sequenceIdx);
  const omitted = new Set<string>();
  for (const bundle of candidates) {
    const ids = new Set(bundle.map((step) => step.sessionExerciseId!));
    if (ids.size !== bundle.length) continue;
    if (!bundle.every((step) => {
      const id = step.sessionExerciseId!;
      const intent = input.intents[id];
      if (step.groupId && actions.get(step.occurrenceId)?.group?.memberCount !== bundle.length) return false;
      return intent.priority !== "must" && !intent.protectedOrder && !intent.anchor &&
        intent.omissionPolicy !== "never" && (quantity.get(id) ?? 0) > intent.minimumSets;
    })) continue;
    for (const step of bundle) {
      omitted.add(step.occurrenceId);
      quantity.set(step.sessionExerciseId!, quantity.get(step.sessionExerciseId!)! - 1);
    }
    const kept = steps.filter((step) => !omitted.has(step.occurrenceId));
    const option = estimate(kept, rest);
    if (option.sets > 0 && option.maxSeconds != null && option.maxSeconds <= budget) {
      return {
        ...result("shorter"), option,
        omitted: remaining.steps.filter((step) => omitted.has(step.occurrenceId)),
      };
    }
  }
  warn("protected_work", "The time available is too short to keep the required work.");
  return result("no_fit");
}
