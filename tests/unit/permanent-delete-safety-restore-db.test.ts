import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import * as schema from "@/db/schema";
import { archiveWorkoutRecord, restoreArchiveOperation } from "@/services/archive";
import {
  createPermanentDeleteGrant,
  permanentlyDeleteArchiveOperation,
  PERMANENT_DELETE_CONFIRMATION,
} from "@/services/permanent-delete";
import { completeWorkoutSession } from "@/services/session-lifecycle";
import { MemorySnapshotObjectStore } from "@/services/snapshot-store";
import { createDataSnapshot } from "@/services/snapshots";
import { correctCompletedWorkoutActiveDuration } from "@/services/workout-timing-corrections";
import { createMigratedTestDatabase } from "../helpers/database";
import { logWorkoutSet } from "../helpers/log-workout-set";

import { captureUserSnapshot, type CanonicalSnapshotPayload } from "@/services/snapshot-capture";
import { getSnapshotRestorePreview, restoreDataSnapshot, validateSnapshotPayload } from "@/services/snapshot-restore";

type Row = Record<string, unknown>;

function expectInvalidCopy(
  copy: CanonicalSnapshotPayload,
  userId: string,
  change: (tables: Record<string, Row[]>) => void,
) {
  const changed = structuredClone(copy);
  change(changed.tables as Record<string, Row[]>);
  expect(() => validateSnapshotPayload(changed, userId)).toThrow();
}

