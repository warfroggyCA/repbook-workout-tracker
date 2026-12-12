import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNotNull, isNull, sql, type SQLWrapper } from "drizzle-orm";
import { z } from "zod";
import type { Session } from "next-auth";
import type { Db } from "@/db";
import { resultRows } from "@/db/result";
import {
  archiveOperations,
  permanentDeleteGrants,
  type PermanentDeletePreviewData,
} from "@/db/schema";
import { canonicalJson, sha256Hex } from "@/services/snapshot-crypto";
import { PERMANENT_DELETE_CONFIRMATION } from "@/lib/permanent-delete-confirmation";

export { PERMANENT_DELETE_CONFIRMATION };
export const PERMANENT_DELETE_GRANT_SECONDS = 10 * 60;
export const PERMANENT_DELETE_FRESH_SECONDS = 5 * 60;

const uuidSchema = z.string().uuid();
const scopeDigest = /^[a-f0-9]{64}$/;

function tokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

// An older app can leave a valid-looking grant on an older database. Equality
// with that database's own preview alone is not proof of the 0088 scope guard.
function hasVerifiedScope(preview: SQLWrapper, operationId: SQLWrapper) {
  return sql`(
    ${preview}->>'operationId' = ${operationId}::text
    AND jsonb_typeof(${preview}->'scopeDigest') = 'string'
    AND ${preview}->>'scopeDigest' ~ ${scopeDigest.source}
  )`;
}

// Cookies are shared across tabs. Bind one form to the identity check AND
// the preview that tab displayed, without sending the grant or cookie to it.
// Compute this before making a new safety copy changes the preserved counts.
export function permanentDeleteReviewKey(grantId: string, preview: PermanentDeletePreviewData) {
  return sha256Hex(Buffer.from(canonicalJson({ grantId, preview }), "utf8"));
}

function validCounts(value: unknown): value is Record<string, number> {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length > 0 &&
    Object.values(value).every(count => Number.isSafeInteger(count) && count >= 0);
}

function validPreview(value: unknown, operationId: string): value is PermanentDeletePreviewData {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const preview = value as Partial<PermanentDeletePreviewData> & { scopeDigest?: unknown };
  return (
    preview.operationId === operationId.toLowerCase() &&
    typeof preview.scopeDigest === "string" && scopeDigest.test(preview.scopeDigest) &&
    typeof preview.rootType === "string" &&
    typeof preview.summary === "string" &&
    validCounts(preview.deleteCounts) &&
    validCounts(preview.preservedCounts) &&
    Object.hasOwn(preview.preservedCounts, "archiveMembership") &&
    Object.hasOwn(preview.preservedCounts, "auditRecords") &&
    Array.isArray(preview.blockers) && preview.blockers.every(blocker =>
      blocker && typeof blocker.key === "string" && typeof blocker.message === "string" &&
      Number.isSafeInteger(blocker.count) && blocker.count > 0
    )
  );
}

// A missing preview alone cannot distinguish deletion from a stale link or
// an unsupported selection. Only report a recorded, owner-scoped outcome.
export async function recordedPermanentDeletion(db: Db, userId: string, operationId: string) {
  if (!uuidSchema.safeParse(operationId).success) return null;
  const operation = await db.query.archiveOperations.findFirst({
    columns: { deletedAt: true },
    where: and(
      eq(archiveOperations.id, operationId),
      eq(archiveOperations.userId, userId),
      eq(archiveOperations.status, "deleted"),
      isNotNull(archiveOperations.deletedAt),
      isNull(archiveOperations.restoredAt),
    ),
  });
  const deletedAt = operation?.deletedAt;
  return deletedAt && Number.isFinite(deletedAt.getTime()) ? deletedAt : null;
}

