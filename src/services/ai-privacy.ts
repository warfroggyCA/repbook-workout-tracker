import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Db } from "@/db";
import { resultRows } from "@/db/result";
import { withDbTransaction } from "@/db/transaction";
import { minimizedCoachDigestSql } from "@/services/coach-digest-privacy";
import { acquireHistoryRevisionLock } from "@/services/history-revision-lock";

export type AIHistoryArchivePreview = {
  coachingInsights: number;
  parsingInputs: number;
  membershipDigest: string;
  liveCoachBusy: boolean;
};

export const STALE_AI_HISTORY =
  "AI history changed. Nothing was cleared. Review the updated list and try again.";
export const BUSY_AI_HISTORY =
  "Live Coach is answering a question. Wait for the reply, then refresh and try again.";

// External analysis receipts are durable Review evidence, even when they
// contain observations only. New or unknown kinds must opt in explicitly.
// xmin is used only to detect a changed preview, never as a durable revision.
function cleanupScopeSql(userId: string, lock: boolean) {
  const lockRows = lock ? sql`ORDER BY id FOR UPDATE` : sql.empty();
  return sql`
    target_insights AS MATERIALIZED (
      SELECT id, xmin::text AS row_version,
        kind = 'live_assistant' AND response_status = 'generating'
          AND generation_lease_expires_at > statement_timestamp() AS busy
      FROM coaching_insights
      WHERE user_id = ${userId}::uuid AND archived_at IS NULL
        AND kind IN ('manual_review', 'weekly', 'post_workout', 'qa', 'live_user', 'live_assistant')
      ${lockRows}
    ), target_parses AS MATERIALIZED (
      SELECT id, xmin::text AS row_version
      FROM ai_parsing_events
      WHERE user_id = ${userId}::uuid AND raw_redacted_at IS NULL
        AND (raw_input <> '' OR raw_output IS NOT NULL OR parsed_json IS NOT NULL
          OR ambiguities <> '[]'::jsonb)
      ${lockRows}
    ), scope AS MATERIALIZED (
      SELECT count(*) FILTER (WHERE kind = 'coach')::int AS coaching_insights,
        count(*) FILTER (WHERE kind = 'parse')::int AS parsing_inputs,
        coalesce(bool_or(busy), false) AS live_coach_busy,
        encode(sha256(convert_to(
          'ai-history/1:' || ${userId}::uuid::text || ':' ||
          coalesce(string_agg(kind || ':' || id::text || ':' || row_version, ',' ORDER BY kind, id), ''),
          'UTF8'
        )), 'hex') AS membership_digest
      FROM (
        SELECT 'coach' AS kind, id, row_version, busy FROM target_insights
        UNION ALL
        SELECT 'parse', id, row_version, false FROM target_parses
      ) members
    )
  `;
}

export async function getAIHistoryArchivePreview(
  db: Db,
  userId: string
): Promise<AIHistoryArchivePreview> {
  const [row] = resultRows(await db.execute(sql`
    WITH ${cleanupScopeSql(userId, false)} SELECT * FROM scope
  `));
  return {
    coachingInsights: Number(row.coaching_insights),
    parsingInputs: Number(row.parsing_inputs),
    membershipDigest: String(row.membership_digest),
    liveCoachBusy: Boolean(row.live_coach_busy),
  };
}

