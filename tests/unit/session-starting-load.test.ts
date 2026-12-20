import { describe, expect, it } from "vitest";
import type { SessionEquipmentSetup, SessionExerciseData } from "@/components/session/types";
import { mergeSessionOutboxSets, pendingEquipmentComparison } from "@/lib/session-runner";
import { resolveSetStartingLoad } from "@/lib/set-starting-load";
import { ADDED_WORKOUT_SET_NOTE } from "@/lib/session-occurrences";
import type { WorkoutSetLoadEntryMeaning, WorkoutSetOutboxEntry } from "@/lib/workout-set-outbox";
import { SET_ROW_STATE_FIXTURES } from "../fixtures/active-workout-north-star";

const { exercise, occurrences } = SET_ROW_STATE_FIXTURES.saved.input;
const first = {
  ...exercise.sets[0]!,
  weight: 150,
  equipmentSnapshotId: "setup-a",
  loadEntryMeaning: "total_system",
};
const queued = {
  ...SET_ROW_STATE_FIXTURES.retained_locally.input.outboxEntries![0]!,
  equipmentSnapshotId: first.equipmentSnapshotId,
  weight: 150,
} as WorkoutSetOutboxEntry;
const setup: SessionEquipmentSetup = {
  sourceExerciseId: exercise.exerciseId,
  sourceTargetLoad: exercise.targetLoad,
  sourceTargetLoadUnit: exercise.targetLoadUnit,
  status: "available",
  exact: true,
  selectionRequired: false,
  currentSnapshotId: first.equipmentSnapshotId,
  currentSelectionAvailable: true,
  currentAttachmentLabel: null,
  currentEquipmentLabel: null,
  currentGuidance: null,
  currentGuidanceByLoadEntryMeaning: {},
  decisionState: "ready",
  loadEntryMeaning: "total_system",
  loadEntryMeaningChoices: [],
  options: [],
};

function next(input: {
  setup?: SessionEquipmentSetup | null;
  waiting?: boolean;
  meaning?: WorkoutSetLoadEntryMeaning;
  entries?: WorkoutSetOutboxEntry[];
  sets?: SessionExerciseData["sets"];
} = {}) {
  const selected = input.setup === undefined ? setup : input.setup;
  return mergeSessionOutboxSets(
    [{ ...exercise, sets: input.sets ?? [first] }],
    input.entries ?? [],
    {},
    {
      equipmentSetups: selected ? { [exercise.id]: selected } : {},
      loadMeanings: { [exercise.id]: input.meaning ?? "total_system" },
      comparisonUnavailable: { [exercise.id]: input.waiting ?? false },
    },
  )[0]!;
}

function suggestion(current: SessionExerciseData) {
  return resolveSetStartingLoad({
    exercise: current, setNumber: 2, unit: "lb", loadEntryMeaning: "total_system",
  });
}

describe("equipment comparison after a server refresh", () => {
  const row = {
    ...SET_ROW_STATE_FIXTURES.planned.input.occurrences[0]!,
    revision: 1,
  };
  const server = {
    sessionExerciseId: exercise.id,
    serverSnapshotId: "setup-a",
    serverOccurrences: [row],
  };
  const selected = (snapshotId: string | null, revision: number) => ({
    snapshotId, occurrenceStates: [{ id: row.id, outcome: "pending", revision }],
  });
  const b = selected("setup-b", 2);
  const c = selected("setup-c", 3);

  it("accepts the expected snapshot or a later server selection, including clear", () => {
    const pending = pendingEquipmentComparison({ ...server, received: b });
    expect(pending).toEqual(b);
    expect(pendingEquipmentComparison({ ...server, pending })).toBe(pending);
    expect(pendingEquipmentComparison({
      ...server, pending, serverSnapshotId: b.snapshotId, serverOccurrences: [{ ...row, revision: 2 }],
    })).toBeUndefined();
    for (const serverSnapshotId of [c.snapshotId, null]) {
      const refresh = { ...server, serverSnapshotId, serverOccurrences: [{ ...row, revision: 3 }] };
      expect(pendingEquipmentComparison({ ...refresh, pending })).toBeUndefined();
      expect(pendingEquipmentComparison({ ...refresh, received: b })).toBeUndefined();
    }
  });

  it("ignores delayed B while waiting for C and never reopens B after C arrives", () => {
    const pending = pendingEquipmentComparison({ ...server, pending: b, received: c });
    expect(pending).toEqual(c);
    expect(pendingEquipmentComparison({ ...server, pending, received: b })).toBe(pending);
    expect(pendingEquipmentComparison({
      ...server, serverSnapshotId: b.snapshotId, serverOccurrences: [{ ...row, revision: 2 }],
      pending, received: b,
    })).toBe(pending);
    expect(pendingEquipmentComparison({
      ...server, serverSnapshotId: c.snapshotId, serverOccurrences: [{ ...row, revision: 3 }],
      pending, received: b,
    })).toBeUndefined();
  });

  it("requires strictly newer revisions for every pending row of that exercise", () => {
    const later = { ...row, revision: 3 };
    const second = { ...later, id: "another-occurrence" };
    const pending = { ...b, occurrenceStates: [
      ...b.occurrenceStates, { id: second.id, revision: 2, outcome: "pending" },
    ] };
    for (const serverOccurrences of [
      [], [later], [later, { ...second, revision: 2 }],
      [later, { ...second, sessionExerciseId: "other-slot" }],
      [later, { ...second, revision: NaN }], [later, second, second],
    ]) {
      expect(pendingEquipmentComparison({ ...server, pending, serverOccurrences })).toBe(pending);
    }
    expect(pendingEquipmentComparison({
      ...server, pending, serverOccurrences: [later, second],
    })).toBeUndefined();
    for (const occurrenceStates of [[], [{ id: row.id, revision: 1, outcome: "completed" }]]) {
      const incomplete = { ...b, occurrenceStates };
      expect(pendingEquipmentComparison({
        ...server, pending: incomplete, serverOccurrences: [later],
      })).toBe(incomplete);
    }
  });
});