export async function getPermanentDeletePreview(
  db: Db,
  userId: string,
  operationId: string
): Promise<PermanentDeletePreviewData | null> {
  if (!uuidSchema.safeParse(operationId).success) return null;
  const row = resultRows(
    await db.execute(sql`
      SELECT permanent_delete_archive_preview(
        ${userId}::uuid,
        ${operationId}::uuid
      ) AS preview
    `)
  )[0];
  if (!validPreview(row?.preview, operationId)) return null;
  const preview = row.preview;
  const reference = resultRows(await db.execute(sql`
    SELECT count(*)::int AS count
    FROM program_drafts draft
    WHERE draft.user_id = ${userId}::uuid
      AND draft.status = 'open'
      AND EXISTS (
        SELECT 1 FROM archive_operation_records member
        WHERE member.operation_id = ${operationId}::uuid
          AND member.user_id = ${userId}::uuid
          AND member.entity_type = 'exercise'
          AND draft.document::text LIKE '%' || member.entity_id || '%'
      )
  `))[0];
  const count = Number(reference?.count);
  if (!Number.isSafeInteger(count) || count < 0) return null;
  if (count > 0) {
    return {
      ...preview,
      blockers: [...preview.blockers, {
        key: "exercise_in_program_draft",
        message: "A custom exercise is still used in an open Program draft.",
        count,
      }],
    };
  }
  return preview;
}

export async function createPermanentDeleteGrant(
  db: Db,
  userId: string,
  operationId: string,
  provider: "github" | "dev-login",
  authenticatedAt: Date | null = null,
  now = new Date()
) {
  const preview = await getPermanentDeletePreview(db, userId, operationId);
  if (!preview) return { ok: false as const, reason: "We couldn’t verify this Archive action. Nothing was deleted." };
  if (preview.blockers.length > 0) {
    return {
      ok: false as const,
      reason: "Resolve the listed linked Archive records before deleting this scope.",
    };
  }
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + PERMANENT_DELETE_GRANT_SECONDS * 1000);
  await db.insert(permanentDeleteGrants).values({
    userId,
    operationId,
    tokenHash: tokenHash(token),
    provider,
    preview,
    requestedAt: now,
    authenticatedAt,
    expiresAt,
  });
  return { ok: true as const, token, expiresAt, preview };
}

export async function authenticatePermanentDeleteGrant(
  db: Db,
  userId: string,
  operationId: string,
  token: string,
  provider: "github" | "dev-login",
  providerAuthenticatedAt: Date,
  now = new Date()
) {
  const rejected = {
    ok: false as const,
    reason: "The identity check did not match a current permanent-delete request.",
  };
  if (!uuidSchema.safeParse(operationId).success ||
      !Number.isFinite(providerAuthenticatedAt.getTime()) || providerAuthenticatedAt > now) {
    return rejected;
  }
  const result = await db.execute(sql`
    UPDATE permanent_delete_grants
    SET authenticated_at = ${providerAuthenticatedAt.toISOString()}::timestamptz
    WHERE user_id = ${userId}::uuid
      AND operation_id = ${operationId}::uuid
      AND token_hash = ${tokenHash(token)}
      AND provider = ${provider}
      AND purpose = 'archive.permanent_delete'
      AND authenticated_at IS NULL
      AND consumed_at IS NULL
      AND requested_at <= ${providerAuthenticatedAt.toISOString()}::timestamptz
      AND expires_at > ${now.toISOString()}::timestamptz
      AND ${hasVerifiedScope(sql`preview`, sql`operation_id`)}
      AND preview = permanent_delete_archive_preview(user_id, operation_id)
    RETURNING operation_id
  `);
  const row = resultRows(result)[0];
  return row ? { ok: true as const, operationId: String(row.operation_id) } : rejected;
}

