import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import { historyImportBatches, importEvents, users, workoutSessions } from "@/db/schema";
import { createMigratedTestDatabase, type TestDatabase } from "../helpers/database";
import { previewHevyHistoryImportArchive, removeHevyHistoryImport } from "@/app/actions/hevy-import";
import { archiveWorkoutRecord, restoreArchiveOperation } from "@/services/archive";
import ImportPage from "@/app/(main)/program/import/page";

const mocks = vi.hoisted(() => ({
  db: null as unknown,
  userId: "",
  snapshot: vi.fn(),
}));
vi.mock("@/db", () => ({ getDb: async () => mocks.db }));
vi.mock("@/lib/user", () => ({ getCurrentUser: async () => ({ id: mocks.userId }) }));
vi.mock("@/services/snapshots", () => ({ createAutomaticSafetySnapshot: mocks.snapshot }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/components/import/program-text-entry", () => ({ ProgramTextEntry: () => null }));

describe("Hevy archive preview", () => {
  let database: TestDatabase;
  let owner: string;
  let other: string;
  let reads: number;
  beforeEach(async () => {
    database = await createMigratedTestDatabase();
    [owner, other] = (await database.db.insert(users).values([
      { email: "hevy-owner@example.com" },
      { email: "hevy-other@example.com" },
    ]).returning({ id: users.id })).map((row) => row.id);
    mocks.db = drizzle(database.client, { schema, logger: { logQuery() { reads += 1; } } });
    mocks.userId = owner;
    mocks.snapshot.mockReset().mockResolvedValue({ ok: true, snapshotId: crypto.randomUUID() });
    reads = 0;
  }, 30_000);
  afterEach(async () => database.close());

  async function createBatches(count: number, eventOwner = owner) {
    const events = await database.db.insert(importEvents).values(Array.from({ length: count }, () => ({
      userId: eventOwner,
      source: "csv" as const,
      status: "confirmed" as const,
      rawPayload: "synthetic file contents",
    }))).returning({ id: importEvents.id });
    return database.db.insert(historyImportBatches).values(events.map((event) => ({
      userId: owner,
      importEventId: event.id,
      source: "hevy",
      originalFilename: "synthetic-hevy.csv",
      fileHash: crypto.randomUUID(),
      timezone: "America/Toronto",
      status: "confirmed",
      summary: {
        workouts: 0, exerciseOccurrences: 0, sets: 0, warmupSets: 0,
        supersetGroups: 0, excludedExercises: 0, warnings: 1,
      },
    }))).returning({ id: historyImportBatches.id });
  }

  it("lists twenty imports with the same reads as one and loads just the requested preview", async () => {
    const [first] = await createBatches(1);
    const render = async () => renderToStaticMarkup(await ImportPage({
      params: Promise.resolve({}), searchParams: Promise.resolve({}),
    }));
    expect(await render()).toContain("Archive import");
    const oneBatchReads = reads;
    await createBatches(19);
    reads = 0;
    const html = await render();
    expect(html.match(/aria-label="synthetic-hevy\.csv"/g)).toHaveLength(20);
    expect(html).not.toContain("synthetic file contents");
    expect(reads).toBe(oneBatchReads);
    reads = 0;
    const result = await previewHevyHistoryImportArchive(first.id);
    expect(result).toMatchObject({ ok: true, preview: { warnings: 1, importBatches: 1 } });
    expect(reads).toBe(1);
    expect(mocks.snapshot).not.toHaveBeenCalled();
    expect(await database.db.query.archiveOperations.findMany()).toHaveLength(0);
  });

  it("refuses an equal-count swap of the active workout while the backup completes", async () => {
    const [batch] = await createBatches(1);
    const [hidden, visible] = await database.db.insert(workoutSessions).values(
      ["01", "02"].map((day) => ({
        userId: owner, importBatchId: batch.id, status: "completed" as const, source: "hevy",
        sourceWorkoutKey: crypto.randomUUID(), timezone: "UTC", localDate: `2026-08-${day}`,
        startedAt: new Date(`2026-08-${day}T11:00:00Z`), finishedAt: new Date(`2026-08-${day}T11:30:00Z`),
      })),
    ).returning({ id: workoutSessions.id });
    const archived = await archiveWorkoutRecord(database.db, owner, hidden.id);
    if (!archived.ok) throw new Error(archived.reason);
    const initial = await previewHevyHistoryImportArchive(batch.id);
    if (!initial.ok) throw new Error(initial.reason);
    expect(initial.preview).toMatchObject({ workouts: 1, previouslyArchivedWorkouts: 1 });

    await expect(removeHevyHistoryImport(batch.id, { ...initial.preview, membershipDigest: "" }))
      .resolves.toMatchObject({ ok: false });
    expect(mocks.snapshot).not.toHaveBeenCalled();

    let separateOperationId: string | undefined;
    mocks.snapshot.mockImplementationOnce(async () => {
      const restored = await restoreArchiveOperation(database.db, owner, archived.operationId);
      if (!restored.ok) throw new Error(restored.reason);
      const swapped = await archiveWorkoutRecord(database.db, owner, visible.id);
      if (!swapped.ok) throw new Error(swapped.reason);
      separateOperationId = swapped.operationId;
      return { ok: true, snapshotId: crypto.randomUUID() };
    });
    await expect(removeHevyHistoryImport(batch.id, initial.preview)).resolves.toMatchObject({ ok: false });
    const fresh = await previewHevyHistoryImportArchive(batch.id);
    if (!fresh.ok) throw new Error(fresh.reason);
    const { membershipDigest: before, ...beforeCounts } = initial.preview;
    const { membershipDigest: after, ...afterCounts } = fresh.preview;
    expect(afterCounts).toEqual(beforeCounts);
    expect(after).not.toEqual(before);
    expect(await database.db.query.workoutSessions.findFirst({
      where: eq(workoutSessions.id, hidden.id),
    })).toMatchObject({ archivedAt: null, archiveOperationId: null });

    // A retry with the obsolete preview must also stop before taking another backup.
    await expect(removeHevyHistoryImport(batch.id, initial.preview)).resolves.toMatchObject({ ok: false });
    expect(mocks.snapshot).toHaveBeenCalledTimes(1);
    const accepted = await removeHevyHistoryImport(batch.id, fresh.preview);
    if (!accepted.ok) throw new Error(accepted.reason);
    expect(accepted.counts).toEqual(afterCounts);
    expect(await database.db.query.workoutSessions.findFirst({
      where: eq(workoutSessions.id, hidden.id),
    })).toMatchObject({ archiveOperationId: accepted.operationId });
    expect(await database.db.query.workoutSessions.findFirst({
      where: eq(workoutSessions.id, visible.id),
    })).toMatchObject({ archiveOperationId: separateOperationId });
  });

  it("blocks invalid and cross-owner rows and rechecks the selected counts after backup", async () => {
    const [batch] = await createBatches(1);
    const [mixed] = await createBatches(1, other);
    await expect(previewHevyHistoryImportArchive("bad")).resolves.toMatchObject({ ok: false });
    expect(reads).toBe(0);
    await expect(previewHevyHistoryImportArchive(mixed.id)).resolves.toMatchObject({ ok: false });
    const result = await previewHevyHistoryImportArchive(batch.id);
    if (!result.ok) throw new Error(result.reason);
    mocks.userId = other;
    await expect(previewHevyHistoryImportArchive(batch.id)).resolves.toMatchObject({ ok: false });
    await expect(removeHevyHistoryImport(batch.id, result.preview)).resolves.toMatchObject({ ok: false });
    mocks.userId = owner;
    await expect(removeHevyHistoryImport(batch.id, { ...result.preview, warnings: 0 }))
      .resolves.toMatchObject({ ok: false });
    expect(mocks.snapshot).not.toHaveBeenCalled();

    mocks.snapshot.mockImplementationOnce(async () => {
      await database.db.insert(workoutSessions).values({
        userId: owner, importBatchId: batch.id, status: "completed", source: "hevy",
        sourceWorkoutKey: crypto.randomUUID(), timezone: "UTC", localDate: "2026-08-01",
        startedAt: new Date("2026-08-01T11:00:00Z"), finishedAt: new Date("2026-08-01T11:30:00Z"),
      });
      return { ok: true, snapshotId: crypto.randomUUID() };
    });
    await expect(removeHevyHistoryImport(batch.id, result.preview)).resolves.toMatchObject({ ok: false });
    expect(await database.db.query.archiveOperations.findMany()).toHaveLength(0);
    const fresh = await previewHevyHistoryImportArchive(batch.id);
    if (!fresh.ok) throw new Error(fresh.reason);
    expect(fresh.preview.workouts).toBe(1);
    await expect(removeHevyHistoryImport(batch.id, fresh.preview)).resolves.toMatchObject({ ok: true });
    await expect(previewHevyHistoryImportArchive(batch.id)).resolves.toMatchObject({ ok: false });
    expect(await database.db.query.archiveOperations.findMany()).toHaveLength(1);
    expect(await database.db.query.historyImportBatches.findFirst({
      where: eq(historyImportBatches.id, mixed.id),
    })).toMatchObject({ archivedAt: null });
  });
});
