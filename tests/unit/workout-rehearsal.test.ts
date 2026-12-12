import { describe, expect, it } from "vitest";
import type {
  SessionEquipmentSetup,
  SessionExerciseData,
  SessionOccurrenceData,
} from "@/components/session/types";
import { projectSessionGuidance } from "@/lib/session-guidance";
import {
  rehearseWorkout,
  workoutRehearsalEquipment,
  workoutRehearsalEvidenceKey,
  type WorkoutRehearsalInput,
  type WorkoutRehearsalIntent,
} from "@/lib/workout-rehearsal";
import { SET_ROW_STATE_FIXTURES } from "../fixtures/active-workout-north-star";

const base = SET_ROW_STATE_FIXTURES.planned.input;
const intent: WorkoutRehearsalIntent = {
  priority: "could", minimumSets: 1, protectedOrder: false, anchor: false,
  omissionPolicy: "if_minimum_met",
};

function fixture(counts = [4, 4, 4], grouped = false) {
  const exercises: SessionExerciseData[] = [];
  const occurrences: SessionOccurrenceData[] = [];
  const intents: Record<string, WorkoutRehearsalIntent> = {};
  const equipmentSetups: Record<string, SessionEquipmentSetup> = {};
  for (const [index, count] of counts.entries()) {
    const id = "slot-" + index;
    const exercise = {
      ...base.exercise, id, exerciseId: "ex-" + index, name: "Lift " + (index + 1),
      orderIdx: index, targetSets: count, sourceSlotLineageId: "source-" + index,
      supersetKey: grouped ? "group-a" : null, sets: [],
    };
    exercises.push(exercise);
    equipmentSetups[id] = {
      sourceExerciseId: exercise.exerciseId,
      sourceTargetLoad: exercise.targetLoad, sourceTargetLoadUnit: exercise.targetLoadUnit,
      exact: true, decisionState: "ready", status: "available", selectionRequired: false,
      currentSnapshotId: "setup-" + index, currentEquipmentLabel: "Rack", currentAttachmentLabel: null,
      currentGuidance: null, currentGuidanceByLoadEntryMeaning: {}, currentSelectionAvailable: true,
      loadEntryMeaning: "total_system", loadEntryMeaningChoices: [], options: [],
    };
    intents[id] = { ...intent };
    for (let set = 0; set < count; set++) {
      occurrences.push({
        ...base.occurrences[0], id: id + "-" + set, sessionExerciseId: id,
        plannedExerciseId: exercise.exerciseId,
        sequenceIdx: (grouped ? set * counts.length + index : occurrences.length) + 10,
        kindOrdinal: set, groupSnapshotId: grouped ? "group-a" : null,
        groupRound: grouped ? set + 1 : null,
        groupMemberOrderIdx: grouped ? index : null,
        plannedRestSec: grouped && index === 0 ? 0 : 60,
      });
    }
  }
  const exerciseGroups = grouped ? [{
    id: "group-a", name: "Pair", plannedRounds: counts[0], memberCount: counts.length, orderIdx: 0,
  }] : [];
  function input(overrides: Partial<WorkoutRehearsalInput> = {}): WorkoutRehearsalInput {
    return {
      exercises, occurrences, intents, equipmentSetups,
      guidance: projectSessionGuidance({ exercises, occurrences, exerciseGroups, equipmentSetups }),
      restRemainingSec: 0, pendingSave: false, failedSave: false, minutes: 15,
      holdExerciseIds: [], busyExerciseIds: [], ...overrides,
    };
  }
  function complete(index: number) {
    const row = occurrences[index];
    const setId = "performed-" + index;
    Object.assign(row, { outcome: "completed", completedSetId: setId, revision: 1 });
    exercises.find((e) => e.id === row.sessionExerciseId)!.sets.push({
      ...SET_ROW_STATE_FIXTURES.saved.input.exercise.sets[0],
      id: setId, occurrenceId: row.id, setNo: row.kindOrdinal + 1,
    });
  }
  return { input, exercises, occurrences, equipmentSetups, intents, complete };
}

