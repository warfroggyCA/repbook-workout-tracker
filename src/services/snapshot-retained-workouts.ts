import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { canonicalJson, sha256Hex } from "@/services/snapshot-crypto";

type Row = Record<string, unknown>;
type Scope = "full" | "history";
const uuid = z.string().uuid();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const retainedAction = "snapshot.retained_workout_evidence";

export class SnapshotReceiptConflict extends Error {
  constructor() {
    super("This copy conflicts with saved workout details. Choose a backup made after the workout was finished or corrected.");
  }
}

const deletion = z.object({
  archiveOperationId: uuid,
  grantId: uuid,
  safetySnapshotId: uuid,
  preview: z.object({
    operationId: uuid,
    // Archive actions before 0088 did not record a scope digest.
    scopeDigest: digest.optional(),
    blockers: z.array(z.unknown()).length(0),
    deleteCounts: z.object({
      workoutSessions: z.number().int().positive(),
      recordVersions: z.number().int().nonnegative(),
    }),
    preservedCounts: z.object({ archiveMembership: z.number().int().positive() }),
  }),
});

const restore = z.object({
  scope: z.enum(["full", "history"]),
  sourceSnapshotId: uuid,
  safetySnapshotId: uuid,
});

function restoreKey(audit: Row, owner: string) {
  if (audit.user_id !== owner || audit.actor_type !== "user" ||
      audit.entity_type !== "data_snapshot" || typeof audit.created_at !== "string") return null;
  const cause = restore.safeParse(audit.cause_ref);
  if (!cause.success || cause.data.sourceSnapshotId !== audit.entity_id) return null;
  return canonicalJson([audit.created_at, cause.data]);
}

// A restore keeps destination-only audits and timing versions in the account.
// Only a companion receipt from that same restore can explain why a particular
// Finish or timing command now has no workout. Never infer this from date order.
function restoreProofs(audits: Row[], owner: string) {
  const keys = new Set(audits.filter(a => a.action === "snapshot.restore")
    .map(a => restoreKey(a, owner)).filter(key => key !== null));
  const hashes = new Set<string>();
  for (const audit of audits) {
    if (audit.action !== retainedAction) continue;
    const key = restoreKey(audit, owner);
    if (key === null || !keys.has(key)) continue;
    const receipts = z.object({ retainedAuditHashes: z.array(digest) }).safeParse(audit.cause_ref);
    if (receipts.success) {
      for (const hash of receipts.data.retainedAuditHashes) hashes.add(hash);
    }
  }
  return hashes;
}

function auditDigest(audit: Row, versionPresent: boolean) {
  // Bind the immutable command and whether its timing version survived.
  // Timestamp formatting can differ between database connections.
  return sha256Hex(Buffer.from(canonicalJson([
    audit.user_id, audit.id, audit.actor_type, audit.entity_type,
    audit.entity_id, audit.action, audit.cause_ref, versionPresent,
  ])));
}

// Permanent deletion deliberately preserves the Archive membership and audit
// trail. Require the transaction's own deletion receipt and exact member counts.
// A missing parent, a generic restore log, or a deleted status alone is no proof.
function deletedWorkouts(owner: string, operations: Row[], members: Row[], audits: Row[]) {
  const deleted = new Map<string, {
    at: string;
    members: number;
    workouts: Set<string>;
    invalid: boolean;
    receipt?: z.infer<typeof deletion>;
  }>();
  for (const op of operations) {
    if (op.user_id === owner && op.status === "deleted" && op.restored_at === null &&
        typeof op.id === "string" && typeof op.deleted_at === "string" &&
        Number.isFinite(Date.parse(op.deleted_at))) {
      deleted.set(op.id, {
        at: op.deleted_at, members: 0, workouts: new Set(), invalid: deleted.has(op.id),
      });
    }
  }
  for (const member of members) {
    const op = deleted.get(String(member.operation_id));
    if (!op) continue;
    op.members++;
    if (member.user_id !== owner) op.invalid = true;
    if (member.entity_type !== "workout_session") continue;
    const id = uuid.safeParse(member.entity_id);
    if (!id.success || op.workouts.has(id.data)) op.invalid = true;
    else op.workouts.add(id.data);
  }
  for (const audit of audits) {
    if (audit.action !== "archive.permanent_delete" || audit.user_id !== owner ||
        audit.entity_type !== "archive_operation" || audit.actor_type !== "user") continue;
    const op = deleted.get(String(audit.entity_id));
    // Restoring an earlier copy of an Archive action can leave older receipts.
    if (!op || audit.created_at !== op.at || !op.workouts.size) continue;
    const cause = deletion.safeParse(audit.cause_ref);
    if (!cause.success || op.receipt || cause.data.archiveOperationId !== audit.entity_id ||
        cause.data.preview.operationId !== audit.entity_id) op.invalid = true;
    else op.receipt = cause.data;
  }
  const result = new Map<string, { remaining: number }>();
  for (const op of deleted.values()) {
    if (op.invalid || !op.receipt) continue;
    const { deleteCounts, preservedCounts } = op.receipt.preview;
    if (preservedCounts.archiveMembership !== op.members ||
        deleteCounts.workoutSessions !== op.workouts.size) continue;
    // All members share one upper bound. Two different version IDs cannot
    // both be justified by an operation which removed only one version.
    const budget = { remaining: deleteCounts.recordVersions };
    for (const id of op.workouts) result.set(id, budget);
  }
  return result;
}

