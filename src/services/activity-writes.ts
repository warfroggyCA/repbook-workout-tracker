import { createHash } from "node:crypto";
import { and, eq, getTableColumns, isNull, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Db } from "@/db";
import { databaseConstraint, resultRows } from "@/db/result";
import { auditLogs, healthActivities } from "@/db/schema";
import type { ActivityIntensity, ActivityReview, ActivityType } from "@/lib/activities";
import type { NormalizedActivity } from "./activities";

export type ActivityWriteResult =
  | { ok: true; id: string; changed: boolean; versionId: string | null }
  | { ok: false; reason: string; conflict?: ActivityReview };

export type ActivityEdit = {
  clientMutationId: string;
  expectedRevision: string;
};

// Keep PostgreSQL microseconds and make the digest independent of the connection's
// display timezone. Include non-form fields so a changed source or restore is visible.
export function activityRevisionSql(name: "ha" | "created" | "updated") {
  const row = sql.identifier(name);
  return sql<string>`encode(sha256(convert_to(jsonb_build_array(
    to_jsonb(${row}) - ARRAY['created_at', 'updated_at', 'started_at', 'archived_at'],
    extract(epoch FROM ${row}.created_at), extract(epoch FROM ${row}.updated_at),
    extract(epoch FROM ${row}.started_at), extract(epoch FROM ${row}.archived_at)
  )::text, 'UTF8')), 'hex')`;
}

export async function getEditableActivity(
  db: Db, userId: string, id: string,
): Promise<ActivityReview | null> {
  const ha = alias(healthActivities, "ha");
  const [row] = await db.select({
    ...getTableColumns(ha),
    revision: activityRevisionSql("ha"),
  }).from(ha).where(and(
    eq(ha.id, id), eq(ha.userId, userId), eq(ha.source, "manual"), isNull(ha.archivedAt),
  ));
  if (!row) return null;
  const original = row.originalMetrics ?? {};
  const { distanceValue, distanceUnit, elevationValue, elevationUnit } = original;
  const hasDistance = typeof distanceValue === "number" &&
    (distanceUnit === "km" || distanceUnit === "mi") &&
    (distanceUnit === "mi" ? distanceValue * 1.609344 : distanceValue) === row.distanceKm;
  const hasElevation = typeof elevationValue === "number" &&
    (elevationUnit === "m" || elevationUnit === "ft") &&
    (elevationUnit === "ft" ? elevationValue * 0.3048 : elevationValue) === row.elevationGainM;
  // Never attach a surviving original unit to an already converted number.
  // The editor can show the stored metric value while leaving both facts intact.
  return {
    revision: row.revision,
    measurementWarning:
      (!hasDistance && (distanceUnit != null || distanceValue != null || row.distanceKm != null)) ||
      (!hasElevation && (elevationUnit != null || elevationValue != null || row.elevationGainM != null)),
    values: {
      activityType: row.activityType as ActivityType,
      title: row.title,
      startedAtISO: row.startedAt.toISOString(),
      timezone: row.timezone,
      durationSeconds: row.durationSeconds,
      distanceValue: hasDistance ? distanceValue : row.distanceKm,
      distanceUnit: hasDistance ? distanceUnit : "km",
      intensity: row.intensity as ActivityIntensity | null,
      elevationValue: hasElevation ? elevationValue : row.elevationGainM,
      elevationUnit: hasElevation ? elevationUnit : "m",
      averageHeartRateBpm: row.averageHeartRateBpm,
      energyKcal: row.energyKcal,
      notes: row.notes,
    },
  };
}

export function activityReceipt(
  clientMutationId: string, values: NormalizedActivity,
  edit?: { id: string; expectedRevision: string },
) {
  const action = edit ? "activity.update" : "activity.create";
  return {
    action,
    key: `activity.save:${clientMutationId}`,
    edit,
    commandHash: createHash("sha256")
      .update(JSON.stringify([action, edit?.id, edit?.expectedRevision, values]))
      .digest("hex"),
  };
}

type Receipt = ReturnType<typeof activityReceipt>;