describe("read-only shorter workout rehearsal", () => {
  it.each([[5, "no_fit"], [15, "shorter"], [30, "fits"], [45, "fits"]] as const)(
    "checks a %i minute budget against the upper estimate without changing any source",
    (minutes, status) => {
      const { input, intents, occurrences } = fixture();
      intents["slot-0"].priority = "must";
      intents["slot-2"].priority = "should";
      occurrences.reverse();
      const source = input({ minutes });
      const copy = structuredClone(source);
      const result = rehearseWorkout(source);
      expect(source).toEqual(copy);
      expect(rehearseWorkout(source)).toEqual(result);
      expect(result.status).toBe(status);
      expect(result.remaining).toMatchObject({
        sets: 12, warmups: 0, minSeconds: 1359, maxSeconds: 1575,
        activeRestSeconds: 0, plannedRestSeconds: 660, transitionSeconds: 240,
      });
      if (status === "shorter") {
        expect(result.option?.maxSeconds).toBeLessThanOrEqual(minutes * 60);
        expect(result.option?.sets).toBe(6);
        expect(result.omitted.map((step) => step.occurrenceId)).toEqual([
          "slot-1-1", "slot-1-2", "slot-1-3", "slot-2-1", "slot-2-2", "slot-2-3",
        ]);
        expect(result.option?.steps.map((step) => step.sequenceIdx)).toEqual([10, 11, 12, 13, 14, 18]);
      } else {
        expect(result.option).toBeNull();
        expect(result.omitted).toEqual([]);
      }
    },
  );

  it("uses one general warm-up allowance, ramp-ups, both sides, current and planned rest", () => {
    const { input, exercises, occurrences } = fixture([1]);
    exercises[0].metricType = "weight_duration_per_side";
    exercises[0].timedPrescription = {
      version: 1, metricType: "weight_duration_per_side", minSeconds: 20, maxSeconds: 35,
    };
    const common = { ...occurrences[0], plannedRestSec: null };
    occurrences.unshift(
      { ...common, id: "general", sequenceIdx: 0, kind: "day_warmup", sessionExerciseId: null },
      { ...common, id: "general-2", sequenceIdx: 1, kind: "day_warmup", sessionExerciseId: null, kindOrdinal: 1 },
      { ...common, id: "prep", sequenceIdx: 2, kind: "exercise_warmup", plannedRestSec: 15 },
    );
    const result = rehearseWorkout(input({ restRemainingSec: 40 }));
    expect(result.remaining).toMatchObject({
      activeRestSeconds: 40, plannedRestSeconds: 15, transitionSeconds: 0, sets: 1, warmups: 3,
      minSeconds: 433, maxSeconds: 482,
    });
    expect(rehearseWorkout(input({ minutes: 5 })).status).toBe("no_fit");
    occurrences[0].outcome = "completed";
    occurrences[1].outcome = "skipped";
    expect(rehearseWorkout(input()).remaining).toMatchObject({ warmups: 1, minSeconds: 93, maxSeconds: 142 });
  });

  it("preserves the unfinished round and removes only complete later rounds", () => {
    const { input, complete } = fixture([4, 4], true);
    complete(0);
    const result = rehearseWorkout(input({ minutes: 5 }));
    expect(result.remaining.sets).toBe(7);
    expect(result.option?.steps.map((step) => [step.sessionExerciseId, step.round]))
      .toEqual([["slot-1", 1], ["slot-0", 2], ["slot-1", 2]]);
    expect(result.option?.transitionSeconds).toBe(0);
    expect(result.omitted.map((step) => step.round)).toEqual([3, 3, 4, 4]);
    expect(rehearseWorkout(input({ minutes: 5, restRemainingSec: 120 })).option?.sets).toBe(1);
  });

  it.each([
    { priority: "must" }, { protectedOrder: true }, { anchor: true },
    { omissionPolicy: "never" }, { minimumSets: 4 },
  ] as const)("keeps the whole linked group for a protected member %o", (protectedField) => {
    const { input, intents } = fixture([4, 4], true);
    Object.assign(intents["slot-1"], protectedField);
    expect(rehearseWorkout(input({ minutes: 5 }))).toMatchObject({
      status: "no_fit", diagnostics: [{ code: "protected_work" }], omitted: [],
    });
  });

  it("counts completed sets towards minimums and never credits skipped or missing results", () => {
    const { input, occurrences, complete, intents } = fixture([4]);
    complete(0);
    occurrences[1].outcome = "skipped";
    intents["slot-0"].minimumSets = 3;
    expect(rehearseWorkout(input()).status).toBe("fits");
    occurrences[2].outcome = "skipped";
    expect(rehearseWorkout(input())).toMatchObject({
      status: "no_fit", diagnostics: [{ code: "minimum_unreachable" }],
    });
    occurrences[0].completedSetId = null;
    expect(rehearseWorkout(input()).status).toBe("remaining_only");
  });

  it("shows only the original order and a whole-round prefix without verified intent", () => {
    const { input } = fixture([4, 4], true);
    const result = rehearseWorkout(input({ intents: {}, minutes: 5 }));
    expect(result).toMatchObject({
      status: "remaining_only", remaining: { sets: 8 }, throughBudget: { sets: 4 },
      option: null, omitted: [], diagnostics: [{ code: "missing_intent" }],
    });
    expect(result.throughBudget?.steps).toEqual(result.remaining.steps.slice(0, 4));
  });

  it("never splits an unranked round when a warm-up falls between members", () => {
    const { occurrences, input } = fixture([2, 2], true);
    for (const row of occurrences) row.sequenceIdx *= 2;
    occurrences.push({
      ...occurrences[2], id: "ramp", kind: "exercise_warmup", sequenceIdx: 21,
      groupSnapshotId: null, groupRound: null, groupMemberOrderIdx: null,
    });
    const result = rehearseWorkout(input({ minutes: 5, intents: {}, restRemainingSec: 150 }));
    expect(result.throughBudget?.steps).toEqual([]);
    expect(result.remaining).toMatchObject({ sets: 4, warmups: 1, transitionSeconds: 0 });
  });

  it("withholds the shorter plan when round membership is incomplete", () => {
    const { input, occurrences } = fixture([3, 3], true);
    occurrences.pop();
    expect(rehearseWorkout(input({ minutes: 5 }))).toMatchObject({
      status: "remaining_only", option: null, omitted: [], diagnostics: [{ code: "incomplete_evidence" }],
    });
  });

  it("keeps a missed minimum visible after a whole slot has been skipped", () => {
    const { input, occurrences } = fixture([1, 3]);
    occurrences[0].outcome = "skipped";
    expect(rehearseWorkout(input())).toMatchObject({
      status: "no_fit", remaining: { sets: 3 }, diagnostics: [{ code: "minimum_unreachable" }],
    });
  });

  it("groups a busy station only by its verified ID, even when equipment labels match", () => {
    const { input, equipmentSetups, exercises } = fixture([2, 2, 2]);
    exercises[2].name = exercises[0].name;
    const unverified = workoutRehearsalEquipment(input());
    expect(unverified).toHaveLength(3);
    expect(new Set(unverified.map((item) => item.label)).size).toBe(3);
    expect(unverified.every((item) => item.scope === "exercise")).toBe(true);
    const shared = input({
      equipmentItemBySessionExerciseId: { "slot-0": "rack", "slot-2": "rack" },
      busyExerciseIds: ["slot-2"],
    });
    expect(workoutRehearsalEquipment(shared)).toMatchObject([
      { sessionExerciseIds: ["slot-0", "slot-2"], scope: "station" },
      { sessionExerciseIds: ["slot-1"], scope: "exercise" },
    ]);
    expect(rehearseWorkout(shared)).toMatchObject({
      status: "no_fit", diagnostics: [{ code: "busy", sessionExerciseId: "slot-0" }], option: null,
    });
    equipmentSetups["slot-1"].decisionState = "incompatible";
    expect(rehearseWorkout(input()).diagnostics[0].code).toBe("equipment_unavailable");
  });

  it("blocks unresolved saves, holds and current limitations without repeating retained sets", () => {
    const { input, exercises, occurrences } = fixture([3]);
    expect(rehearseWorkout(input({ holdExerciseIds: ["slot-0"] })).status).toBe("blocked");
    expect(rehearseWorkout(input({ pendingSave: true })).diagnostics[0].code).toBe("save_pending");
    exercises[0].sets.push({
      ...SET_ROW_STATE_FIXTURES.saved.input.exercise.sets[0],
      occurrenceId: occurrences[0].id, saveState: "failed",
    });
    expect(rehearseWorkout(input())).toMatchObject({
      status: "blocked", diagnostics: [{ code: "save_failed" }], remaining: { sets: 2 },
    });
    exercises[0].sets[0].saveState = "saved";
    exercises[0].sets[0].techniqueIssue = "bracing";
    expect(rehearseWorkout(input()).diagnostics[0].code).toBe("hold");
  });

  it("keeps missing time and contradictory action records explicit", () => {
    const { input, occurrences } = fixture([4]);
    expect(rehearseWorkout(input({ equipmentSetups: {} })).diagnostics[0].code).toBe("equipment_unknown");
    expect(rehearseWorkout(input({ restRemainingSec: null }))).toMatchObject({
      status: "remaining_only", remaining: { minSeconds: null, maxSeconds: null },
    });
    occurrences[0].plannedRestSec = null;
    expect(rehearseWorkout(input()).diagnostics[0].code).toBe("timing_unknown");
    const current = input();
    current.guidance.actions.pop();
    expect(rehearseWorkout(current).diagnostics[0].code).toBe("incomplete_evidence");
    for (const minutes of [NaN, 0, -1, 4, 10.5, 601]) {
      expect(rehearseWorkout(input({ minutes })).status).toBe("invalid");
    }
  });

  it("changes its in-memory key for source revisions, equipment and saves without copying notes", () => {
    const { input, occurrences, exercises, equipmentSetups } = fixture([2]);
    exercises[0].notes = "Synthetic exercise note";
    occurrences[0].plannedNote = "Synthetic plan cue";
    const initial = workoutRehearsalEvidenceKey(input());
    expect(initial).not.toContain("Synthetic");
    expect(workoutRehearsalEvidenceKey(input({ minutes: 5, restRemainingSec: 123 }))).toBe(initial);
    expect(workoutRehearsalEvidenceKey(input({ pendingSave: true }))).not.toBe(initial);
    occurrences[0].revision++;
    const revised = workoutRehearsalEvidenceKey(input());
    expect(revised).not.toBe(initial);
    equipmentSetups["slot-0"].currentSnapshotId = "new-setup";
    expect(workoutRehearsalEvidenceKey(input())).not.toBe(revised);
  });
});