export function retainedWorkoutCheck(
  owner: string, operations: Row[], members: Row[], audits: Row[],
) {
  let removed: ReturnType<typeof deletedWorkouts> | undefined;
  let restored: Set<string> | undefined;
  return (audit: Row, versionPresent: boolean) => {
    if (audit.user_id !== owner || audit.actor_type !== "user" ||
        audit.entity_type !== "workout_session" || !uuid.safeParse(audit.entity_id).success ||
        !uuid.safeParse(audit.id).success) return false;
    const timing = audit.action !== "session.complete";
    if (timing && !uuid.safeParse((audit.cause_ref as Row | null)?.versionId).success) return false;
    restored ??= restoreProofs(audits, owner);
    if (restored.has(auditDigest(audit, versionPresent))) return true;
    removed ??= deletedWorkouts(owner, operations, members, audits);
    const budget = removed.get(String(audit.entity_id));
    if (versionPresent || !budget) return false;
    if (timing && --budget.remaining < 0) return false;
    return true;
  };
}

// Plan only for commands already validated against the current capture. The
// database merges matching commands for present workouts. Never restore a
// workout into a state that contradicts its immutable Finish or correction.
export function retainedHashesForRestore(input: {
  owner: string;
  currentAudits: Row[];
  currentVersionIds: Set<string>;
  currentWorkoutIds: Set<string>;
  desiredWorkouts: Row[];
  desiredAudits: Row[];
  versionId: (audit: Row) => string | null;
  timingActions: ReadonlySet<string>;
}) {
  const desiredWorkouts = new Set(input.desiredWorkouts.map(row => row.id));
  const desiredAudits = new Set(input.desiredAudits.map(row => row.id));
  const previous = restoreProofs(input.currentAudits, input.owner);
  const hashes: string[] = [];
  for (const audit of input.currentAudits) {
    const timing = input.timingActions.has(String(audit.action));
    if (audit.entity_type !== "workout_session" ||
        (!timing && audit.action !== "session.complete")) continue;
    const version = timing ? input.versionId(audit) : null;
    const versionPresent = version !== null && input.currentVersionIds.has(version);
    if (desiredWorkouts.has(audit.entity_id)) {
      // Only an in-place timing rollback has a live workout on which the
      // database can append a transition and advance the history revision.
      const canReconcileTiming = versionPresent && input.currentWorkoutIds.has(String(audit.entity_id));
      if (!canReconcileTiming && !desiredAudits.has(audit.id)) throw new SnapshotReceiptConflict();
      continue;
    }
    const hash = auditDigest(audit, versionPresent);
    if (!previous.has(hash)) hashes.push(hash);
  }
  return hashes.sort();
}

// A single SQL statement binds the evidence to the same transaction as the
// restore. An error in either write rolls back both, including the base audit.
export function restoreWithRetainedWorkouts(
  query: SQL,
  owner: string,
  scope: Scope,
  sourceSnapshotId: string,
  safetySnapshotId: string,
  retainedAuditHashes: string[],
) {
  if (retainedAuditHashes.length === 0) return query;
  return sql`
    WITH restored AS MATERIALIZED (${query}), recorded AS (
      INSERT INTO audit_logs (user_id, actor_type, action, entity_type, entity_id, summary, cause_ref)
      SELECT ${owner}::uuid, 'user', ${retainedAction}, 'data_snapshot',
        ${sourceSnapshotId}, 'Kept workout receipts outside the restored history',
        ${JSON.stringify({ scope, sourceSnapshotId, safetySnapshotId, retainedAuditHashes })}::jsonb
      FROM restored
      RETURNING id
    )
    SELECT restored.result FROM restored CROSS JOIN recorded
  `;
}