async function replay(
  db: Db, userId: string, request: Receipt,
): Promise<ActivityWriteResult | null> {
  const [audit] = await db.select({
    action: auditLogs.action, entityType: auditLogs.entityType, id: auditLogs.entityId,
    hash: sql<string>`${auditLogs.causeRef}->>'commandHash'`,
    revision: sql<string>`${auditLogs.causeRef}->>'revision'`,
    versionId: sql<string | null>`${auditLogs.causeRef}->>'versionId'`,
  }).from(auditLogs).where(and(
    eq(auditLogs.userId, userId), eq(auditLogs.idempotencyKey, request.key),
  ));
  if (!audit) return null;
  if (audit.action !== request.action || audit.entityType !== "health_activity" ||
      !audit.id || audit.hash !== request.commandHash ||
      (request.edit && request.edit.id !== audit.id)) {
    return { ok: false, reason: "This save was already used for different details. Check History before trying again." };
  }
  // An audit can outlive an archive, a correction or a snapshot restore.
  const current = await getEditableActivity(db, userId, audit.id);
  if (!current || current.revision !== audit.revision) {
    return { ok: false, reason: "This save went through, but the activity has changed since then. Check History before editing again." };
  }
  return {
    ok: true, id: audit.id, changed: !request.edit || !!audit.versionId, versionId: audit.versionId,
  };
}

export async function executeActivityWrite(
  db: Db, userId: string, fingerprint: string, request: Receipt, statement: SQL,
): Promise<ActivityWriteResult> {
  const previous = await replay(db, userId, request);
  if (previous) return previous;
  try {
    const [row] = resultRows(await db.execute(statement));
    if (row) {
      return {
        ok: true, id: String(row.id), changed: Boolean(row.changed),
        versionId: row.version_id ? String(row.version_id) : null,
      };
    }
  } catch (error) {
    const constraint = databaseConstraint(error);
    if (constraint !== "audit_logs_idempotency_uq" &&
        constraint !== "health_activities_manual_fingerprint_uq") throw error;
  }

  // A competing writer can commit after the first read. Use a fresh statement
  // snapshot to distinguish its receipt from an unrelated duplicate or edit.
  const concurrent = await replay(db, userId, request);
  if (concurrent) return concurrent;
  if (request.edit) {
    const current = await getEditableActivity(db, userId, request.edit.id);
    if (!current) return { ok: false, reason: "This activity is no longer available to edit. Check History or Archive." };
    if (current.revision !== request.edit.expectedRevision) {
      return { ok: false, reason: "This activity changed while you were editing. Your changes are still here.", conflict: current };
    }
  }
  const duplicate = await db.query.healthActivities.findFirst({
    where: and(
      eq(healthActivities.userId, userId), eq(healthActivities.source, "manual"),
      eq(healthActivities.fingerprint, fingerprint),
    ),
    columns: { id: true, archivedAt: true },
  });
  if (duplicate && duplicate.id !== request.edit?.id) {
    return {
      ok: false,
      reason: duplicate.archivedAt
        ? "That activity is already recorded in Archive. Restore it instead of creating a duplicate."
        : "That activity is already recorded. Open the existing record to make changes.",
    };
  }
  return { ok: false, reason: "The activity could not be saved. Check History and try again." };
}

export async function createActivityWithAudit(
  db: Db, userId: string, values: NormalizedActivity, clientMutationId: string,
): Promise<ActivityWriteResult> {
  const request = activityReceipt(clientMutationId, values);
  const insert = db.insert(healthActivities).values({ userId, ...values })
    .onConflictDoNothing().returning();
  return executeActivityWrite(db, userId, values.fingerprint, request, sql`
    WITH created AS ${insert}, audited AS (
      INSERT INTO audit_logs (
        user_id, actor_type, action, entity_type, entity_id, summary, cause_ref, idempotency_key
      )
      SELECT created.user_id, 'user', 'activity.create', 'health_activity', created.id::text,
        ${`Recorded manual ${values.activityType} activity from ${values.startedAt.toISOString()}`},
        jsonb_build_object('commandHash', ${request.commandHash}::text,
                           'revision', ${activityRevisionSql("created")}),
        ${request.key}
      FROM created
      RETURNING entity_id
    )
    SELECT entity_id AS id, TRUE AS changed FROM audited
  `);
}
