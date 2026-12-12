import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  adaptationEvents, completedSets, sessionEquipmentSnapshots, sessionExercises,
  sessionOccurrences, userProfiles, users, workoutSessions,
} from "@/db/schema";
import { getReviewDecisionData } from "@/services/review-decisions";
import { getReviewedLoadComparisons } from "@/services/reviewed-load-comparisons";
import { createMigratedTestDatabase, type TestDatabase } from "../helpers/database";
import { seedReviewedLoadComparison } from "../helpers/seed-reviewed-load-comparison";

describe("reviewed load comparison", () => {
  let database: TestDatabase;
  let userId: string;
  beforeEach(async () => {
    database = await createMigratedTestDatabase();
    [{ id: userId }] = await database.db.insert(users).values({ email: "progress@example.com" }).returning();
    await database.db.insert(userProfiles).values({ userId, unit: "lb", timezone: "America/Toronto" });
  }, 30_000);
  afterEach(async () => database.close());

  it("checks all planned work, including a lighter workout, against the actual approved targets", async () => {
    const { db } = database;
    const fixture = await seedReviewedLoadComparison(db, userId, { exerciseName: "Training bar squat" });
    const first = fixture.after[0];
    const [recorded] = await db.select({
      selection: sessionEquipmentSnapshots.selectionProvenance,
      equipmentUnit: sessionEquipmentSnapshots.unit,
      setEquipment: completedSets.equipmentSnapshotId,
      occurrenceEquipment: sessionOccurrences.equipmentSnapshotId,
      meaning: completedSets.loadEntryMeaning,
    }).from(completedSets)
      .innerJoin(sessionOccurrences, eq(sessionOccurrences.completedSetId, completedSets.id))
      .innerJoin(sessionEquipmentSnapshots, eq(sessionEquipmentSnapshots.id, completedSets.equipmentSnapshotId))
      .where(eq(completedSets.id, first.setIds[0]));
    expect(recorded).toEqual({
      selection: "user_selected", equipmentUnit: "lb", meaning: "total_system",
      setEquipment: first.equipmentSnapshotId, occurrenceEquipment: first.equipmentSnapshotId,
    });
    const statements = vi.spyOn(database.client, "query");
    const [comparison] = await getReviewedLoadComparisons(db, userId);
    expect(statements).toHaveBeenCalledTimes(1);
    statements.mockRestore();
    expect(comparison).toMatchObject({
      status: "ready", decisionStatus: "Accepted", recommendationId: fixture.recommendationId,
      exerciseName: "Training bar squat",
      fromLoad: 100, toLoad: 105, unit: "lb",
      before: { sessions: 3, plannedSets: 9, measuredSets: 9, targetsMet: 9, missedSets: 0 },
      after: { sessions: 3, plannedSets: 9, measuredSets: 9, targetsMet: 6, missedSets: 3 },
    });
    expect(comparison.after.sources[0]).toEqual({ sessionId: fixture.after[2].sessionId, localDate: "2026-01-20" });
    expect((await getReviewDecisionData(db, userId)).loadComparisons).toEqual([comparison]);
    expect(await getReviewedLoadComparisons(db, crypto.randomUUID())).toEqual([]);
    const read = async () => (await getReviewedLoadComparisons(db, userId))[0];
    const excluded = fixture.after[2].setIds.slice(1);
    for (const id of excluded) {
      await db.update(completedSets).set({ excludeFromAnalytics: true }).where(eq(completedSets.id, id));
    }
    expect(await read()).toMatchObject({
      status: "insufficient", after: { measuredSets: 7, unmeasuredSets: 2, missedSets: 3 },
    });
    for (const id of excluded) {
      await db.update(completedSets).set({ excludeFromAnalytics: false }).where(eq(completedSets.id, id));
    }
    await db.update(completedSets).set({ reps: 4, targetMet: true }).where(eq(completedSets.id, fixture.after[2].setIds[0]));
    expect((await getReviewedLoadComparisons(db, userId))[0].after.missedSets).toBe(4);
    await db.update(completedSets).set({ reps: 8, targetMet: false }).where(eq(completedSets.id, fixture.after[2].setIds[0]));
    expect(await getReviewedLoadComparisons(db, userId)).toEqual([comparison]);
    await db.update(workoutSessions).set({ archivedAt: new Date() }).where(eq(workoutSessions.id, fixture.after[2].sessionId));
    expect((await getReviewedLoadComparisons(db, userId))[0]).toMatchObject({
      status: "insufficient", after: { sessions: 2, plannedSets: 6, measuredSets: 6 },
    });
    await db.update(workoutSessions).set({ archivedAt: null }).where(eq(workoutSessions.id, fixture.after[2].sessionId));
    expect(await getReviewedLoadComparisons(db, userId)).toEqual([comparison]);
    await db.update(workoutSessions).set({ startedAt: fixture.appliedAt, localDate: "2026-01-10" })
      .where(eq(workoutSessions.id, fixture.after[0].sessionId));
    expect(await read()).toMatchObject({ status: "insufficient", after: { sessions: 2 } });
    await db.update(workoutSessions).set({ sourceProgramVersionId: crypto.randomUUID() })
      .where(eq(workoutSessions.id, fixture.before[0].sessionId));
    expect(await read()).toMatchObject({ status: "insufficient", before: { sessions: 2 } });
    await db.update(adaptationEvents).set({ undoneAt: new Date() }).where(eq(adaptationEvents.recommendationId, fixture.recommendationId));
    expect(await getReviewedLoadComparisons(db, userId)).toEqual([]);
  });

  it("uses edited weight and refuses mixed meanings and a contradictory publication", async () => {
    const { db } = database;
    const fixture = await seedReviewedLoadComparison(db, userId, { editedToLoad: 102.5 });
    const read = async () => (await getReviewedLoadComparisons(db, userId))[0];
    expect(await read()).toMatchObject({
      decisionStatus: "Edited", fromLoad: 100, toLoad: 102.5, status: "ready",
    });
    const affected = fixture.after[2];
    await db.update(sessionExercises).set({
      modificationType: "substituted",
    }).where(eq(sessionExercises.id, affected.exerciseId));
    expect(await read()).toMatchObject({ status: "incompatible", after: { unmeasuredSets: 3 } });
    await db.update(adaptationEvents).set({ afterSnapshot: { programVersionId: crypto.randomUUID() } })
      .where(eq(adaptationEvents.recommendationId, fixture.recommendationId));
    expect(await read()).toBeUndefined();
  });

  it.each([
    "mixed_metrics", "different_setup", "imported_setup", "missing_unit", "contradictory_unit",
  ] as const)("refuses a comparison with %s", async (lastWorkout) => {
    await seedReviewedLoadComparison(database.db, userId, { lastWorkout });
    const [comparison] = await getReviewedLoadComparisons(database.db, userId);
    expect(comparison.status).toBe("incompatible");
    if (lastWorkout !== "different_setup") {
      expect(comparison.after.unmeasuredSets).toBe(lastWorkout === "mixed_metrics" ? 2 : 3);
    }
  });
});
