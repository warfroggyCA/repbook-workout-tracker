import { sql } from "drizzle-orm";
import { activeSampleWorkoutsSql } from "@/services/workout-test-data";

// One owner-bound membership definition for History, Settings and the write.
// The digest is an ephemeral confirmation token. PostgreSQL xmin detects a
// replacement or edit even when every count and every workout ID is unchanged.
// Never use it for persisted provenance or as a durable record version.
export function sampleHistoryScopeSql(userId: string, forArchive = false) {
  const lock = forArchive ? sql`ORDER BY id FOR UPDATE` : sql.empty();
  return sql`
    target AS MATERIALIZED (
      ${activeSampleWorkoutsSql(userId)} ${lock}
    ), affected_jobs AS MATERIALIZED (
      SELECT job.id, job.xmin::text AS row_version
      FROM progression_jobs job
      WHERE job.user_id = ${userId}::uuid
        AND (
          job.session_id IN (SELECT id FROM target)
          OR EXISTS (
            SELECT 1 FROM progression_job_input_sessions input
            WHERE input.user_id = ${userId}::uuid
              AND input.job_id = job.id AND input.session_id IN (SELECT id FROM target)
          )
        )
    ), linked_recommendations AS MATERIALIZED (
      SELECT r.id, r.xmin::text AS row_version
      FROM recommendations r
      WHERE r.user_id = ${userId}::uuid AND r.archived_at IS NULL
        AND (
          EXISTS (
            SELECT 1 FROM target
            WHERE jsonb_typeof(r.evidence->'sessionIds') = 'array'
              AND (r.evidence->'sessionIds') ? target.id::text
          )
          OR r.progression_job_id IN (SELECT id FROM affected_jobs)
        )
      ${lock}
    ), linked_coaching AS MATERIALIZED (
      SELECT ci.id, ci.xmin::text AS row_version
      FROM coaching_insights ci
      WHERE ci.user_id = ${userId}::uuid AND ci.archived_at IS NULL
        AND ci.session_id IN (SELECT id FROM target)
        AND ci.kind IN ('live_user', 'live_assistant')
      ${lock}
    ), linked_context AS MATERIALIZED (
      SELECT id, xmin::text AS row_version FROM contextual_notes
      WHERE user_id = ${userId}::uuid AND archived_at IS NULL
        AND session_id IN (SELECT id FROM target)
      ${lock}
    ), sample_members (kind, member_id, row_version) AS MATERIALIZED (
      SELECT 'workout_session', id::text, row_version FROM target
      UNION ALL
      SELECT 'session_exercise_group', id::text, xmin::text FROM session_exercise_groups
      WHERE session_id IN (SELECT id FROM target)
      UNION ALL
      SELECT 'session_exercise', id::text, xmin::text FROM session_exercises
      WHERE session_id IN (SELECT id FROM target)
      UNION ALL
      SELECT 'session_occurrence', id::text, xmin::text FROM session_occurrences
      WHERE session_id IN (SELECT id FROM target)
      UNION ALL
      SELECT 'session_occurrence_mutation', mutation.id::text, mutation.xmin::text
      FROM session_occurrence_mutations mutation
      JOIN session_occurrences occurrence ON occurrence.id = mutation.occurrence_id
      WHERE occurrence.session_id IN (SELECT id FROM target)
      UNION ALL
      SELECT 'completed_set', completed.id::text, completed.xmin::text
      FROM completed_sets completed
      JOIN session_exercises exercise ON exercise.id = completed.session_exercise_id
      WHERE exercise.session_id IN (SELECT id FROM target) AND completed.archived_at IS NULL
      UNION ALL
      SELECT 'session_note', id::text, xmin::text FROM session_notes
      WHERE session_id IN (SELECT id FROM target) AND archived_at IS NULL
      UNION ALL
      SELECT 'contextual_note', id::text, row_version FROM linked_context
      UNION ALL
      SELECT 'pain_log', id::text, xmin::text FROM pain_logs
      WHERE user_id = ${userId}::uuid AND archived_at IS NULL
        AND session_id IN (SELECT id FROM target)
      UNION ALL
      SELECT 'fatigue_log', id::text, xmin::text FROM fatigue_logs
      WHERE user_id = ${userId}::uuid AND archived_at IS NULL
        AND session_id IN (SELECT id FROM target)
      UNION ALL
      SELECT 'coaching_insight', id::text, row_version FROM linked_coaching
      UNION ALL
      SELECT 'recommendation', id::text, row_version FROM linked_recommendations
      UNION ALL
      SELECT 'progression_job', id::text, row_version FROM affected_jobs
      UNION ALL
      SELECT 'progression_input', concat_ws('/', job_id, source_slot_lineage_id, session_id), xmin::text
      FROM progression_job_input_sessions
      WHERE user_id = ${userId}::uuid AND job_id IN (SELECT id FROM affected_jobs)
      UNION ALL
      SELECT 'record_version', id::text, xmin::text FROM record_versions
      WHERE user_id = ${userId}::uuid AND (
        (entity_type = 'workout_session' AND entity_id IN (SELECT id FROM target))
        OR (entity_type = 'session_exercise' AND entity_id IN (
          SELECT id FROM session_exercises WHERE session_id IN (SELECT id FROM target)
        ))
        OR (entity_type = 'completed_set' AND entity_id IN (
          SELECT completed.id FROM completed_sets completed
          JOIN session_exercises exercise ON exercise.id = completed.session_exercise_id
          WHERE exercise.session_id IN (SELECT id FROM target)
        ))
      )
      UNION ALL
      SELECT 'session_equipment_snapshot', id::text, xmin::text
      FROM session_equipment_snapshots WHERE session_id IN (SELECT id FROM target)
      UNION ALL
      SELECT 'session_equipment_selection_receipt', id::text, xmin::text
      FROM session_equipment_selection_receipts WHERE session_id IN (SELECT id FROM target)
    ), scope AS (
      SELECT
        encode(sha256(convert_to(coalesce(string_agg(
          concat_ws('/', kind, member_id, row_version), ',' ORDER BY kind, member_id
        ), ''), 'UTF8')), 'hex') AS membership_digest,
        jsonb_build_object(
          'workouts', count(*) FILTER (WHERE kind = 'workout_session'),
          'sessionExerciseGroups', count(*) FILTER (WHERE kind = 'session_exercise_group'),
          'exerciseOccurrences', count(*) FILTER (WHERE kind = 'session_exercise'),
          'sessionOccurrences', count(*) FILTER (WHERE kind = 'session_occurrence'),
          'sessionOccurrenceMutations', count(*) FILTER (WHERE kind = 'session_occurrence_mutation'),
          'sets', count(*) FILTER (WHERE kind = 'completed_set'),
          'notes', count(*) FILTER (WHERE kind = 'session_note'),
          'contextualNotes', count(*) FILTER (WHERE kind = 'contextual_note'),
          'painLogs', count(*) FILTER (WHERE kind = 'pain_log'),
          'fatigueLogs', count(*) FILTER (WHERE kind = 'fatigue_log'),
          'coachingMessages', count(*) FILTER (WHERE kind = 'coaching_insight'),
          'recommendations', count(*) FILTER (WHERE kind = 'recommendation'),
          'progressionJobs', count(*) FILTER (WHERE kind = 'progression_job'),
          'progressionJobInputSessions', count(*) FILTER (WHERE kind = 'progression_input'),
          'recordVersions', count(*) FILTER (WHERE kind = 'record_version'),
          'sessionEquipmentSnapshots', count(*) FILTER (WHERE kind = 'session_equipment_snapshot'),
          'sessionEquipmentSelectionReceipts', count(*) FILTER (WHERE kind = 'session_equipment_selection_receipt')
        ) AS record_counts
      FROM sample_members
    )
  `;
}
