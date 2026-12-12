import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { expect, it } from "vitest";
import { checkedJournal, migrationBatch } from "../../scripts/lib/migration-journal.mjs";
import * as schema from "@/db/schema";
import { archiveActivityRecord } from "@/services/archive";
import {
  authenticatePermanentDeleteGrant,
  createPermanentDeleteGrant,
  getPermanentDeletePreview,
  getValidPermanentDeleteGrant,
  permanentlyDeleteArchiveOperation,
  PERMANENT_DELETE_CONFIRMATION,
} from "@/services/permanent-delete";
import { getSnapshotRestorePreview, restoreDataSnapshot } from "@/services/snapshot-restore";
import { MemorySnapshotObjectStore } from "@/services/snapshot-store";
import { createDataSnapshot } from "@/services/snapshots";
import { createTestDatabaseAtMigration } from "../helpers/database";

it("refuses unguarded deletion before 0088 and restores the exact protected copy after upgrade", async () => {
  const database = await createTestDatabaseAtMigration("0087_timed_per_side_prescriptions");
  const { client, db } = database;
  try {
    const [{ id: owner }] = await db.insert(schema.users).values({ email: "upgrade@example.com" }).returning();
    await db.insert(schema.userProfiles).values({ userId: owner, unit: "lb", timezone: "America/Toronto" });
    const [activity] = await db.insert(schema.healthActivities).values({
      userId: owner, activityType: "walk", title: "Synthetic walk",
      startedAt: new Date("2026-01-01T12:00:00Z"), timezone: "America/Toronto",
      durationSeconds: 900, source: "manual", fingerprint: crypto.randomUUID(),
    }).returning();
    const archive = await archiveActivityRecord(db, owner, activity.id);
    if (!archive.ok) throw new Error(archive.reason);
    const { operationId } = archive;
    const recovery = {
      store: new MemorySnapshotObjectStore(), appVersion: "synthetic-upgrade",
      keyring: { currentVersion: "v1", resolve: () => Buffer.alloc(32, 12) },
    };
    async function protect() {
      const copy = await createDataSnapshot(db, owner, {
        name: "Before deletion", reason: "pre_permanent_delete", sourceOperationId: operationId,
      }, recovery);
      if (!copy.ok) throw new Error(copy.reason);
      return copy.snapshotId;
    }
    const execute = (token: string, snapshotId: string) => permanentlyDeleteArchiveOperation(
      db, owner, operationId, token, PERMANENT_DELETE_CONFIRMATION, snapshotId,
    );
    const oldCopy = await protect();

    // Model two grants written by the old app, one still awaiting provider authentication.
    const now = new Date();
    const pending = crypto.randomUUID();
    const approved = crypto.randomUUID();
    for (const token of [pending, approved]) {
      await db.insert(schema.permanentDeleteGrants).values({
        userId: owner, operationId, provider: "github",
        tokenHash: createHash("sha256").update(token).digest("hex"),
        preview: sql`permanent_delete_archive_preview(${owner}::uuid, ${operationId}::uuid)`,
        requestedAt: now, authenticatedAt: token === pending ? null : now,
        expiresAt: new Date(now.getTime() + 600_000),
      });
    }
    expect.soft(await getPermanentDeletePreview(db, owner, operationId)).toBeNull();
    expect.soft((await createPermanentDeleteGrant(db, owner, operationId, "dev-login", now)).ok).toBe(false);
    expect.soft((await authenticatePermanentDeleteGrant(db, owner, operationId, pending, "github", now)).ok).toBe(false);
    expect.soft(await getValidPermanentDeleteGrant(db, owner, operationId, approved, {
      lastProviderSignInAt: now.getTime(), lastAuthProvider: "github",
    })).toBeUndefined();
    expect.soft((await execute(approved, oldCopy)).ok).toBe(false);
    expect(await db.select().from(schema.healthActivities)).toMatchObject([{ id: activity.id }]);
    expect(await db.select().from(schema.permanentDeleteGrants)).toHaveLength(2);

    // Exercise the same journal lock, exact prefix checks and statements as the upgrade runner.
    const migrationsFolder = "./src/db/migrations";
    const { entries } = JSON.parse(await readFile(migrationsFolder + "/meta/_journal.json", "utf8"));
    const journal = checkedJournal(entries, readMigrationFiles({ migrationsFolder }));
    const index = entries.findIndex(({ tag }: { tag: string }) => tag === "0088_permanent_delete_scope_guard");
    const batch = migrationBatch({
      query: (statement: string, params?: unknown[]) => ({ statement, params }),
    }, journal, index);
    await client.transaction(async (tx) => {
      for (const { statement, params } of batch) await tx.query(statement, params);
    });
    expect(await getPermanentDeletePreview(db, owner, operationId)).toMatchObject({
      scopeDigest: expect.stringMatching(/^[a-f0-9]{64}$/), blockers: [],
    });
    expect((await execute(approved, oldCopy)).ok).toBe(false);
    const fresh = await createPermanentDeleteGrant(db, owner, operationId, "dev-login", new Date());
    if (!fresh.ok) throw new Error(fresh.reason);
    const snapshotId = await protect();
    expect(await execute(fresh.token, snapshotId)).toMatchObject({ ok: true });
    expect(await db.select().from(schema.healthActivities)).toHaveLength(0);
    const preview = await getSnapshotRestorePreview(db, owner, snapshotId, "full", recovery);
    const restored = await restoreDataSnapshot(db, owner, {
      snapshotId, scope: "full", confirmation: "RESTORE", previewFingerprint: preview.fingerprint,
    }, recovery);
    if (!restored.ok) throw new Error(restored.reason);
    expect(await db.select().from(schema.healthActivities)).toMatchObject([
      { id: activity.id, archiveOperationId: operationId, title: activity.title },
    ]);
  } finally {
    await database.close();
  }
}, 30_000);
