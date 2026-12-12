import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { expect, it } from "vitest";
import * as schema from "@/db/schema";
import { isSampleWorkout, SAMPLE_WORKOUT_SOURCE, TEST_DATA_PREFIX } from "@/lib/sample-workout";
import { archiveSampleHistoryRecords, getSampleHistoryArchivePreview } from "@/services/archive";
import { buildSetsCsv } from "@/services/export";
import { captureUserSnapshot } from "@/services/snapshot-capture";
import { validateSnapshotPayload } from "@/services/snapshot-restore";
import {
  getWorkoutTestDataCount,
  insertWorkoutTestData,
  TEST_DATA_EXERCISE_NAMES,
} from "@/services/workout-test-data";

it("loads an owner-scoped sample atomically and keeps ambiguous names out of bulk actions", async () => {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  try {
    await migrate(db, { migrationsFolder: "./src/db/migrations" });
    const [{ id: userId }, { id: otherId }] = await db.insert(schema.users).values([
      { email: "sample-owner@example.com" },
      { email: "sample-other@example.com" },
    ]).returning();
    await db.insert(schema.userProfiles).values([{ userId }, { userId: otherId }]);
    await db.insert(schema.exercises).values(TEST_DATA_EXERCISE_NAMES.map((name, i) => ({
      name,
      userId: i === 0 ? otherId : null,
      movementPattern: "horizontal_pull" as const,
      primaryMuscles: ["lats"],
    })));
    const now = new Date("2026-07-12T23:00:00Z");
    const timezone = "America/Toronto";
    const load = () => insertWorkoutTestData(db, userId, "kg", timezone, now);
    await expect(load()).rejects.toThrow("Exercise library is missing");
    await db.update(schema.exercises).set({ userId: null }).where(eq(schema.exercises.userId, otherId));

    // Inject a failure in the very last insert. No parent or child may survive.
    await client.exec(`
      CREATE FUNCTION reject_sample_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'Injected sample failure'; END; $$;
      CREATE TRIGGER fail_sample BEFORE INSERT ON audit_logs
        FOR EACH ROW WHEN (NEW.action = 'history.test_data.load')
        EXECUTE FUNCTION reject_sample_audit();
    `);
    await expect(load()).rejects.toThrow();
    for (const table of [
      schema.workoutSessions, schema.sessionExercises, schema.completedSets,
      schema.sessionOccurrences, schema.painLogs, schema.fatigueLogs,
      schema.sessionNotes, schema.auditLogs,
    ]) {
      expect(await db.$count(table)).toBe(0);
    }
    await client.exec("DROP TRIGGER fail_sample ON audit_logs");

    const legacy = {
      userId,
      timezone,
      localDate: "2026-07-10",
      startedAt: new Date("2026-07-10T15:00:00Z"),
      finishedAt: new Date("2026-07-10T15:45:00Z"),
      status: "completed" as const,
      templateName: TEST_DATA_PREFIX + "Day 1 — Chest & back",
    };
    await db.insert(schema.workoutSessions).values([
      legacy,
      { ...legacy, source: SAMPLE_WORKOUT_SOURCE, sourceWorkoutKey: "mismatched" },
    ]);
    expect(await getWorkoutTestDataCount(db, userId)).toBe(0);
    expect(await load()).toBe(36);
    expect(await load()).toBe(0);
    expect(await db.$count(schema.auditLogs, eq(schema.auditLogs.action, "history.test_data.load"))).toBe(1);
    const sessions = await db.select().from(schema.workoutSessions);
    expect(sessions.filter(isSampleWorkout)).toHaveLength(36);
    expect(await getWorkoutTestDataCount(db, otherId)).toBe(0);
    const preview = await getSampleHistoryArchivePreview(db, userId);
    expect(preview).toMatchObject({ workouts: 36, exerciseOccurrences: 144, painLogs: 2, fatigueLogs: 35 });
    expect(preview.sets).toBeGreaterThan(350);
    expect(preview.sessionOccurrences).toBe(preview.sets);
    expect((await archiveSampleHistoryRecords(db, otherId, preview)).ok).toBe(false);

    const snapshot = await captureUserSnapshot(db, userId, now, "sample-test");
    expect(() => validateSnapshotPayload(snapshot, userId)).not.toThrow();
    expect((await buildSetsCsv(db, userId, null))).toContain(SAMPLE_WORKOUT_SOURCE);
    expect((await archiveSampleHistoryRecords(db, userId, preview)).ok).toBe(true);
    expect(await getWorkoutTestDataCount(db, userId)).toBe(0);
    const visible = await db.query.workoutSessions.findMany({
      where: (table, { isNull }) => isNull(table.archivedAt),
    });
    expect(visible).toHaveLength(2);
    expect(visible.some(isSampleWorkout)).toBe(false);
  } finally {
    await client.close();
  }
}, 60_000);
