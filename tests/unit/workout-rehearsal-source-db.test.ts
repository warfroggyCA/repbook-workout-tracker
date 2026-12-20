import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  equipmentItems, exerciseEquipmentRequirements, exercises, painLogs,
  plateLoadedMachineProfiles, sessionExercises, userProfiles, users,
  workoutSessions, workoutTemplates,
} from "@/db/schema";
import { patternFlags } from "@/engine/constraint-filter";
import { createSuggestedDayIntent, createSuggestedSlotIntent } from "@/lib/program-document";
import { activateProgramAtomically } from "@/services/program-activation";
import { mutateSessionEquipmentSelection } from "@/services/session-equipment-selection";
import { startWorkoutSession } from "@/services/session-lifecycle";
import { loadWorkoutRehearsalSource } from "@/services/workout-rehearsal-source";
import { createMigratedTestDatabase, type TestDatabase } from "../helpers/database";

const now = new Date("2026-10-15T12:00:00Z");
const unverified = {
  intentBySessionExerciseId: {}, equipmentItemBySessionExerciseId: {}, restrictedSessionExerciseIds: [],
};

describe("started workout rehearsal evidence", () => {
  let database: TestDatabase;
  beforeEach(async () => { database = await createMigratedTestDatabase(); }, 30_000);
  afterEach(async () => database.close());

  async function start(schema: 1 | 2 | 3) {
    const { db } = database;
    const [{ id: userId }, { id: other }] = await db.insert(users).values([
      { email: "rehearsal@example.com" }, { email: "elsewhere@example.com" },
    ]).returning();
    await db.insert(userProfiles).values({ userId, unit: "lb" });
    const [machine] = await db.insert(equipmentItems).values({
      userId, type: "machine", label: "Shared pulley", attrs: { cablePulley: true },
    }).returning();
    await db.insert(plateLoadedMachineProfiles).values({
      userId, equipmentItemId: machine.id, geometryCertainty: "known",
      startingResistance: null, startingResistanceUnit: "lb", loadingPointCount: 2,
      balancingRule: "identical_each_point", targetEntryMeaning: "added_plates",
    });
    const [{ id: exerciseId }] = await db.insert(exercises).values({
      name: "Synthetic pulley curl", movementPattern: "isolation_arms", primaryMuscles: ["biceps"],
      metricType: "weight_reps", loadType: "external", loadSemantics: "machine_stack",
    }).returning();
    await db.insert(exerciseEquipmentRequirements).values({ exerciseId, equipmentType: "cable" });
    const slot = {
      exerciseId, sets: 3, repMin: 8, repMax: 12, targetLoad: null,
      restSec: 90, supersetKey: null, notes: null,
    };
    const lineages = [crypto.randomUUID(), crypto.randomUUID()];
    const dayLineage = crypto.randomUUID();
    async function publish(reverse = false) {
      const slots = lineages.map((lineageId, index) => ({
        ...slot, lineageId, intent: createSuggestedSlotIntent(3, reverse ? index : 1 - index),
      }));
      const day = { name: "Repeated exercise", exercises: [slot, slot] };
      const result = await activateProgramAtomically(db, {
        userId, loadUnit: "lb", programName: "Synthetic rehearsal",
        changeSummary: "Synthetic fixture", auditAction: "program.activate", auditSummary: "Synthetic fixture",
        structuredIntentReviewed: schema !== 1,
        days: [schema === 3 ? {
          ...day, lineageId: dayLineage, warmupItems: [], exercises: slots,
          intent: {
            ...createSuggestedDayIntent([slots[reverse ? 0 : 1]]),
            note: reverse ? "Later revision" : "Keep two reps in reserve.",
          },
        } : day],
      });
      if (!result.ok) throw new Error(result.reason);
      return result;
    }
    const original = await publish();
    const [day] = await db.select().from(workoutTemplates)
      .where(eq(workoutTemplates.programVersionId, original.programVersionId));
    const { sessionId } = await startWorkoutSession(db, userId, day.id, 45, { now: () => now });
    const session = () => db.query.workoutSessions.findFirst({
      where: eq(workoutSessions.id, sessionId),
      with: { exercises: { orderBy: sessionExercises.orderIdx } },
    }).then((row) => row!);
    const read = async () => {
      const result = await loadWorkoutRehearsalSource(db, userId, await session(), new Map(), now);
      if (!result) throw new Error("Missing rehearsal evidence");
      return result;
    };
    return { db, userId, other, session, read, publish, machine, exerciseId };
  }

  it("uses the started version and exact repeated slot, even after the active Program changes", async () => {
    const { db, userId, other, session, read, publish } = await start(3);
    const before = await session();
    const [a, b] = before.exercises;
    const result = await read();
    expect(result.dayGuidance).toBe("Keep two reps in reserve.");
    expect(result.intentBySessionExerciseId).toEqual({
      [a.id]: { anchor: false, priority: "should", minimumSets: 1, protectedOrder: false, omissionPolicy: "if_minimum_met" },
      [b.id]: { anchor: true, priority: "must", minimumSets: 2, protectedOrder: true, omissionPolicy: "never" },
    });
    expect(await session()).toEqual(before);
    expect(await loadWorkoutRehearsalSource(db, other, before, new Map(), now)).toBeNull();
    const query = vi.spyOn(database.client, "query");
    try {
      expect(await loadWorkoutRehearsalSource(db, userId, before, new Map(), now)).toEqual(result);
      expect(query).toHaveBeenCalledTimes(1);
      expect(query.mock.calls[0][0]).toMatch(/^select /i);
      query.mockRejectedValueOnce(new Error("Synthetic unavailable evidence"));
      expect(await loadWorkoutRehearsalSource(db, userId, before, new Map(), now)).toBeNull();
    } finally {
      query.mockRestore();
    }
    const replacement = await publish(true);
    expect(await read()).toEqual(result);
    await db.update(workoutSessions).set({ sourceProgramVersionId: replacement.programVersionId })
      .where(eq(workoutSessions.id, before.id));
    expect((await read()).intentBySessionExerciseId).toEqual({});
    expect(await loadWorkoutRehearsalSource(db, userId, before, new Map(), now)).toBeNull();
  });

  it("withholds missing, duplicate, substituted and inconsistent intent", async () => {
    const { db, session, read } = await start(2);
    const [a, b] = (await session()).exercises;
    expect((await read()).intentBySessionExerciseId[a.id]?.minimumSets).toBe(2);
    for (const change of [
      { sourceSlotLineageId: null }, { sourceSlotLineageId: b.sourceSlotLineageId },
      { plannedFromTemplateExerciseId: b.plannedFromTemplateExerciseId },
      { modificationType: "substituted" as const }, { targetSets: 1 },
    ]) {
      await db.update(sessionExercises).set({
        sourceSlotLineageId: a.sourceSlotLineageId,
        plannedFromTemplateExerciseId: a.plannedFromTemplateExerciseId,
        modificationType: "as_planned", ...change,
      }).where(eq(sessionExercises.id, a.id));
      expect((await read()).intentBySessionExerciseId[a.id]).toBeUndefined();
    }
  });

  it("keeps legacy intent unknown and requires a verified current owner item for shared equipment", async () => {
    const { db, userId, session, read, machine } = await start(1);
    const original = await session();
    expect(await read()).toEqual(unverified);
    for (const entry of original.exercises) {
      const result = await mutateSessionEquipmentSelection(db, userId, {
        operation: "select", sessionExerciseId: entry.id, equipmentItemId: machine.id,
        attachmentItemId: null, expectedCurrentSnapshotId: null, clientKey: crypto.randomUUID(),
        provenance: "auto_unique",
      });
      expect(result).toHaveProperty("snapshotId");
    }
    expect(await loadWorkoutRehearsalSource(db, userId, original, new Map(), now)).toBeNull();
    const [a, b] = (await session()).exercises;
    expect(a.currentEquipmentSnapshotId).not.toBe(b.currentEquipmentSnapshotId);
    expect(await read()).toEqual({
      ...unverified, equipmentItemBySessionExerciseId: { [a.id]: machine.id, [b.id]: machine.id },
    });
    await db.update(equipmentItems).set({ available: false }).where(eq(equipmentItems.id, machine.id));
    expect(await read()).toEqual({ ...unverified, restrictedSessionExerciseIds: [a.id, b.id] });
  });

  it("limits restrictions to current constraints and exact owner holds without sending raw evidence", async () => {
    const { db, userId, other, exerciseId, session, read } = await start(2);
    const presented = await session();
    const ids = presented.exercises.map((entry) => entry.id);
    const flags = patternFlags([{
      bodyPart: "arm", affectedPatterns: ["isolation_arms"], avoid: false, cautious: true, painStopThreshold: 4,
    }]);
    const clear = await read();
    const restricted = { ...clear, restrictedSessionExerciseIds: ids };
    expect(clear.restrictedSessionExerciseIds).toEqual([]);
    expect(await loadWorkoutRehearsalSource(db, userId, presented, flags, now)).toEqual(restricted);
    const [past, another] = await db.insert(workoutSessions).values([userId, other].map((owner) => ({
      userId: owner, status: "completed" as const, startedAt: new Date("2026-10-13T10:00:00Z"),
      finishedAt: new Date("2026-10-13T11:00:00Z"), timezone: "UTC", localDate: "2026-10-13",
    }))).returning();
    const pain = {
      userId, exerciseId, sessionId: past.id, bodyPart: "arm", severity: 3,
      createdAt: new Date("2026-10-13T10:30:00Z"),
    };
    await db.insert(painLogs).values([
      { ...pain, userId: other, sessionId: another.id },
      { ...pain, severity: 0 }, { ...pain, archivedAt: now },
      { ...pain, createdAt: new Date("2026-10-01T12:00:00Z") },
      { ...pain, createdAt: new Date("2026-10-16T10:30:00Z") },
    ]);
    expect(await read()).toEqual(clear);
    await db.insert(painLogs).values(pain);
    expect(await read()).toEqual(restricted);
  });
});
