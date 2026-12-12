import { sql } from "drizzle-orm";

// Shared by retention and archive. Only Coach rows use this projection.
// External-analysis receipts have their own schema and recovery lifecycle.
export function minimizedCoachDigestSql({ archive = false } = {}) {
  const archiveId = archive ? sql`insight.id` : sql`
    CASE WHEN insight.data_digest->'retentionArchiveInsightId' = to_jsonb(insight.id)
      THEN insight.id END`;
  // Keep the original versions and dates. A missing or unrecognized value
  // must never acquire today's algorithm or evidence revision during cleanup.
  return sql`jsonb_strip_nulls(jsonb_build_object(
    'schemaVersion', '2',
    'modelContextRetained', false,
    'sessionId', insight.session_id,
    'sessionExerciseId', insight.session_exercise_id,
    'completedSetId', insight.completed_set_id,
    'retentionArchiveInsightId', ${archiveId},
    'question', CASE WHEN insight.kind = 'qa'
      AND jsonb_typeof(insight.data_digest->'question') = 'string'
      AND char_length(insight.data_digest->>'question') BETWEEN 1 AND 600
      THEN insight.data_digest->'question' END,
    'generatedAt', CASE WHEN insight.data_digest->>'generatedAt'
        ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$'
      AND pg_input_is_valid(insight.data_digest->>'generatedAt', 'timestamptz')
      THEN insight.data_digest->'generatedAt' END,
    'windowDays', CASE WHEN jsonb_typeof(insight.data_digest->'windowDays') = 'number'
      AND insight.data_digest->>'windowDays' ~ '^[1-9][0-9]{0,2}$'
      THEN insight.data_digest->'windowDays' END
  ) || CASE WHEN insight.kind IN ('manual_review', 'qa')
    AND (NOT (insight.data_digest ? 'schemaVersion')
      OR insight.data_digest->'schemaVersion' = '"2"'::jsonb)
    THEN jsonb_build_object(
      'sourceEvidenceRevision', CASE
        WHEN jsonb_typeof(insight.data_digest->'sourceEvidenceRevision') = 'string'
          AND insight.data_digest->>'sourceEvidenceRevision' ~ '^(0|[1-9][0-9]{0,18})$'
          AND pg_input_is_valid(insight.data_digest->>'sourceEvidenceRevision', 'bigint')
        THEN insight.data_digest->'sourceEvidenceRevision' END,
      'sinceLocalDate', CASE WHEN insight.data_digest->>'sinceLocalDate' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
          AND pg_input_is_valid(insight.data_digest->>'sinceLocalDate', 'date')
        THEN insight.data_digest->'sinceLocalDate' END,
      'untilLocalDate', CASE WHEN insight.data_digest->>'untilLocalDate' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
          AND pg_input_is_valid(insight.data_digest->>'untilLocalDate', 'date')
        THEN insight.data_digest->'untilLocalDate' END,
      'cadenceAlgorithmVersion', CASE
        WHEN insight.data_digest->>'cadenceAlgorithmVersion' ~ '^calendar-cadence-v[1-9][0-9]{0,3}$'
        THEN insight.data_digest->'cadenceAlgorithmVersion' END,
      'prescriptionOutcomeAlgorithmVersion', CASE
        WHEN insight.data_digest->>'prescriptionOutcomeAlgorithmVersion' ~ '^prescription-outcome-v[1-9][0-9]{0,3}$'
        THEN insight.data_digest->'prescriptionOutcomeAlgorithmVersion' END
    ) ELSE '{}'::jsonb END)`;
}