export async function archiveAIHistory(
  db: Db,
  userId: string,
  expected: AIHistoryArchivePreview
) {
  if (expected.liveCoachBusy) return { ok: false as const, reason: BUSY_AI_HISTORY };
  const operationId = randomUUID();
  const query = sql`
    WITH ${cleanupScopeSql(userId, true)}, approved AS MATERIALIZED (
      SELECT * FROM scope
      WHERE NOT live_coach_busy AND coaching_insights + parsing_inputs > 0
        AND coaching_insights = ${expected.coachingInsights}::bigint
        AND parsing_inputs = ${expected.parsingInputs}::bigint
        AND membership_digest = ${expected.membershipDigest}
    ), new_operation AS (
      -- Raw inputs are never restorable. Create an archive only for Coach rows.
      INSERT INTO archive_operations (
        id, user_id, action, status, summary, record_counts
      )
      SELECT
        ${operationId}::uuid, ${userId}::uuid, 'ai_history.archive', 'active',
        'Archived AI and Coach history', jsonb_build_object('coachingInsights', coaching_insights)
      FROM approved WHERE coaching_insights > 0
      RETURNING id, summary, record_counts
    ), archived_insights AS (
      UPDATE coaching_insights insight
      SET archived_at = now(),
          archive_operation_id = ${operationId}::uuid,
          data_digest = ${minimizedCoachDigestSql({ archive: true })}
      WHERE insight.id IN (SELECT id FROM target_insights)
        AND insight.user_id = ${userId}::uuid AND insight.archived_at IS NULL
        AND EXISTS (SELECT 1 FROM new_operation)
      RETURNING insight.id
    ), redacted_parses AS (
      UPDATE ai_parsing_events event
      SET input_sha256 = coalesce(
            event.input_sha256,
            encode(sha256(convert_to(event.raw_input, 'UTF8')), 'hex')
          ),
          raw_input = '',
          raw_output = NULL,
          parsed_json = NULL,
          ambiguities = '[]'::jsonb,
          raw_redacted_at = now(),
          retention_expires_at = NULL
      WHERE event.id IN (SELECT id FROM target_parses)
        AND event.user_id = ${userId}::uuid AND event.raw_redacted_at IS NULL
        AND EXISTS (SELECT 1 FROM approved)
      RETURNING event.id
    ), member_input AS (
      SELECT 'ai_history'::text AS entity_type, ${operationId}::text AS entity_id,
        'root'::text AS relationship_role, NULL::text AS parent_entity_type,
        NULL::text AS parent_entity_id
      WHERE EXISTS (SELECT 1 FROM new_operation)
      UNION ALL
      SELECT 'coaching_insight', id::text, 'linked', 'ai_history', ${operationId}::text
      FROM archived_insights
    ), recorded_members AS (
      INSERT INTO archive_operation_records (
        operation_id, user_id, entity_type, entity_id, relationship_role,
        parent_entity_type, parent_entity_id
      )
      SELECT
        ${operationId}::uuid, ${userId}::uuid, entity_type, entity_id,
        relationship_role, parent_entity_type, parent_entity_id
      FROM member_input
      RETURNING id
    ), recorded_audit AS (
      INSERT INTO audit_logs (
        user_id, actor_type, action, entity_type, entity_id, summary, cause_ref
      )
      SELECT
        ${userId}::uuid, 'user',
        CASE WHEN operation.id IS NULL THEN 'ai_history.clear_inputs' ELSE 'ai_history.archive' END,
        CASE WHEN operation.id IS NULL THEN 'ai_history' ELSE 'archive_operation' END,
        operation.id::text, coalesce(operation.summary, 'Cleared stored AI inputs'),
        jsonb_strip_nulls(jsonb_build_object(
          'archiveOperationId', operation.id,
          'recordCounts', operation.record_counts,
          'rawInputsRedacted', (SELECT count(*) FROM redacted_parses)
        ))
      FROM approved LEFT JOIN new_operation operation ON true
      RETURNING id
    )
    SELECT operation.id::text AS operation_id, operation.summary, operation.record_counts,
      (SELECT count(*) FROM archived_insights)::int AS archived,
      (SELECT count(*) FROM redacted_parses)::int AS cleared,
      (SELECT count(*) FROM recorded_members)::int AS members,
      (SELECT count(*) FROM recorded_audit)::int AS audits
    FROM approved LEFT JOIN new_operation operation ON true
  `;
  return withDbTransaction(db, async (tx) => {
    // Take the History lock before reading and use the same AI lock as
    // claim_live_coach_generation. The next statement sees prior commits.
    await acquireHistoryRevisionLock(tx, userId);
    await tx.execute(sql`
      SELECT pg_advisory_xact_lock(hashtextextended('ai-user:' || ${userId}::uuid::text, 0))
    `);
    const [row] = resultRows(await tx.execute(query));
    if (!row) return { ok: false as const, reason: STALE_AI_HISTORY };
    const hasArchive = expected.coachingInsights > 0;
    if (
      row.operation_id !== (hasArchive ? operationId : null) ||
      row.archived !== expected.coachingInsights ||
      row.cleared !== expected.parsingInputs ||
      row.members !== (hasArchive ? expected.coachingInsights + 1 : 0) ||
      row.audits !== 1
    ) {
      throw new Error("AI history cleanup could not be verified.");
    }
    return {
      ok: true as const,
      operationId: hasArchive ? operationId : null,
      summary: String(row.summary ?? "Cleared stored AI inputs"),
      recordCounts: (row.record_counts ?? {}) as Record<string, number>,
    };
  });
}
