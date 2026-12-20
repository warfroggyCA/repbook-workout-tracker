import { describe, expect, it } from "vitest";
import type {
  SessionExerciseData,
  SessionOccurrenceData,
} from "@/components/session/types";
import {
  confirmableHandheldWeight,
  resolvePreviousSetComparison,
  resolveSetStartingLoad,
  resolveSetStartingReps,
  setStartingLoadPreviewText,
} from "@/lib/set-starting-load";
import { KG_TO_LB } from "@/lib/units";
import { ADDED_WORKOUT_SET_NOTE } from "@/lib/session-occurrences";

function exercise(
  patch: Partial<SessionExerciseData> = {},
): SessionExerciseData {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    exerciseId: "00000000-0000-4000-8000-000000000002",
    name: "Chest-Supported Dumbbell Reverse Fly",
    family: null,
    loadType: "dumbbell",
    loadSemantics: "per_implement",
    metricType: "weight_reps",
    movementPattern: "pull",
    orderIdx: 0,
    supersetKey: "pair",
    restSec: 75,
    modificationType: "as_planned",
    skipReason: null,
    substitutedForExerciseId: null,
    substitutionReason: null,
    substitutedAt: null,
    plannedExerciseName: null,
    targetSets: 3,
    targetRepsMin: 12,
    targetRepsMax: 20,
    targetLoad: 15,
    targetLoadUnit: "lb",
    notes: null,
    warmupNotes: null,
    warmupSets: [],
    setNotes: [],
    cautionBodyParts: [],
    media: null,
    sets: [],
    last: null,
    ...patch,
  };
}

function occurrence(
  patch: Partial<SessionOccurrenceData> = {},
): SessionOccurrenceData {
  return {
    id: "00000000-0000-4000-8000-000000000003",
    sessionExerciseId: "00000000-0000-4000-8000-000000000001",
    kind: "working_set",
    origin: "planned",
    sequenceIdx: 0,
    kindOrdinal: 0,
    label: null,
    plannedExerciseId: "00000000-0000-4000-8000-000000000002",
    plannedNote: null,
    plannedRepsMin: 12,
    plannedRepsMax: 20,
    plannedLoad: 15,
    plannedLoadUnit: "lb",
    plannedLoadPercent: null,
    plannedLoadText: null,
    plannedRestSec: 75,
    groupSnapshotId: null,
    groupRound: null,
    groupMemberOrderIdx: null,
    outcome: "pending",
    outcomeReason: null,
    outcomeNote: null,
    revision: 0,
    resolvedAt: null,
    completedSetId: null,
    ...patch,
  };
}

function previousWorkout() {
  const comparable = exercise({
    targetLoad: null,
    targetLoadUnit: null,
    previousComparable: {
      status: "available",
      currentSessionExerciseId: "00000000-0000-4000-8000-000000000001",
      exerciseId: "00000000-0000-4000-8000-000000000002",
      semantics: {
        version: 1,
        metricType: "weight_reps",
        loadType: "dumbbell",
        loadSemantics: "per_implement",
        loadEntryMeaning: "total_system",
      },
      source: {
        workoutId: "workout-1",
        localDate: "2026-08-20",
        startedAtISO: "2026-08-20T12:00:00.000Z",
        finishedAtISO: "2026-08-20T13:00:00.000Z",
        historyHref: "/history/workout-1",
        workoutSource: "tracker",
      },
      sets: [{
        setId: "prior-1",
        setNo: 1,
        weight: 20,
        weightUnit: "lb",
        reps: 12,
        distanceKm: null,
        durationSeconds: null,
        rpe: null,
        rir: null,
        observedCompletedAtISO: "2026-08-20T12:10:00.000Z",
        observedCompletionProvenance: "live_client",
        observedCompletionQuality: "trustworthy",
        hasPainOrLimitation: false,
        correctionProvenance: { state: "original", count: 0 },
      }],
    },
  });
  const previous = comparable.previousComparable;
  if (previous?.status !== "available") throw new Error("Missing previous workout.");
  return { comparable, previous, first: previous.sets[0] };
}

