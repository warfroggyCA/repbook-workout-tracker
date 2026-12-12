import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { expect, it, vi } from "vitest";
import type { Db } from "@/db";
import * as schema from "@/db/schema";
import * as calendar from "@/lib/workout-calendar";
import * as capture from "@/services/snapshot-capture";
import { validateSnapshotPayload } from "@/services/snapshot-restore";
import { MemorySnapshotObjectStore } from "@/services/snapshot-store";
import { createDataSnapshot } from "@/services/snapshots";
import {
  assertSnapshotWorkoutCalendars,
  WorkoutCalendarError,
} from "@/services/workout-calendar-guard";
import { createMigratedTestDatabase } from "../helpers/database";

const instant = {
  started_at: "2026-11-01T01:30:00.987654-04:00",
  timezone: "America/Toronto",
  local_date: "2026-11-01",
};

function payload(...sessions: unknown[]): capture.CanonicalSnapshotPayload {
  return {
    appVersion: "synthetic",
    schemaVersion: capture.SNAPSHOT_SCHEMA_VERSION,
    capturedAt: "2026-12-01T12:00:00Z",
    tables: { workout_sessions: sessions },
  };
}

it("checks source and current calendars together, sending only the exact calendar tuples", async () => {
  const execute = vi.fn<(query: SQL) => Promise<unknown>>()
    .mockResolvedValue({ rows: [{ agrees: true }] });
  const db = { execute } as unknown as Db;
  await assertSnapshotWorkoutCalendars(db, payload(), payload());
  expect(execute).not.toHaveBeenCalled();

  const repeatedHour = { ...instant, started_at: "2026-11-01T01:30:00.987654-05:00" };
  await assertSnapshotWorkoutCalendars(
    db,
    payload({ ...instant, id: "private", notes: "private" }),
    payload({ ...repeatedHour, user_id: "private", template_name: "private" })
  );
  expect(execute).toHaveBeenCalledOnce();
  const { params } = new PgDialect().sqlToQuery(execute.mock.calls[0][0]);
  expect(params).toHaveLength(1);
  expect(JSON.parse(String(params[0]))).toEqual([instant, repeatedHour]);
});

it("requires an affirmative result without disclosing a database failure", async () => {
  const execute = vi.fn()
    .mockResolvedValueOnce({ rows: [] })
    .mockResolvedValueOnce([{ agrees: null }])
    .mockRejectedValueOnce(new Error("private query parameters"));
  const db = { execute } as unknown as Db;
  for (let attempt = 0; attempt < 3; attempt++) {
    await expect(assertSnapshotWorkoutCalendars(db, payload(instant)))
      .rejects.toEqual(new WorkoutCalendarError());
  }
  await expect(assertSnapshotWorkoutCalendars(db, payload({ ...instant, timezone: { notes: "private" } })))
    .rejects.toBeInstanceOf(WorkoutCalendarError);
  expect(execute).toHaveBeenCalledTimes(3);
});

it("refuses a deletion safety copy when the app agrees with the captured day but PostgreSQL disagrees", async () => {
  const { db, close } = await createMigratedTestDatabase();
  try {
    const timezone = "America/Vancouver";
    const [{ id: owner }] = await db.insert(schema.users).values({
      email: "calendar@example.test",
    }).returning();
    await db.insert(schema.userProfiles).values({ userId: owner, unit: "lb", timezone });
    await db.insert(schema.workoutSessions).values({
      userId: owner, status: "completed", timezone, localDate: "2026-07-21",
      startedAt: new Date("2026-07-21T07:12:12Z"), finishedAt: new Date("2026-07-21T07:32:12Z"),
    });
    const storage = {
      store: new MemorySnapshotObjectStore(), appVersion: "synthetic",
      keyring: { currentVersion: "v1", resolve: () => Buffer.alloc(32, 12) },
    };
    const input = { name: "Before deletion", reason: "pre_permanent_delete" };
    const current = await capture.captureUserSnapshot(db, owner, new Date(), "synthetic");
    const historical = structuredClone(current);
    // Model a historical local day still accepted by the app after a database
    // timezone rule update. The live row is deliberately valid in PostgreSQL.
    (historical.tables.workout_sessions[0] as Record<string, unknown>).local_date = "2026-07-20";
    const changedDay = vi.spyOn(calendar, "workoutLocalDate").mockReturnValue("2026-07-20");
    const read = vi.spyOn(capture, "captureUserSnapshot").mockResolvedValueOnce(historical);
    try {
      validateSnapshotPayload(historical, owner);
      await expect(assertSnapshotWorkoutCalendars(db, current, historical))
        .rejects.toBeInstanceOf(WorkoutCalendarError);
      await expect(createDataSnapshot(db, owner, input, storage)).resolves.toMatchObject({
        ok: false, code: "snapshot_verification_failed",
      });
      expect(read).toHaveBeenCalledOnce();
      expect(storage.store.objects.size).toBe(0);
      expect(await db.select().from(schema.dataSnapshots)).toHaveLength(0);
      expect(await db.select().from(schema.auditLogs)).toHaveLength(0);
    } finally {
      read.mockRestore();
      changedDay.mockRestore();
    }

    await expect(createDataSnapshot(db, owner, input, storage)).resolves.toMatchObject({ ok: true });
    expect(storage.store.objects.size).toBe(1);
  } finally {
    await close();
  }
}, 30_000);