it.each([
  { flow: "Archive", correctDuration: false },
  { flow: "Archive", correctDuration: true },
  { flow: "history", correctDuration: true },
  { flow: "full", correctDuration: false },
] as const)(
  "recovers a finished workout from the $flow safety copy (duration corrected: $correctDuration)",
  async ({ flow, correctDuration }) => {
    const { db, close } = await createMigratedTestDatabase();
    try {
      const storage = {
        store: new MemorySnapshotObjectStore(),
        appVersion: "synthetic",
        keyring: { currentVersion: "v1", resolve: () => Buffer.alloc(32, 11) },
      };
      const timezone = "America/Toronto";
      const [{ id: userId }] = await db.insert(schema.users).values({
        email: "restore-finish@example.test",
      }).returning();
      await db.insert(schema.userProfiles).values({ userId, unit: "lb", timezone });
      const [{ id: exerciseId }] = await db.insert(schema.exercises).values({
        userId, name: "Archive Squat", movementPattern: "squat", primaryMuscles: ["quadriceps"],
        loadType: "dumbbell", metricType: "weight_reps", loadSemantics: "total",
      }).returning();
      const early = await createDataSnapshot(db, userId, { name: "Before workout", reason: "manual" }, storage);
      if (!early.ok) throw new Error(early.reason);
      const [{ id: sessionId }] = await db.insert(schema.workoutSessions).values({
        userId, templateName: "Archive workout", status: "in_progress", timezone,
        localDate: "2026-08-16", startedAt: new Date("2026-08-16T14:00:00Z"),
      }).returning();
      const [{ id: sessionExerciseId }] = await db.insert(schema.sessionExercises).values({
        sessionId, exerciseId, orderIdx: 0, targetSets: 1,
      }).returning();
      const [occurrence] = await db.insert(schema.sessionOccurrences).values({
        sessionId, sessionExerciseId, kind: "working_set", origin: "planned",
        sequenceIdx: 0, kindOrdinal: 0, plannedExerciseId: exerciseId, outcome: "pending",
      }).returning();
      const logged = await logWorkoutSet(db, userId, {
        sessionExerciseId, occurrenceId: occurrence.id, expectedOccurrenceRevision: occurrence.revision,
        setNo: 1, weight: 50, weightUnit: "lb", reps: 8, clientKey: crypto.randomUUID(),
      }, { now: () => new Date("2026-08-16T14:30:00Z") });
      expect(logged.outcome).toBe("saved");
      const user = {
        id: userId,
        coachingPrefs: {
          aggressiveness: "moderate" as const, deloadSuggestions: true,
          substitutionSuggestions: true, weeklyReview: true,
        },
      };
      await expect(completeWorkoutSession(db, user, { sessionId }, {
        now: () => new Date("2026-08-16T15:00:00Z"),
      })).resolves.toMatchObject({ outcome: "completed" });
      const [finished] = await db.select().from(schema.workoutSessions);
      // A supported UUIDv7 correction must survive both deletion and restore.
      const correctionId = "018f0000-0001-7000-8000-000000000077";
      const beforeCorrection = correctDuration ? await createDataSnapshot(db, userId, {
        name: "After Finish", reason: "manual",
      }, storage) : null;
      if (beforeCorrection && !beforeCorrection.ok) throw new Error(beforeCorrection.reason);
      if (correctDuration) {
        await expect(correctCompletedWorkoutActiveDuration(db, userId, {
          sessionId, clientMutationId: correctionId, expectedHistoryRevision: finished.historyRevision,
          expected: {
            activeDurationSemanticsVersion: finished.activeDurationSemanticsVersion,
            activeDurationSeconds: finished.activeDurationSeconds,
            activeDurationBasis: finished.activeDurationBasis,
          },
          decision: { basis: "owner_reported", activeDurationSeconds: 2_700 },
        }, new Date("2026-08-16T16:00:00Z"))).resolves.toMatchObject({
          ok: true, outcome: "corrected", versionId: correctionId,
        });
      }
      const audits = () => db.query.auditLogs.findMany({
        where: eq(schema.auditLogs.entityId, sessionId),
      });
      const evidence = await audits();
      expect(evidence).toContainEqual(expect.objectContaining({
        action: "session.complete",
        causeRef: expect.objectContaining({ finishCommandHash: expect.stringMatching(/^[0-9a-f]{64}$/) }),
      }));
      if (correctDuration) {
        expect(evidence).toContainEqual(expect.objectContaining({ action: "workout_session.duration_correction" }));
      }

      const capture = () => captureUserSnapshot(db, userId, new Date(), "synthetic");
      if (flow !== "Archive") {
        const plan = await getSnapshotRestorePreview(db, userId, early.snapshotId, flow, storage);
        expect(plan.requiresFullRestore).toBe(false);
        const restored = await restoreDataSnapshot(db, userId, {
          snapshotId: early.snapshotId.toUpperCase(), scope: flow, previewFingerprint: plan.fingerprint,
          confirmation: "RESTORE",
        }, storage);
        if (!restored.ok) throw new Error(restored.reason);
        expect(await db.select().from(schema.workoutSessions)).toEqual([]);
        expect(await audits()).toEqual(expect.arrayContaining(evidence));
        const outside = await capture();
        validateSnapshotPayload(outside, userId);
        for (const action of ["snapshot.restore", "snapshot.retained_workout_evidence"]) {
          expectInvalidCopy(outside, userId, tables => {
            tables.audit_logs = tables.audit_logs.filter(row => row.action !== action);
          });
        }
        expectInvalidCopy(outside, userId, tables => {
          const marker = tables.audit_logs.find(row => row.action === "snapshot.retained_workout_evidence")!;
          (marker.cause_ref as Row).sourceSnapshotId = crypto.randomUUID();
        });
        expectInvalidCopy(outside, userId, tables => {
          const receipt = tables.audit_logs.find(row => row.action === "session.complete")!;
          (receipt.cause_ref as Row).finishCommandHash = "a".repeat(64);
        });
        if (correctDuration) {
          expectInvalidCopy(outside, userId, tables => {
            tables.record_versions = [];
          });
        }
        if (beforeCorrection?.ok) {
          // The older copy omits a later timing receipt. There is no current
          // workout on which the normal in-place transition could be based.
          await expect(getSnapshotRestorePreview(db, userId, beforeCorrection.snapshotId, flow, storage))
            .rejects.toThrow(/after the workout was finished or corrected/);
          const conflict = await restoreDataSnapshot(db, userId, {
            snapshotId: beforeCorrection.snapshotId, scope: flow, previewFingerprint: plan.fingerprint,
            confirmation: "RESTORE",
          }, storage);
          expect(conflict).toMatchObject({ ok: false, reason: expect.stringContaining("after the workout") });
          expect(await db.select().from(schema.workoutSessions)).toEqual([]);
        }
        const undo = await getSnapshotRestorePreview(
          db, userId, restored.safetySnapshotId, flow, storage,
        );
        const reversed = await restoreDataSnapshot(db, userId, {
          snapshotId: restored.safetySnapshotId, scope: flow, previewFingerprint: undo.fingerprint,
          confirmation: "RESTORE",
        }, storage);
        expect(reversed).toMatchObject({ ok: true, scope: flow });
        expect(await db.select().from(schema.workoutSessions)).toMatchObject([{
          id: sessionId, status: "completed", archiveOperationId: null,
          activeDurationSeconds: correctDuration ? 2_700 : finished.activeDurationSeconds,
        }]);
        expect(await audits()).toEqual(expect.arrayContaining(evidence));
        validateSnapshotPayload(await capture(), userId);
        return;
      }

      const archived = await archiveWorkoutRecord(db, userId, sessionId);
      if (!archived.ok) throw new Error(archived.reason);
      const { operationId } = archived;
      const now = new Date();
      const grant = await createPermanentDeleteGrant(db, userId, operationId, "dev-login", now, now);
      if (!grant.ok) throw new Error(grant.reason);
      const safety = await createDataSnapshot(db, userId, {
        name: "Before deletion", reason: "pre_permanent_delete", sourceOperationId: operationId,
      }, storage);
      if (!safety.ok) throw new Error(safety.reason);
      const removed = await permanentlyDeleteArchiveOperation(
        db, userId, operationId, grant.token, PERMANENT_DELETE_CONFIRMATION, safety.snapshotId,
      );
      if (!removed.ok) throw new Error(removed.reason);
      expect(await db.select().from(schema.workoutSessions)).toEqual([]);
      expect(await db.select().from(schema.completedSets)).toEqual([]);
      expect(await audits()).toEqual(expect.arrayContaining(evidence));
      if (correctDuration) {
        expect(await db.query.recordVersions.findFirst({
          where: eq(schema.recordVersions.id, correctionId),
        })).toBeUndefined();
      }

      // Preview validates both the saved copy and the live account left after deletion.
      const preview = await getSnapshotRestorePreview(db, userId, safety.snapshotId, "full", storage);
      expect(preview.tables.find((table) => table.table === "workout_sessions")).toMatchObject({ added: 1 });
      const next = await createDataSnapshot(db, userId, {
        name: "After deletion", reason: "manual",
      }, storage);
      if (!next.ok) throw new Error(next.reason);
      await getSnapshotRestorePreview(db, userId, next.snapshotId, "full", storage);

      const afterDeletion = await capture();
      validateSnapshotPayload(afterDeletion, userId);
      expectInvalidCopy(afterDeletion, userId, tables => {
        tables.audit_logs = tables.audit_logs.filter(row => row.action !== "archive.permanent_delete");
      });
      expectInvalidCopy(afterDeletion, userId, tables => {
        tables.archive_operations[0].status = "active";
      });
      expectInvalidCopy(afterDeletion, userId, tables => {
        const member = tables.archive_operation_records.find(row => row.entity_type === "workout_session")!;
        member.entity_id = crypto.randomUUID();
      });
      expectInvalidCopy(afterDeletion, userId, tables => {
        const receipt = tables.audit_logs.find(row => row.action === "session.complete")!;
        (receipt.cause_ref as Row).completionReason = "not-recorded";
      });
      expectInvalidCopy(afterDeletion, userId, tables => {
        const audit = tables.audit_logs.find(row => row.action === "archive.permanent_delete")!;
        (audit.cause_ref as Row).archiveOperationId = crypto.randomUUID();
      });
      if (correctDuration) {
        expectInvalidCopy(afterDeletion, userId, tables => {
          const audit = tables.audit_logs.find(row => row.action === "workout_session.duration_correction")!;
          tables.audit_logs.push({ ...audit, id: crypto.randomUUID() });
        });
        expectInvalidCopy(afterDeletion, userId, tables => {
          const audit = tables.audit_logs.find(row => row.action === "workout_session.duration_correction")!;
          tables.audit_logs.push({
            ...audit, id: crypto.randomUUID(),
            cause_ref: { ...audit.cause_ref as Row, versionId: crypto.randomUUID() },
          });
        });
      }

      // History-only would otherwise put an archived workout under a deleted
      // action. It must stop before even making a safety copy.
      const copies = await db.select({ id: schema.dataSnapshots.id }).from(schema.dataSnapshots);
      const history = await getSnapshotRestorePreview(db, userId, safety.snapshotId, "history", storage);
      expect(history.requiresFullRestore).toBe(true);
      const held = await restoreDataSnapshot(db, userId, {
        snapshotId: safety.snapshotId, scope: "history", previewFingerprint: history.fingerprint,
        confirmation: "RESTORE",
      }, storage);
      expect(held).toMatchObject({ ok: false, reason: expect.stringContaining("full restore") });
      expect(await db.select().from(schema.workoutSessions)).toEqual([]);
      expect(await db.select({ id: schema.dataSnapshots.id }).from(schema.dataSnapshots)).toHaveLength(copies.length);
      expect(preview.bringsBackArchivedItems).toBe(true);

      const restored = await restoreDataSnapshot(db, userId, {
        snapshotId: safety.snapshotId, scope: "full",
        previewFingerprint: preview.fingerprint, confirmation: "RESTORE",
      }, storage);
      expect(restored).toMatchObject({ ok: true, scope: "full" });
      expect(await db.select().from(schema.workoutSessions)).toMatchObject([{
        id: sessionId, status: "completed", archiveOperationId: operationId, archivedAt: expect.any(Date),
        activeDurationSeconds: correctDuration ? 2_700 : finished.activeDurationSeconds,
      }]);
      expect(await db.select().from(schema.completedSets)).toMatchObject([{
        sessionExerciseId, weight: 50, weightUnit: "lb", reps: 8,
      }]);
      const restoredEvidence = await audits();
      expect(restoredEvidence).toEqual(expect.arrayContaining(evidence));
      expect(restoredEvidence.filter((row) => row.action === "session.complete")).toHaveLength(1);
      if (correctDuration) {
        expect(await db.query.recordVersions.findFirst({
          where: eq(schema.recordVersions.id, correctionId),
        })).toMatchObject({ action: "workout_session.duration_correction", entityId: sessionId });
      }
      expect((await db.query.archiveOperations.findFirst())?.status).toBe("active");
      expect(await restoreArchiveOperation(db, userId, operationId)).toMatchObject({ ok: true });
      expect(await db.select().from(schema.workoutSessions)).toMatchObject([{
        id: sessionId, status: "completed", archivedAt: null, archiveOperationId: null,
      }]);
      validateSnapshotPayload(await capture(), userId);
    } finally {
      await close();
    }
  },
  45_000,
);