describe("set starting load preview", () => {
  it("keeps the original plan, position, recorded unit and editable load distinct", () => {
    const { comparable, previous, first } = previousWorkout();
    const sets = [50, 150, 75].map((weight, index) => ({
      ...first, setId: `set-${index + 1}`, setNo: index + 1, weight, matchesCurrentPrescription: true,
    }));
    const movement = {
      ...comparable, targetLoad: 100, targetLoadUnit: "lb" as const,
      previousComparable: { ...previous, sets },
    };
    for (const [index, set] of sets.entries()) {
      const input = {
        exercise: movement, setNumber: index + 1, unit: "lb" as const,
        occurrence: occurrence({ kindOrdinal: index, plannedLoad: 100 }),
        loadEntryMeaning: "total_system" as const,
      };
      expect(resolvePreviousSetComparison(input)).toMatchObject({
        status: "available", set, source: previous.source, matchesCurrentPrescription: true,
      });
      expect(resolveSetStartingLoad(input)).toEqual({
        status: "available", weight: set.weight, unit: "lb", source: "Same set last workout",
      });
      expect(resolveSetStartingLoad({ ...input, unit: "kg" })).toMatchObject({
        weight: set.weight / KG_TO_LB, unit: "kg",
      });
      expect(resolvePreviousSetComparison({ ...input, unit: "kg" }).set?.weightUnit).toBe("lb");
      expect(movement.targetLoad).toBe(100);
    }
  });

  it("never borrows another position or silently picks one of two repeated slots", () => {
    const { comparable, previous, first } = previousWorkout();
    const other = { ...first, setId: "other", weight: 80 };
    const exact = { ...first, matchesCurrentPrescription: true };
    const input = {
      exercise: comparable, setNumber: 1, unit: "lb" as const, loadEntryMeaning: "total_system" as const,
    };
    for (const [sets, reason] of [
      [[{ ...first, setNo: 2 }], "no_comparable_set_for_position"],
      [[other, first], "ambiguous_set_position"],
      [[exact, { ...other, matchesCurrentPrescription: true }], "ambiguous_set_position"],
    ] as const) {
      const query = { ...input, exercise: {
        ...comparable, previousComparable: { ...previous, sets: [...sets] },
      } };
      expect(resolvePreviousSetComparison(query)).toMatchObject({
        status: "unavailable", set: null, source: previous.source, reason,
      });
      expect(resolveSetStartingLoad(query)).toEqual({ status: "unavailable" });
    }
    const repeated = {
      ...comparable, targetLoad: 15, targetLoadUnit: "lb" as const,
      previousComparable: { ...previous, sets: [other, exact] },
    };
    const slot = { ...input, exercise: repeated, occurrence: occurrence() };
    expect(resolvePreviousSetComparison(slot).set?.setId).toBe(first.setId);
    expect(resolveSetStartingLoad(slot)).toMatchObject({ weight: 20, source: "Same set last workout" });
  });

  it("keeps a previous observation readable without using a limited or uncertain effort", () => {
    const { comparable, previous, first } = previousWorkout();
    for (const hasPainOrLimitation of [true, undefined]) {
      const input = {
        exercise: { ...comparable, previousComparable: {
          ...previous, sets: [{ ...first, hasPainOrLimitation }],
        } },
        setNumber: 1, unit: "lb" as const, loadEntryMeaning: "total_system" as const,
      };
      const result = resolvePreviousSetComparison(input);
      expect(result).toMatchObject({ status: "available", set: { weight: 20 }, matchesCurrentPrescription: false });
      if (hasPainOrLimitation) expect(result.explanation).toContain("limitation");
      expect(resolveSetStartingLoad(input)).toEqual({ status: "unavailable" });
      expect(resolvePreviousSetComparison({ ...input, comparisonTemporarilyUnavailable: true }))
        .toMatchObject({ status: "loading", set: null, source: null });
    }
  });

  it("rejects stale exercise, measurement, unit and entry meaning and retains a real zero", () => {
    const { comparable, previous, first } = previousWorkout();
    const input = {
      exercise: comparable, setNumber: 1, unit: "lb" as const, loadEntryMeaning: "total_system" as const,
    };
    for (const patch of [
      { exerciseId: "replacement" }, { id: "other-slot" }, { loadType: "barbell" },
      { loadSemantics: "total" }, { metricType: "assisted_reps" as const },
      ...[{ weightUnit: null }, { weight: NaN }, { weight: -5 }, { weight: 2001 }, { durationSeconds: 5 }]
        .map((change) => ({ previousComparable: { ...previous, sets: [{ ...first, ...change }] } })),
    ]) {
      const changed = { ...input, exercise: { ...comparable, ...patch } };
      expect(resolvePreviousSetComparison(changed).set).toBeNull();
      expect(resolveSetStartingLoad(changed)).toEqual({ status: "unavailable" });
    }
    for (const loadEntryMeaning of ["legacy_unknown", null, "per_loading_point"] as const) {
      expect(resolvePreviousSetComparison({ ...input, loadEntryMeaning }).set).toBeNull();
      expect(resolveSetStartingLoad({ ...input, loadEntryMeaning })).toEqual({ status: "unavailable" });
    }
    expect(resolveSetStartingLoad({ ...input, exercise: {
      ...comparable, previousComparable: { ...previous, sets: [{ ...first, weight: 0 }] },
    } })).toMatchObject({ weight: 0, unit: "lb" });
    expect(resolveSetStartingLoad({ ...input, exercise: {
      ...comparable, targetLoad: 100, targetLoadUnit: null,
    }, occurrence: occurrence() })).toEqual({ status: "unavailable" });
  });

  it("uses per-implement evidence only with a unique position and an unchanged convention", () => {
    const { comparable, previous, first } = previousWorkout();
    const handheld = {
      ...previous,
      semantics: { ...previous.semantics, loadEntryMeaning: null, snapshotFreeHandheld: true },
    };
    const input = {
      exercise: { ...comparable, previousComparable: handheld },
      setNumber: 1, unit: "lb" as const, loadEntryMeaning: null,
    };
    expect(resolveSetStartingLoad(input)).toMatchObject({ source: "Previous comparable set", weight: 20 });
    expect(resolveSetStartingLoad({ ...input, comparisonTemporarilyUnavailable: true })).toEqual({ status: "loading" });
    expect(resolveSetStartingLoad({ ...input, loadEntryMeaning: "total_system" })).toEqual({ status: "unavailable" });
    for (const sets of [
      [first, { ...first, setId: "other" }], [{ ...first, setNo: 2 }],
      [{ ...first, hasPainOrLimitation: true }], [{ ...first, hasPainOrLimitation: undefined }],
    ]) {
      expect(resolveSetStartingLoad({ ...input, exercise: {
        ...comparable, previousComparable: { ...handheld, sets },
      } })).toEqual({ status: "unavailable" });
    }
    expect(resolveSetStartingLoad({
      ...input, exercise: { ...input.exercise, targetLoad: 15, targetLoadUnit: "lb" },
    })).toMatchObject({ source: "Program target", weight: 15 });
  });

  it("limits confirmed reuse to an eligible, valid, same-unit reference and never auto-fills it", () => {
    const { comparable, previous } = previousWorkout();
    const recorded = {
      ...previous.source, setNo: 2, weight: 20, weightUnit: "lb" as const, reps: 8, canConfirmPerImplement: true,
    };
    const prior = {
      status: "unavailable", reason: "no_comparable_history", currentSessionExerciseId: comparable.id,
      message: "Previous comparable set unavailable.", previousRecorded: recorded,
    } as const;
    const input = {
      exercise: { ...comparable, previousComparable: prior },
      setNumber: 1, unit: "lb" as const, loadEntryMeaning: null,
    };
    const preview = resolveSetStartingLoad(input);
    expect(preview.status).toBe("unavailable");
    expect(setStartingLoadPreviewText(preview)).toBe("Check the last recorded weight before logging");
    expect(setStartingLoadPreviewText(resolveSetStartingLoad({ ...input, unit: "kg" })))
      .toBe("No starting load available");
    const comparison = resolvePreviousSetComparison(input);
    expect(confirmableHandheldWeight(comparison, "lb")).toBe(20);
    expect(confirmableHandheldWeight(comparison, "kg")).toBeNull();
    for (const patch of [
      { weight: NaN }, { weight: 0 }, { weight: 3000 }, { weightUnit: null },
      { reps: null }, { canConfirmPerImplement: false },
    ]) {
      const changed = resolvePreviousSetComparison({ ...input, exercise: {
        ...comparable, previousComparable: { ...prior, previousRecorded: { ...recorded, ...patch } },
      } });
      expect(confirmableHandheldWeight(changed, "lb")).toBeNull();
    }
  });

  it("drops the earlier in-workout weight after a setup change", () => {
    const earlier = {
      id: "saved", setNo: 1, clientKey: null, weight: 120, weightUnit: "lb" as const,
      reps: 10, rpe: null, note: null, matchesCurrentSetup: false,
    };
    const input = {
      setNumber: 2, unit: "lb" as const, loadEntryMeaning: "total_system" as const,
      exercise: exercise({ sets: [earlier] }),
    };
    expect(resolveSetStartingLoad(input)).toMatchObject({ source: "Program target", weight: 15 });
    expect(resolveSetStartingLoad({ ...input, exercise: exercise({
      sets: [earlier], targetLoad: null, targetLoadUnit: null,
    }) })).toEqual({ status: "unavailable" });
  });

  it("does not treat an appended copy of an earlier load as an independent target", () => {
    const earlier = {
      id: "saved", setNo: 1, clientKey: null, weight: 120, weightUnit: "lb" as const,
      reps: 10, rpe: null, note: null, matchesCurrentSetup: false,
    };
    const added = occurrence({
      origin: "ad_hoc", kindOrdinal: 1, plannedNote: ADDED_WORKOUT_SET_NOTE, plannedLoad: 120,
    });
    const input = {
      exercise: exercise({ sets: [earlier], targetLoad: null, targetLoadUnit: null }),
      setNumber: 2, occurrence: added, unit: "lb" as const, loadEntryMeaning: "total_system" as const,
    };
    expect(resolveSetStartingLoad(input)).toEqual({ status: "unavailable" });
    expect(resolveSetStartingLoad({ ...input, exercise: exercise({ sets: [earlier] }) }))
      .toMatchObject({ source: "Program target", weight: 15 });
    expect(resolveSetStartingLoad({ ...input, occurrence: {
      ...added, origin: "planned", plannedNote: null, plannedLoad: 95,
    } })).toMatchObject({ source: "Program target", weight: 95 });
    const matching = { ...earlier, matchesCurrentSetup: true };
    expect(resolveSetStartingLoad({ ...input, exercise: { ...input.exercise, sets: [matching] } }))
      .toMatchObject({ source: "Previous set in this workout", weight: 120 });
  });

  it("uses the current workout then Program when no same-set match is proven", () => {
    const base = exercise({
      sets: [{
        id: "set-1",
        clientKey: null,
        setNo: 1,
        weight: 17.5,
        weightUnit: "lb",
        reps: 15,
        rpe: null,
        note: null,
      }],
    });
    expect(resolveSetStartingLoad({
      exercise: base,
      setNumber: 2,
      unit: "lb",
      loadEntryMeaning: "total_system",
    })).toEqual({
      status: "available",
      weight: 17.5,
      unit: "lb",
      source: "Previous set in this workout",
    });

    expect(resolveSetStartingLoad({
      exercise: exercise(),
      setNumber: 1,
      unit: "lb",
      loadEntryMeaning: "total_system",
    })).toMatchObject({
      status: "available",
      weight: 15,
      source: "Program target",
    });
  });

  it("keeps the current session target ahead of a stale occurrence snapshot", () => {
    expect(resolveSetStartingLoad({
      exercise: exercise({ targetLoad: 100, targetLoadUnit: "lb" }),
      setNumber: 1,
      unit: "lb",
      loadEntryMeaning: "total_system",
      occurrence: occurrence({ plannedLoad: 95, plannedLoadUnit: "lb" }),
    })).toMatchObject({
      status: "available",
      weight: 100,
      source: "Program target",
    });
  });

  it("uses only semantically compatible comparable history", () => {
    const { comparable, previous } = previousWorkout();
    expect(resolveSetStartingLoad({
      exercise: comparable,
      setNumber: 1,
      unit: "lb",
      loadEntryMeaning: "total_system",
    })).toMatchObject({
      status: "available",
      weight: 20,
      source: "Previous comparable set",
    });
    expect(resolveSetStartingLoad({
      exercise: comparable,
      setNumber: 1,
      unit: "lb",
      loadEntryMeaning: "per_loading_point",
    })).toEqual({ status: "unavailable" });

    const matching = {
      ...previous.sets[0], setNo: 2, weight: 150,
      matchesCurrentPrescription: true, hasPainOrLimitation: false,
    };
    const today = exercise({
      targetLoad: 100,
      sets: [{ id: "first", setNo: 1, clientKey: null, weight: 85, weightUnit: "lb",
        reps: 10, rpe: null, note: null }],
      previousComparable: { ...previous, sets: [previous.sets[0], matching] },
    });
    const input = {
      exercise: today, setNumber: 2, unit: "lb" as const,
      loadEntryMeaning: "total_system" as const,
      occurrence: occurrence({ kindOrdinal: 1, plannedLoad: 100 }),
    };
    expect(resolveSetStartingLoad(input)).toMatchObject({
      weight: 150, source: "Same set last workout",
    });
    expect(resolveSetStartingLoad({ ...input, comparisonTemporarilyUnavailable: true }))
      .toMatchObject({ weight: 85, source: "Previous set in this workout" });
    for (const sets of [
      [{ ...matching, matchesCurrentPrescription: false }],
      [{ ...matching, setNo: 1 }],
      [{ ...matching, hasPainOrLimitation: true }],
      [{ ...matching, weight: NaN }],
      [matching, matching],
    ]) {
      expect(resolveSetStartingLoad({ ...input, exercise: {
        ...today, sets: [], previousComparable: { ...previous, sets },
      } })).toMatchObject({ weight: 100, source: "Program target" });
    }
    expect(resolveSetStartingLoad({
      ...input, exercise: { ...today, targetLoad: 120, sets: [] },
    })).toMatchObject({ weight: 120, source: "Program target" });
    expect(today.targetLoad).toBe(100);
  });

  it("leaves a workout-only rep count blank until a set has been recorded", () => {
    const added = exercise({ modificationType: "added", targetRepsMin: null, targetRepsMax: null });
    expect(resolveSetStartingReps(added, 1, "reps")).toBeNull();
    expect(resolveSetStartingReps(exercise(), 1, "duration")).toBeNull();
    expect(resolveSetStartingReps(exercise(), 1, "weight_reps")).toBe(20);
  });

  it("does not inherit load evidence from a different planned exercise", () => {
    const originalExerciseId = "00000000-0000-4000-8000-000000000099";
    const substituted = exercise({
      modificationType: "substituted",
      substitutedForExerciseId: originalExerciseId,
      targetLoad: null,
      targetLoadUnit: null,
      previousComparable: {
        status: "available",
        currentSessionExerciseId: "00000000-0000-4000-8000-000000000001",
        exerciseId: originalExerciseId,
        semantics: {
          version: 1,
          metricType: "weight_reps",
          loadType: "dumbbell",
          loadSemantics: "per_implement",
          loadEntryMeaning: "total_system",
        },
        source: {
          workoutId: "workout-1",
          localDate: "2026-08-20",
          startedAtISO: "2026-08-20T12:00:00.000Z",
          finishedAtISO: "2026-08-20T13:00:00.000Z",
          historyHref: "/history/workout-1",
          workoutSource: "tracker",
        },
        sets: [{
          setId: "prior-1",
          setNo: 1,
          weight: 135,
          weightUnit: "lb",
          reps: 8,
          distanceKm: null,
          durationSeconds: null,
          rpe: null,
          rir: null,
          observedCompletedAtISO: "2026-08-20T12:10:00.000Z",
          observedCompletionProvenance: "live_client",
          observedCompletionQuality: "trustworthy",
          correctionProvenance: { state: "original", count: 0 },
        }],
      },
    });

    expect(resolveSetStartingLoad({
      exercise: substituted,
      setNumber: 1,
      unit: "lb",
      loadEntryMeaning: "total_system",
      occurrence: occurrence({
        plannedExerciseId: originalExerciseId,
        plannedLoad: 95,
        plannedLoadUnit: "lb",
      }),
    })).toEqual({ status: "unavailable" });
  });

  it("distinguishes no weight entry from missing starting-load evidence", () => {
    expect(resolveSetStartingLoad({
      exercise: exercise({ metricType: "reps", targetLoad: null, targetLoadUnit: null }),
      setNumber: 1,
      unit: "lb",
      loadEntryMeaning: null,
    })).toEqual({ status: "not_applicable" });
    expect(resolveSetStartingLoad({
      exercise: exercise({ targetLoad: null, targetLoadUnit: null }),
      setNumber: 1,
      unit: "lb",
      loadEntryMeaning: null,
    })).toEqual({ status: "unavailable" });
  });
});
