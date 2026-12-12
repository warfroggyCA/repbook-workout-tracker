-- 0056 calls the public preview again under its write-excluding table locks,
-- before consuming the grant or deleting anything. Keep this check there too.
ALTER FUNCTION permanent_delete_archive_preview(uuid, uuid)
  RENAME TO permanent_delete_archive_preview_without_scope_guard;
--> statement-breakpoint
CREATE FUNCTION permanent_delete_archive_preview(p_user_id uuid, p_operation_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = public AS $$
DECLARE
  base jsonb;
  guarded jsonb;
BEGIN
  base := permanent_delete_archive_preview_without_scope_guard(p_user_id, p_operation_id);
  IF base IS NULL THEN RETURN NULL; END IF;

  -- Every confirmed row below must also be selected by 0014/0056. Only plain
  -- UUID text is eligible for JSON matches. Each exact JSON reference therefore
  -- implies the legacy text match. Equal counts prove set equality only with
  -- this subset property. Ambiguity stops the entire action.
  WITH members AS MATERIALIZED (
    SELECT entity_type, entity_id, relationship_role
    FROM archive_operation_records
    WHERE operation_id = p_operation_id AND user_id = p_user_id
  ), refs AS MATERIALIZED (
    SELECT * FROM members
    WHERE entity_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ), children AS MATERIALIZED (
    -- The old existence check for these three tables does not establish
    -- ownership. A standalone set is the only supported child root.
    SELECT m.*, se.session_id FROM members m
      JOIN session_exercises se ON m.entity_type = 'session_exercise' AND m.entity_id = se.id::text
    UNION ALL SELECT m.*, sn.session_id FROM members m
      JOIN session_notes sn ON m.entity_type = 'session_note' AND m.entity_id = sn.id::text
    UNION ALL SELECT m.*, se.session_id FROM members m
      JOIN completed_sets cs ON m.entity_type = 'completed_set' AND m.entity_id = cs.id::text
      JOIN session_exercises se ON se.id = cs.session_exercise_id
  ), reviewed AS MATERIALIZED (
    SELECT r.id, r.insight_id
    FROM recommendations r
    WHERE r.user_id = p_user_id AND EXISTS (
      SELECT 1 FROM refs m WHERE CASE m.entity_type
        -- Older Archive writers could mistake a scalar or object key for
        -- a session ID array. Derived membership needs independent evidence.
        WHEN 'recommendation' THEN m.entity_id = r.id::text AND (
          m.relationship_role IN ('root', 'linked') OR EXISTS (
            SELECT 1 FROM progression_jobs j
            JOIN refs s ON s.entity_type = 'workout_session'
            WHERE j.id = r.progression_job_id AND j.user_id = p_user_id
              AND (j.session_id::text = s.entity_id OR EXISTS (
                SELECT 1 FROM progression_job_input_sessions i
                WHERE i.job_id = j.id AND i.user_id = p_user_id
                  AND i.session_id::text = s.entity_id
              ))
          )
        )
        WHEN 'workout_session' THEN r.evidence->'sessionIds' @> jsonb_build_array(m.entity_id)
        WHEN 'completed_set' THEN r.evidence->'setIds' @> jsonb_build_array(m.entity_id)
        WHEN 'pain_log' THEN r.evidence->'painLogIds' @> jsonb_build_array(m.entity_id)
        ELSE false END
    )
  ), insights AS MATERIALIZED (
    SELECT ci.id
    FROM coaching_insights ci
    WHERE ci.user_id = p_user_id AND ci.kind <> 'external_analysis_import'
      AND EXISTS (
        SELECT 1 FROM refs m
        LEFT JOIN children c USING (entity_type, entity_id)
        WHERE (c.session_id IS NULL OR ci.session_id IS NULL OR c.session_id = ci.session_id)
        AND CASE m.entity_type
          WHEN 'coaching_insight' THEN ci.id::text = m.entity_id
            AND ci.data_digest->'retentionArchiveInsightId' = to_jsonb(m.entity_id)
          WHEN 'workout_session' THEN (ci.session_id IS NULL OR ci.session_id::text = m.entity_id)
            AND ci.data_digest->'sessionId' = to_jsonb(m.entity_id)
          WHEN 'session_exercise' THEN (ci.session_exercise_id IS NULL OR ci.session_exercise_id::text = m.entity_id)
            AND ci.data_digest->'sessionExerciseId' = to_jsonb(m.entity_id)
          WHEN 'completed_set' THEN (ci.completed_set_id IS NULL OR ci.completed_set_id::text = m.entity_id)
            AND ci.data_digest->'completedSetId' = to_jsonb(m.entity_id)
          ELSE false END
      )
  ), scope(kind, id) AS MATERIALIZED (
    SELECT entity_type, entity_id FROM members
    UNION SELECT 'recommendation', id::text FROM reviewed
    UNION SELECT 'coaching_insight', id::text FROM insights
    UNION SELECT 'user_decision', id::text FROM user_decisions
      WHERE recommendation_id IN (SELECT id FROM reviewed)
    UNION SELECT 'adaptation_event', id::text FROM adaptation_events
      WHERE user_id = p_user_id AND recommendation_id IN (SELECT id FROM reviewed)
    UNION SELECT 'record_version', v.id::text FROM record_versions v
      JOIN members m ON m.entity_type = v.entity_type AND m.entity_id = v.entity_id::text
      WHERE v.user_id = p_user_id
    UNION SELECT 'contextual_note', id::text FROM contextual_notes
      WHERE user_id = p_user_id AND archive_operation_id = p_operation_id
    UNION SELECT 'contextual_note_revision', r.id::text FROM contextual_note_revisions r
      JOIN contextual_notes n ON n.id = r.note_id
      WHERE n.user_id = p_user_id AND n.archive_operation_id = p_operation_id
    UNION SELECT 'session_occurrence', o.id::text FROM session_occurrences o
      JOIN members m ON (m.entity_type = 'workout_session' AND m.entity_id = o.session_id::text)
        OR (m.entity_type = 'completed_set' AND m.entity_id = o.completed_set_id::text)
    UNION SELECT 'session_exercise_group', g.id::text FROM session_exercise_groups g
      JOIN members m ON m.entity_type = 'workout_session' AND m.entity_id = g.session_id::text
    UNION SELECT 'pain_log', p.id::text FROM pain_logs p
      JOIN members m ON (m.entity_type = 'workout_session' AND m.entity_id = p.session_id::text)
        OR (m.entity_type = 'completed_set' AND m.entity_id = p.completed_set_id::text)
      WHERE p.user_id = p_user_id
    UNION SELECT 'fatigue_log', f.id::text FROM fatigue_logs f
      JOIN members m ON m.entity_type = 'workout_session' AND m.entity_id = f.session_id::text
      WHERE f.user_id = p_user_id
  ), confirmed AS (
    SELECT jsonb_build_object(
      'recommendations', (SELECT count(*) FROM reviewed),
      'coachingInsights', (SELECT count(*) FROM insights),
      'userDecisions', (SELECT count(*) FROM user_decisions WHERE recommendation_id IN (SELECT id FROM reviewed)),
      'adaptationEvents', (SELECT count(*) FROM adaptation_events
        WHERE user_id = p_user_id AND recommendation_id IN (SELECT id FROM reviewed))
    ) AS counts
  ), ambiguous AS (
    SELECT NOT (base->'deleteCounts' @> confirmed.counts)
      OR EXISTS (
        SELECT 1 FROM archive_operation_records
        WHERE operation_id = p_operation_id AND user_id <> p_user_id
      )
      OR EXISTS (
        SELECT 1 FROM children c
        JOIN workout_sessions ws ON ws.id = c.session_id
        WHERE ws.user_id <> p_user_id OR (
          NOT (c.entity_type = 'completed_set' AND c.relationship_role = 'root')
          AND NOT EXISTS (SELECT 1 FROM members m
            WHERE m.entity_type = 'workout_session' AND m.entity_id = c.session_id::text)
        )
      )
      -- Session deletion cascades. Set and exercise deletion could otherwise
      -- silently remove references from messages outside the reviewed scope.
      OR EXISTS (
        SELECT 1 FROM coaching_insights ci
        JOIN members m ON (m.entity_type = 'workout_session' AND m.entity_id = ci.session_id::text)
          OR (m.entity_type = 'session_exercise' AND m.entity_id = ci.session_exercise_id::text)
          OR (m.entity_type = 'completed_set' AND m.entity_id = ci.completed_set_id::text)
          OR (m.entity_type = 'coaching_insight' AND m.entity_id = ci.id::text)
        WHERE ci.id NOT IN (SELECT id FROM insights)
      )
      OR EXISTS (
        SELECT 1 FROM coaching_insights ci WHERE ci.reply_to_id IS NOT NULL AND
          ((ci.id IN (SELECT id FROM insights)) <> (ci.reply_to_id IN (SELECT id FROM insights)))
      )
      OR EXISTS (
        SELECT 1 FROM scope s
        JOIN archive_operation_records m ON m.entity_type = s.kind AND m.entity_id = s.id
        JOIN archive_operations op ON op.id = m.operation_id
        WHERE s.kind IN ('coaching_insight', 'recommendation')
          AND op.status = 'active' AND op.id <> p_operation_id
      ) AS blocked FROM confirmed
  ), conflicting_notes AS (
    -- 0066 counts the notes explicitly archived by this operation. Also
    -- account for all four parent FKs that can cascade a different note.
    SELECT n.id::text FROM contextual_notes n
    WHERE (
      n.archive_operation_id = p_operation_id
      OR n.session_id::text IN (SELECT id FROM scope WHERE kind = 'workout_session')
      OR n.session_exercise_id::text IN (SELECT id FROM scope WHERE kind = 'session_exercise')
      OR n.completed_set_id::text IN (SELECT id FROM scope WHERE kind = 'completed_set')
      OR n.occurrence_id::text IN (SELECT id FROM scope WHERE kind = 'session_occurrence')
    ) AND (
      n.user_id <> p_user_id OR n.archive_operation_id IS DISTINCT FROM p_operation_id
      OR NOT EXISTS (SELECT 1 FROM members m
        WHERE m.entity_type = 'contextual_note' AND m.entity_id = n.id::text)
    )
    UNION SELECT m.entity_id FROM members m WHERE m.entity_type = 'contextual_note'
      AND NOT EXISTS (SELECT 1 FROM contextual_notes n
        WHERE n.id::text = m.entity_id AND n.user_id = p_user_id AND n.archive_operation_id = p_operation_id)
  ), imports AS (
    -- Restore requires all retained source bindings, even when no proposal
    -- was imported. An import can also cover unrelated records and decisions.
    SELECT count(*) AS affected FROM coaching_insights ci
    WHERE ci.user_id = p_user_id AND ci.kind = 'external_analysis_import' AND (
      EXISTS (SELECT 1 FROM members m WHERE m.entity_type = 'coaching_insight' AND m.entity_id = ci.id::text)
      OR EXISTS (SELECT 1 FROM reviewed WHERE insight_id = ci.id)
      OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(CASE
          WHEN jsonb_typeof(ci.data_digest->'sourceBindings') = 'array' THEN ci.data_digest->'sourceBindings'
          ELSE '[]'::jsonb END) b
        JOIN scope s ON b->>'entity' = CASE s.kind
          WHEN 'health_activity' THEN 'health_activities' ELSE s.kind || 's' END
        WHERE b->'ids' @> jsonb_build_array(s.id)
      )
    )
  )
  SELECT base || jsonb_build_object(
    'deleteCounts', (base->'deleteCounts') || confirmed.counts,
    'scopeDigest', encode(sha256(convert_to((
      SELECT jsonb_agg(jsonb_build_array(kind, id) ORDER BY kind COLLATE "C", id COLLATE "C")::text
      FROM scope
    ), 'UTF8')), 'hex'),
    'blockers', base->'blockers' ||
      CASE WHEN ambiguous.blocked THEN jsonb_build_array(jsonb_build_object(
        'key', 'unconfirmed_archive_links', 'count', 1,
        'message', 'Some linked records could not be verified. Keep this action in the Archive.'
      )) ELSE '[]'::jsonb END ||
      CASE WHEN EXISTS (SELECT 1 FROM conflicting_notes) THEN jsonb_build_array(jsonb_build_object(
        'key', 'contextual_note_archive_conflict', 'count', (SELECT count(*) FROM conflicting_notes),
        'message', 'A linked note falls outside this Archive action. Restore the workout or set to review its notes.'
      )) ELSE '[]'::jsonb END ||
      CASE WHEN imports.affected > 0 THEN jsonb_build_array(jsonb_build_object(
        'key', 'external_analysis_dependency', 'count', imports.affected,
        'message', 'A saved external analysis still needs these records. Keep this action in the Archive.'
      )) ELSE '[]'::jsonb END
  ) INTO guarded FROM ambiguous CROSS JOIN imports CROSS JOIN confirmed;
  RETURN guarded;
END;
$$;
--> statement-breakpoint
-- Bind the caller's safety copy to this operation and keep retention from
-- claiming it during the delete. Acquire the existing History mutex first.
ALTER FUNCTION permanently_delete_archive_operation(uuid, uuid, text, text, uuid, text)
  RENAME TO permanently_delete_archive_operation_without_bound_copy;
--> statement-breakpoint
CREATE FUNCTION permanently_delete_archive_operation(
  p_user_id uuid, p_operation_id uuid, p_token_hash text, p_confirmation text,
  p_safety_snapshot_id uuid, p_fail_after_step text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text, 847221));
  PERFORM 1 FROM data_snapshots
  WHERE id = p_safety_snapshot_id AND user_id = p_user_id
    AND source_operation_id = p_operation_id AND reason = 'pre_permanent_delete'
    AND status = 'verified' AND verified_at IS NOT NULL AND deletion_status IS NULL
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'A verified safety snapshot for this Archive action is required.'
      USING ERRCODE = '42501';
  END IF;
  RETURN permanently_delete_archive_operation_without_bound_copy(
    p_user_id, p_operation_id, p_token_hash, p_confirmation,
    p_safety_snapshot_id, p_fail_after_step
  );
END;
$$;