export async function getValidPermanentDeleteGrant(
  db: Db,
  userId: string,
  operationId: string,
  token: string | null,
  session: Pick<Session, "lastAuthProvider" | "lastProviderSignInAt">,
  now = new Date()
) {
  if (!token || !uuidSchema.safeParse(operationId).success) return null;
  const signedInAt = session.lastProviderSignInAt;
  if (signedInAt === null || !Number.isSafeInteger(signedInAt) ||
      signedInAt <= 0 || signedInAt > now.getTime()) return undefined;
  const grant = await db.query.permanentDeleteGrants.findFirst({
    where: and(
      eq(permanentDeleteGrants.userId, userId),
      eq(permanentDeleteGrants.operationId, operationId),
      eq(permanentDeleteGrants.tokenHash, tokenHash(token)),
      eq(permanentDeleteGrants.purpose, "archive.permanent_delete"),
      gt(permanentDeleteGrants.expiresAt, now),
      gt(
        permanentDeleteGrants.authenticatedAt,
        new Date(now.getTime() - PERMANENT_DELETE_FRESH_SECONDS * 1000)
      ),
      isNotNull(permanentDeleteGrants.authenticatedAt),
      hasVerifiedScope(permanentDeleteGrants.preview, permanentDeleteGrants.operationId),
      sql`(${permanentDeleteGrants.preview} - 'preservedCounts') = (permanent_delete_archive_preview(${userId}::uuid, ${operationId}::uuid) - 'preservedCounts')`,
      isNull(permanentDeleteGrants.consumedAt)
    ),
  });
  // An Archive cookie may outlive the sign-in that verified it. Only that
  // exact provider sign-in may present the authenticated confirmation form.
  if (!grant?.authenticatedAt || grant.authenticatedAt > now) return undefined;
  if (grant.provider === "github") {
    return session.lastAuthProvider === "github" && grant.authenticatedAt.getTime() === signedInAt
      ? grant : undefined;
  }
  // Development verifies email inside the existing session, without a new login.
  if (process.env.NODE_ENV !== "production" && grant.provider === "dev-login" &&
      (session.lastAuthProvider === "dev-login" || session.lastAuthProvider === "github") &&
      grant.authenticatedAt.getTime() >= signedInAt) {
    return grant;
  }
  return undefined;
}

export async function permanentlyDeleteArchiveOperation(
  db: Db,
  userId: string,
  operationId: string,
  token: string,
  confirmation: string,
  safetySnapshotId: string,
  failAfterStep: string | null = null
) {
  try {
    // Guard the call itself. Rejecting the returned JSON would be too late.
    // The database still rechecks the preview against the grant under lock.
    const row = resultRows(
      await db.execute(sql`
        WITH current_scope AS MATERIALIZED (
          SELECT permanent_delete_archive_preview(${userId}::uuid, ${operationId}::uuid) AS preview
        )
        SELECT permanently_delete_archive_operation(
          ${userId}::uuid,
          ${operationId}::uuid,
          ${tokenHash(token)},
          ${confirmation},
          ${safetySnapshotId}::uuid,
          ${failAfterStep}
        ) AS preview
        FROM current_scope
        WHERE ${hasVerifiedScope(sql`current_scope.preview`, sql`${operationId}::uuid`)}
      `)
    )[0];
    if (!validPreview(row?.preview, operationId)) {
      return { ok: false as const, reason: "We couldn’t confirm the deletion. Check Archive and Recovery before trying again." };
    }
    return { ok: true as const, preview: row.preview };
  } catch (error) {
    const cause = error instanceof Error
      ? (error.cause as { message?: unknown } | undefined)
      : undefined;
    const message =
      typeof cause?.message === "string"
        ? cause.message
        : error instanceof Error
          ? error.message
          : "Permanent deletion failed.";
    if (message.includes("identity grant")) {
      return { ok: false as const, reason: "Identity verification expired or was already used. Verify again." };
    }
    if (message.includes("dependencies")) {
      return { ok: false as const, reason: "Linked Archive records changed. Review the updated preview first." };
    }
    if (message.includes("confirmation phrase")) {
      return { ok: false as const, reason: `Type ${PERMANENT_DELETE_CONFIRMATION} exactly.` };
    }
    if (message.includes("verified safety snapshot")) {
      return { ok: false as const, reason: "The safety copy could not be verified for this Archive action. Review the preview again." };
    }
    return {
      ok: false as const,
      reason: "We couldn’t confirm the deletion. Check Archive and Recovery before trying again.",
    };
  }
}