describe("active workout starting weights after equipment changes", () => {
  it("keeps the performed result visible and recalculates eligibility on every setup transition", () => {
    const original = next();
    expect(suggestion(original)).toMatchObject({ weight: 150, source: "Previous set in this workout" });
    for (const current of [
      next({ setup: null }),
      next({ setup: { ...setup, currentSnapshotId: "setup-b" } }),
      next({ setup: { ...setup, currentSelectionAvailable: false } }),
      next({ waiting: true }),
      next({ meaning: "added_plates" }),
      next({ sets: [{ ...first, loadEntryMeaning: "added_plates" }] }),
      next({ sets: [{ ...first, equipmentSnapshotId: null, loadEntryMeaning: "legacy_unknown" }] }),
    ]) {
      expect(current.sets[0]).toMatchObject({ weight: 150, matchesCurrentSetup: false });
      expect(suggestion(current)).toMatchObject({ weight: 95, source: "Program target" });
    }
    expect(suggestion(original)).toMatchObject({ weight: 150 });
  });

  it("retains offline evidence without treating a pending choice or a limited effort as a match", () => {
    expect(suggestion(next({ sets: [], entries: [queued] }))).toMatchObject({ weight: 150 });
    const dependent = { ...queued, equipmentSelectionClientKey: "selection-b" };
    const pending = next({ sets: [], entries: [dependent] });
    expect(pending.sets[0]).toMatchObject({ weight: 150, matchesCurrentSetup: false });
    expect(suggestion(pending)).toMatchObject({ weight: 95 });
    const selected = { ...setup, currentSnapshotId: "setup-b" };
    const bound = { ...queued, equipmentSnapshotId: "setup-b" };
    expect(suggestion(next({ setup: selected, sets: [], entries: [bound] })))
      .toMatchObject({ weight: 150 });
    const limited = { ...queued, techniqueIssue: "bracing" as const };
    expect(suggestion(next({ sets: [], entries: [limited] }))).toMatchObject({ weight: 95 });
  });

  it("leaves the extra set blank when its copied weight came from the previous setup", () => {
    const current = next({ setup: { ...setup, currentSnapshotId: "setup-b" } });
    expect(resolveSetStartingLoad({
      exercise: { ...current, targetLoad: null, targetLoadUnit: null },
      setNumber: 4,
      unit: "lb",
      loadEntryMeaning: "total_system",
      occurrence: {
        ...occurrences[0]!,
        origin: "ad_hoc",
        plannedNote: ADDED_WORKOUT_SET_NOTE,
        plannedLoad: first.weight,
        plannedLoadUnit: "lb",
        kindOrdinal: 3,
        outcome: "pending",
        completedSetId: null,
      },
    })).toEqual({ status: "unavailable" });
  });
});

it("requires the actual same-workout handheld measurement and no pending setup", () => {
  const slot = { ...exercise, metricType: "weight_reps" as const, loadType: "dumbbell", loadSemantics: "per_implement" };
  const set = {
    ...first, metricType: slot.metricType, performedExerciseId: slot.exerciseId,
    performedSemanticsVersion: 1, performedLoadType: slot.loadType, performedLoadSemantics: slot.loadSemantics,
    equipmentSnapshotId: null, loadEntryMeaning: "legacy_unknown",
  };
  function matches(patch: Partial<typeof set>, waiting = false) {
    return mergeSessionOutboxSets([{ ...slot, sets: [{ ...set, ...patch }] }], [], {}, {
      equipmentSetups: {}, loadMeanings: {}, comparisonUnavailable: { [slot.id]: waiting },
    })[0].sets[0].matchesCurrentSetup;
  }
  expect(matches({})).toBe(true);
  expect(matches({}, true)).toBe(false);
  expect(matches({ performedExerciseId: "substitute" })).toBe(false);
  expect(matches({ performedLoadType: "kettlebell" })).toBe(false);
  expect(matches({ performedLoadSemantics: "total" })).toBe(false);
  expect(matches({ performedSemanticsVersion: undefined })).toBe(false);
  expect(matches({ loadEntryMeaning: "total_system" })).toBe(false);
  expect(matches({ saveState: "failed" })).toBe(false);
});
