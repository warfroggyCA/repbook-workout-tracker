import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import {
  completedSets, equipmentItems, exerciseEquipmentRequirements, exercises, painLogs, sessionExercises,
  sessionOccurrences, userProfiles, users, workoutSessions, workoutTemplates,
} from "@/db/schema";
import { activateProgramAtomically } from "@/services/program-activation";
import { archiveCompletedSetRecord, restoreArchiveOperation } from "@/services/archive";
import { readSessionEquipmentGuidance } from "@/services/session-equipment-guidance";
import { startWorkoutSession } from "@/services/session-lifecycle";
import { createMigratedTestDatabase } from "../helpers/database";
import { logWorkoutSet } from "../helpers/log-workout-set";

it("uses recorded per-dumbbell weights without a machine setup and groups only explicit members", async () => {
  const database = await createMigratedTestDatabase();
  const { db } = database;
  try {
    const [owner] = await db.insert(users).values({ email: "practice@example.com" }).returning();
    await db.insert(userProfiles).values({ userId: owner.id, unit: "lb" });
    await db.insert(equipmentItems).values({
      userId: owner.id, type: "dumbbell", label: "Adjustable pair", available: true,
      attrs: { minWeight: 5, maxWeight: 40, adjustable: true, pair: true, increments: [5, 10, 15, 20, 25, 30, 35, 40] },
    });
    const lifts = await db.insert(exercises).values(Array.from({ length: 7 }, (_, i) => ({
      name: "Practice lift " + i, movementPattern: "horizontal_push" as const, primaryMuscles: ["chest"],
      metricType: "weight_reps" as const, loadType: "dumbbell" as const, loadSemantics: "per_implement" as const,
    }))).returning();
    await db.insert(exerciseEquipmentRequirements).values(lifts.map(({ id }) => ({
      exerciseId: id, equipmentType: "dumbbell" as const,
    })));
    const program = await activateProgramAtomically(db, {
      userId: owner.id, loadUnit: "lb", programName: "Practice", changeSummary: "Fixture",
      auditAction: "program.activate", auditSummary: "Fixture",
      days: [null, "A"].map((supersetKey, i) => ({
        name: "Practice day " + i,
        exercises: lifts.map(({ id }) => ({
          exerciseId: id, sets: 2, repMin: 6, repMax: 11, targetLoad: null, targetLoadUnit: null,
          restSec: 60, supersetKey, notes: "Do not create new supersets from outdated pairing notes.",
        })),
      })),
    });
    if (!program.ok) throw new Error(program.reason);
    const days = await db.select().from(workoutTemplates)
      .where(eq(workoutTemplates.programVersionId, program.programVersionId));
    async function start(day: number, startedAt: string) {
      const template = days.find((d) => d.name === "Practice day " + day)!;
      const { sessionId } = await startWorkoutSession(db, owner.id, template.id, 45, {
        now: () => new Date(startedAt),
      });
      const slots = await db.select().from(sessionExercises)
        .where(eq(sessionExercises.sessionId, sessionId)).orderBy(sessionExercises.orderIdx);
      const steps = await db.select().from(sessionOccurrences)
        .where(eq(sessionOccurrences.sessionId, sessionId)).orderBy(sessionOccurrences.sequenceIdx);
      expect(steps).toHaveLength(14);
      return { sessionId, slots, steps };
    }
    // Distinct workouts can share a local date. Compare only the later workout's sets.
    const morning = await start(0, "2026-06-01T12:00:00Z");
    expect(await logWorkoutSet(db, owner.id, {
      sessionExerciseId: morning.slots[0].id, setNo: 1, weight: 15, weightUnit: "lb",
      reps: 7, clientKey: crypto.randomUUID(),
    }, { now: () => new Date("2026-06-01T12:05:00Z") })).toMatchObject({ outcome: "saved" });
    await db.update(workoutSessions).set({ status: "completed", finishedAt: new Date("2026-06-01T12:30:00Z") })
      .where(eq(workoutSessions.id, morning.sessionId));
    const first = await start(0, "2026-06-01T14:00:00Z");
    expect(first.slots.every((slot) => slot.supersetKey === null)).toBe(true);
    expect(first.steps.every((step) => step.groupSnapshotId === null && step.plannedRestSec === 60)).toBe(true);
    for (const [index, weight] of [30, 20].entries()) {
      expect(await logWorkoutSet(db, owner.id, {
        sessionExerciseId: first.slots[0].id, setNo: index + 1, weight, weightUnit: "lb",
        reps: 8, clientKey: crypto.randomUUID(),
      }, { now: () => new Date(Date.UTC(2026, 5, 1, 14, 5 + index * 2)) })).toMatchObject({ outcome: "saved" });
    }
    const sets = await db.select().from(completedSets).where(eq(completedSets.sessionExerciseId, first.slots[0].id))
      .orderBy(completedSets.setNo);
    expect(sets[0]).toMatchObject({
      equipmentSnapshotId: null, loadEntryMeaning: "legacy_unknown", performedSemanticsVersion: 1,
      performedLoadType: "dumbbell", performedLoadSemantics: "per_implement",
    });
    // Older records lack the writer tuple. A known total is contradictory.
    const [legacy] = await db.insert(completedSets).values([
      { sessionExerciseId: first.slots[1].id, setNo: 2, weight: 20, weightUnit: "lb", reps: 8, metricType: "weight_reps" },
      { sessionExerciseId: first.slots[2].id, setNo: 1, weight: 40, weightUnit: "lb", reps: 8, metricType: "weight_reps",
        performedSemanticsVersion: 1, performedLoadType: "dumbbell", performedLoadSemantics: "total" },
    ]).returning();
    await db.update(workoutSessions).set({ status: "completed", finishedAt: new Date("2026-06-01T15:00:00Z") })
      .where(eq(workoutSessions.id, first.sessionId));
    const next = await start(1, "2026-06-08T14:00:00Z");
    const group = next.steps[0].groupSnapshotId;
    expect(group).toBeTruthy();
    expect(next.steps.every((step) => step.groupSnapshotId === group)).toBe(true);
    expect(next.steps.slice(0, 7).map((step) => step.sessionExerciseId)).toEqual(next.slots.map((slot) => slot.id));
    expect(next.steps[0].plannedRestSec).toBe(0);
    expect(await logWorkoutSet(db, owner.id, {
      sessionExerciseId: next.slots[4].id, setNo: 1, weight: 20, weightUnit: "lb",
      reps: 8, clientKey: crypto.randomUUID(),
    })).toMatchObject({
      outcome: "set_order_conflict", blocker: { occurrenceId: next.steps[0].id },
    });
    const slot = next.slots[0].id;
    async function read(index = 0) {
      const [workout] = await db.select().from(workoutSessions).where(eq(workoutSessions.id, next.sessionId));
      const guidance = await readSessionEquipmentGuidance(db, owner.id, "lb", next.sessionId, workout.historyRevision);
      expect(guidance?.incrementals.dumbbell).toBeDefined();
      expect(guidance?.equipmentSetups[slot]).toBeUndefined();
      return guidance?.previousComparableByExercise[next.slots[index].id];
    }
    expect(await read()).toMatchObject({
      status: "available", source: { workoutId: first.sessionId },
      sets: [{ setNo: 1, weight: 30 }, { setNo: 2, weight: 20 }],
    });
    const archived = await archiveCompletedSetRecord(db, owner.id, sets[0].id);
    if (!archived.ok) throw new Error(archived.reason);
    expect(await read()).toMatchObject({
      status: "available", source: { workoutId: first.sessionId }, sets: [{ setNo: 2, weight: 20 }],
    });
    expect(await restoreArchiveOperation(db, owner.id, archived.operationId)).toMatchObject({ ok: true });
    expect(await read()).toMatchObject({ sets: [{ setNo: 1, weight: 30 }, { setNo: 2, weight: 20 }] });
    expect(await read(2)).toMatchObject({ status: "unavailable", previousRecorded: { canConfirmPerImplement: false } });
    expect(await read(1)).toMatchObject({
      status: "unavailable", previousRecorded: { setNo: 2, weight: 20, canConfirmPerImplement: true },
    });
    await db.update(completedSets).set({ limitationCause: "grip" }).where(eq(completedSets.id, legacy.id));
    expect(await read(1)).toMatchObject({ status: "unavailable", previousRecorded: { canConfirmPerImplement: false } });
    await db.update(completedSets).set({ limitationCause: null }).where(eq(completedSets.id, legacy.id));
    await db.insert(painLogs).values({
      userId: owner.id, sessionId: first.sessionId, exerciseId: first.slots[1].exerciseId,
      completedSetId: legacy.id, bodyPart: "shoulder", severity: 2, source: "set_exception",
    });
    expect(await read(1)).toMatchObject({ status: "unavailable", previousRecorded: { canConfirmPerImplement: false } });
    expect(await read()).toMatchObject({ status: "available", sets: [{ hasPainOrLimitation: false }, { hasPainOrLimitation: false }] });
  } finally {
    await database.close();
  }
}, 30_000);
