import { sql } from "drizzle-orm";
import type { Db } from "@/db";
import { camelRows } from "@/db/result";
import {
  compareReviewedLoad,
  type LoadComparisonObservation,
  type ReviewedLoadComparison,
} from "@/lib/reviewed-load-comparison";
import { prescriptionOutcomeSql } from "@/lib/set-metric-semantics-sql";

type Row = Omit<ReviewedLoadComparison, "appliedAt" | "before" | "after" | "status" | "explanation"> &
  Omit<LoadComparisonObservation, "sessionId"> & {
    appliedAt: Date | string;
    sessionId: string | null;
  };

/** One snapshot of the publication and the nearest four workouts on each exact version.
 * Choose the sample before inspecting performance. Below-target and skipped work belong
 * in the denominator just as much as work at the approved load.
 */
export async function getReviewedLoadComparisons(db: Db, userId: string) {
  const outcome = prescriptionOutcomeSql({
    recordedMetricType: sql`cs.metric_type`,
    prescribedSemanticsVersion: sql`se.prescribed_semantics_version`,
    performedSemanticsVersion: sql`cs.performed_semantics_version`,
    performedLoadType: sql`cs.performed_load_type`,
    performedLoadSemantics: sql`cs.performed_load_semantics`,
    exerciseMetricType: sql`se.prescribed_metric_type`,
    loadType: sql`se.prescribed_load_type`,
    loadSemantics: sql`se.prescribed_load_semantics`,
    loadEntryMeaning: sql`cs.load_entry_meaning`,
    weight: sql`cs.weight`, weightUnit: sql`cs.weight_unit`, reps: sql`cs.reps`,
    targetRepsMin: sql`o.planned_reps_min`, targetRepsMax: sql`o.planned_reps_max`,
    targetLoad: sql`o.planned_load`, targetLoadUnit: sql`o.planned_load_unit`,
    targetLoadPercent: sql`o.planned_load_percent`, targetLoadText: sql`o.planned_load_text`,
  });
  const rows = camelRows<Row>(await db.execute(sql`
    WITH changes AS MATERIALIZED (
      SELECT r.id AS recommendation_id, e.name AS exercise_name, r.exercise_id,
             CASE d.decision WHEN 'edit' THEN 'Edited' ELSE 'Accepted' END AS decision_status,
             a.applied_at, p.id AS program_id, old_day.lineage_id AS day_lineage,
             r.source_slot_lineage_id AS slot_lineage,
             old_day.id AS old_day, new_day.id AS new_day,
             previous.id AS old_version, published.id AS new_version,
             old_slot.id AS old_slot, new_slot.id AS new_slot,
             prior.target_load AS from_load, revised.target_load AS to_load,
             prior.target_load_unit AS unit, prior.sets, prior.rep_range_min, prior.rep_range_max
      FROM recommendations r
      JOIN user_decisions d ON d.recommendation_id = r.id
      JOIN adaptation_events a ON a.recommendation_id = r.id AND a.user_id = r.user_id
      JOIN exercises e ON e.id = r.exercise_id AND (e.user_id IS NULL OR e.user_id = r.user_id)
      JOIN program_versions published ON published.id = r.reconciled_by_program_version_id
        AND published.publication_source = 'recommendation'
        AND published.id::text = a.after_snapshot->>'programVersionId'
      JOIN programs p ON p.id = published.program_id AND p.user_id = r.user_id
      JOIN program_versions previous ON previous.id = published.parent_version_id
        AND previous.program_id = p.id AND previous.id::text = a.before_snapshot->>'programVersionId'
      JOIN workout_template_exercises old_slot ON old_slot.id = r.source_template_exercise_id
        AND old_slot.lineage_id = r.source_slot_lineage_id AND old_slot.exercise_id = r.exercise_id
      JOIN workout_templates old_day ON old_day.id = old_slot.workout_template_id
        AND old_day.program_version_id = previous.id
      JOIN workout_templates new_day ON new_day.program_version_id = published.id
        AND new_day.lineage_id = old_day.lineage_id
      JOIN workout_template_exercises new_slot ON new_slot.workout_template_id = new_day.id
        AND new_slot.lineage_id = old_slot.lineage_id AND new_slot.exercise_id = old_slot.exercise_id
      JOIN exercise_prescriptions prior ON prior.template_exercise_id = old_slot.id
        AND prior.superseded_by_id IS NULL
      JOIN exercise_prescriptions revised ON revised.template_exercise_id = new_slot.id
        AND revised.superseded_by_id IS NULL
      WHERE r.user_id = ${userId}::uuid AND r.archived_at IS NULL AND a.undone_at IS NULL
        AND r.decided_at = d.decided_at AND a.applied_at = d.decided_at
        AND d.review_snapshot->>'schemaVersion' = 'review-decision-v1'
        AND d.review_snapshot->>'recommendationId' = r.id::text
        AND d.review_snapshot->'payload' = r.payload AND a.before_snapshot->'payload' = r.payload
        AND ((r.status = 'approved' AND d.decision = 'approve' AND d.edited_payload IS NULL)
          OR (r.status = 'edited' AND d.decision = 'edit' AND d.edited_payload IS NOT NULL))
        AND a.after_snapshot->'payload' = coalesce(d.edited_payload, r.payload)
        AND r.payload->>'kind' = 'load_change' AND r.payload->>'templateExerciseId' = old_slot.id::text
        AND a.after_snapshot->'payload' = (r.payload || jsonb_build_object('toLoad', revised.target_load))
        AND prior.target_load <> revised.target_load AND prior.target_load_unit = revised.target_load_unit
        AND prior.target_load_unit::text = r.payload->>'loadUnit'
        AND to_jsonb(prior.target_load) = r.payload->'fromLoad'
        AND prior.rep_range_min = revised.rep_range_min AND prior.rep_range_max = revised.rep_range_max
        AND prior.sets = revised.sets
      ORDER BY a.applied_at DESC, r.id DESC LIMIT 8
    )
    SELECT c.recommendation_id, c.exercise_name, c.decision_status, c.applied_at,
           c.from_load::float8, c.to_load::float8, c.unit, sample.side,
           ws.id AS session_id, ws.local_date::text AS local_date,
           (o.id IS NOT NULL AND se.matches = 1) AS complete_plan,
           coalesce((
             se.exercise_id = c.exercise_id AND se.modification_type IN ('as_planned','skipped')
             AND se.substituted_for_exercise_id IS NULL
             AND se.source_slot_lineage_id = c.slot_lineage
             AND se.planned_from_template_exercise_id = sample.slot_id
             AND se.prescribed_semantics_version = 1 AND se.prescribed_metric_type = 'weight_reps'
             AND se.prescribed_load_type = 'barbell' AND se.prescribed_load_semantics = 'total'
             AND se.prescribed_counting_semantics_version = 1 AND se.prescribed_counting_basis = 'not_applicable'
             AND se.target_load = sample.load AND se.target_load_unit = c.unit
             AND se.target_sets = c.sets AND se.target_reps_min = c.rep_range_min AND se.target_reps_max = c.rep_range_max
             AND (o.id IS NULL OR (o.planned_exercise_id = c.exercise_id
               AND o.planned_load = sample.load AND o.planned_load_unit = c.unit
               AND o.planned_reps_min = c.rep_range_min AND o.planned_reps_max = c.rep_range_max
               AND o.planned_load_percent IS NULL AND o.planned_load_text IS NULL))
             AND (cs.id IS NULL OR (se.modification_type = 'as_planned'
               AND cs.set_no = o.kind_ordinal + 1 AND cs.metric_type = se.prescribed_metric_type
               AND cs.performed_semantics_version = 1 AND cs.performed_load_type = se.prescribed_load_type
               AND cs.performed_load_semantics = se.prescribed_load_semantics
               AND cs.load_entry_meaning = 'total_system' AND cs.duration_seconds IS NULL AND cs.distance_km IS NULL
               AND cs.weight >= 0 AND cs.weight < 'Infinity'::float8 AND cs.weight_unit IS NOT NULL AND cs.reps > 0
               AND equip.profile_kind = 'plate_loaded_implement' AND equip.geometry_certainty = 'known'
               AND equip.equipment_item_id IS NOT NULL AND equip.selection_provenance IN ('user_selected', 'auto_unique')
               AND o.equipment_snapshot_id = equip.id
               AND equip.unit IS NOT NULL AND equip.unit::text = equip.geometry_snapshot->>'unit'))
           ), false) AS compatible,
           CASE WHEN equip.id IS NOT NULL THEN jsonb_build_array(
             equip.profile_kind, equip.equipment_item_id, equip.attachment_item_id, equip.unit, equip.configuration_hash
           )::text END AS setup,
           ${outcome} AS outcome
    FROM changes c
    CROSS JOIN LATERAL (VALUES
      ('before', c.old_version, c.old_day, c.old_slot, c.from_load),
      ('after', c.new_version, c.new_day, c.new_slot, c.to_load)
    ) sample(side, version_id, template_id, slot_id, load)
    LEFT JOIN LATERAL (
      SELECT w.id, w.started_at, w.local_date
      FROM workout_sessions w
      WHERE w.user_id = ${userId}::uuid AND w.status = 'completed' AND w.archived_at IS NULL
        AND w.source = 'tracker' AND w.performed_time_precision = 'instant'
        AND w.source_program_id = c.program_id AND w.source_program_version_id = sample.version_id
        AND w.template_id = sample.template_id AND w.source_day_lineage_id = c.day_lineage
        AND w.finished_at >= w.started_at AND w.finished_at <= now()
        AND CASE WHEN sample.side = 'before' THEN w.finished_at < c.applied_at ELSE w.started_at > c.applied_at END
      ORDER BY CASE WHEN sample.side = 'before' THEN w.started_at END DESC, w.started_at, w.id LIMIT 4
    ) ws ON true
    LEFT JOIN LATERAL (
      SELECT s.*, count(*) OVER () AS matches FROM session_exercises s
      WHERE s.session_id = ws.id AND (s.planned_from_template_exercise_id = sample.slot_id OR s.source_slot_lineage_id = c.slot_lineage)
      ORDER BY s.id LIMIT 1
    ) se ON true
    LEFT JOIN generate_series(0, c.sets - 1) planned(ordinal) ON ws.id IS NOT NULL
    LEFT JOIN session_occurrences o ON o.session_exercise_id = se.id AND o.session_id = ws.id
      AND o.origin = 'planned' AND o.kind = 'working_set' AND o.kind_ordinal = planned.ordinal
    LEFT JOIN completed_sets cs ON cs.id = o.completed_set_id AND cs.session_exercise_id = se.id
      AND o.outcome = 'completed' AND NOT cs.is_warmup AND NOT cs.exclude_from_analytics AND cs.archived_at IS NULL
    LEFT JOIN session_equipment_snapshots equip ON equip.id = cs.equipment_snapshot_id
      AND equip.session_id = ws.id AND equip.session_exercise_id = se.id AND equip.user_id = ${userId}::uuid
    ORDER BY c.applied_at DESC, c.recommendation_id DESC, ws.started_at DESC, ws.id, planned.ordinal
  `));
  const groups = Map.groupBy(rows, (row) => row.recommendationId);
  return Array.from(groups.values(), (group) => {
    const row = group[0];
    return compareReviewedLoad({
      recommendationId: row.recommendationId, exerciseName: row.exerciseName,
      decisionStatus: row.decisionStatus, appliedAt: new Date(row.appliedAt),
      fromLoad: row.fromLoad, toLoad: row.toLoad, unit: row.unit,
    }, group.flatMap((entry) => entry.sessionId ? [{ ...entry, sessionId: entry.sessionId }] : []));
  });
}
