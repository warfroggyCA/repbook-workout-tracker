import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { resultRows } from "@/db/result";
import {
  recommendations,
  sessionOccurrences,
  workoutSessions,
} from "@/db/schema";
import {
  getActiveProgramVersionWithSchedule,
  getTemplatesWithSlots,
  type TemplateWithSlots,
} from "./program";
import { localDateDifference, workoutLocalDate } from "@/lib/workout-calendar";
import { filterRecommendationsEligibleForAction } from "./recommendation-evidence-eligibility";
import {
  classifyActiveSessionTiming,
  type ActiveSessionTiming,
} from "@/lib/active-session-timing";
import type { ScheduledProgramEventIntentSnapshot } from "@/lib/program-schedule";
import { workingSetDisplayPosition } from "@/lib/session-occurrences";

export type TodayData = {
  programName: string;
  nextTemplate: TemplateWithSlots | null;
  nextTemplateReason:
    | {
        kind: "after_completed_program_day";
        previousTemplateName: string;
        previousLocalDate: string;
      }
    | { kind: "no_completed_program_day" }
    | { kind: "program_changed" };
  allTemplates: TemplateWithSlots[];
  lastDoneByTemplateId: Record<string, string>;
  currentLocalDate: string;
  daysSinceLastSession: number | null;
  inProgressSessionId: string | null;
  inProgressSessionName: string | null;
  inProgressSessionStartedAtISO: string | null;
  inProgressTiming: ActiveSessionTiming | null;
  schedule: {
    scheduleVersionId: string;
    scheduleVersionHash: string;
    complete: boolean;
    nextEvent: {
      id: string;
      kind: "resistance" | "cardio" | "recovery" | "rest";
      scheduleKind: "fixed_7_day" | "rolling";
      revision: number;
      phaseName: string;
      currentLocalDate: string;
      originalLocalDate: string;
      programWeek: number;
      cyclePosition: number;
      routineLineageId: string | null;
      intentSnapshot: ScheduledProgramEventIntentSnapshot;
      sourceProgramVersionChanged: boolean;
      routineUnavailable: boolean;
    } | null;
  } | null;
  inProgressOccurrences: Array<{
    id: string;
    sequenceIdx: number;
    kind: string;
    outcome: string;
    label: string | null;
    plannedExerciseName: string | null;
    plannedExerciseId: string | null;
    currentExerciseId: string | null;
    currentExerciseName: string | null;
    origin: string;
    workingSetLabel: string | null;
    plannedRepsMin: number | null;
    plannedRepsMax: number | null;
    plannedLoad: number | null;
    plannedLoadUnit: "lb" | "kg" | null;
    plannedLoadPercent: number | null;
    plannedLoadText: string | null;
    plannedRestSec: number | null;
    groupRound: number | null;
    groupMemberOrderIdx: number | null;
  }>;
};

/**
 * Rotation rule: the next workout is the day lineage after the most recently
 * completed day still in the Program, cycling in current-version order. Template-less
 * sessions (quick logs) must not reset the rotation — but they do count as
 * training days for the gap calculation, which uses the newest session of
 * any kind. The values are lineage IDs even though this legacy helper keeps
 * its original name. Pure so the rule is unit-testable.
 */
export function pickNextTemplateId(
  templateIdsInOrder: string[],
  recentCompletedTemplateIds: Array<string | null>
): string {
  for (const lineage of recentCompletedTemplateIds) {
    if (lineage == null) continue;
    const idx = templateIdsInOrder.indexOf(lineage);
    if (idx >= 0) {
      return templateIdsInOrder[(idx + 1) % templateIdsInOrder.length];
    }
  }
  return templateIdsInOrder[0];
}

/** One snapshot for the training gap and routine history. The database returns
 * at most one row per current day plus one marker for retired days. */
async function getRotationHistory(
  db: Db,
  userId: string,
  programId: string,
  versionId: string,
) {
  const rows = await db.execute(sql`
    WITH latest_training AS (
      SELECT local_date
      FROM workout_sessions
      WHERE user_id = ${userId}::uuid AND status = 'completed' AND archived_at IS NULL
      ORDER BY started_at DESC, id DESC
      LIMIT 1
    ), last_by_day AS (
      SELECT DISTINCT ON (current_day.lineage_id)
        current_day.lineage_id, ws.local_date, ws.started_at, ws.id
      FROM workout_sessions ws
      LEFT JOIN workout_templates physical ON physical.id = ws.template_id
      LEFT JOIN program_versions source_version
        ON source_version.id = coalesce(ws.source_program_version_id, physical.program_version_id)
      LEFT JOIN workout_templates current_day
        ON current_day.program_version_id = ${versionId}::uuid
       AND current_day.lineage_id = coalesce(ws.source_day_lineage_id, physical.lineage_id)
      WHERE ws.user_id = ${userId}::uuid AND ws.status = 'completed' AND ws.archived_at IS NULL
        AND (
          -- Legacy rows without a frozen lineage require a retained physical link.
          (ws.source_program_id IS NULL AND ws.template_id IS NOT NULL
            AND source_version.program_id = ${programId}::uuid)
          OR
          -- Keep durable lineage when the physical row is gone. Contradictory
          -- retained evidence cannot move this Program's rotation.
          (ws.source_program_id = ${programId}::uuid
            AND (source_version.id IS NULL OR source_version.program_id = ws.source_program_id)
            AND (physical.id IS NULL OR (
              physical.program_version_id = ws.source_program_version_id
              AND physical.lineage_id = ws.source_day_lineage_id
            )))
        )
      ORDER BY current_day.lineage_id, ws.started_at DESC, ws.id DESC
    )
    SELECT to_char(latest_training.local_date, 'YYYY-MM-DD') AS last_training_date,
           last_by_day.lineage_id,
           to_char(last_by_day.local_date, 'YYYY-MM-DD') AS day_date
    FROM latest_training LEFT JOIN last_by_day ON true
    ORDER BY last_by_day.started_at DESC, last_by_day.id DESC
  `);
  return resultRows<{
    last_training_date: string;
    lineage_id: string | null;
    day_date: string | null;
  }>(rows);
}

/**
 * Next workout = the template after the most recently completed one, cycling
 * in template order. Gap days feed the deterministic gap rule (plan §7).
 */
export async function getTodayData(
  db: Db,
  userId: string,
  timezone: string,
  now = new Date(),
): Promise<TodayData | null> {
  const [active, inProgress] = await Promise.all([
    getActiveProgramVersionWithSchedule(db, userId),
    db.query.workoutSessions.findFirst({
      where: and(
        eq(workoutSessions.userId, userId),
        eq(workoutSessions.status, "in_progress"),
        isNull(workoutSessions.archivedAt)
      ),
      columns: { id: true, templateName: true, startedAt: true },
      with: {
        occurrences: {
          orderBy: asc(sessionOccurrences.sequenceIdx),
          with: {
            plannedExercise: { columns: { name: true } },
            sessionExercise: {
              columns: { exerciseId: true },
              with: { exercise: { columns: { name: true } } },
            },
          },
        },
      },
    }),
  ]);
  if (!active) return null;
  const currentLocalDate = workoutLocalDate(now, timezone);

  const [templates, history] = await Promise.all([
    getTemplatesWithSlots(db, active.version.id),
    getRotationHistory(db, userId, active.program.id, active.version.id),
  ]);
  if (!templates.length) return null;
  const currentTemplateByLineage = new Map(
    templates.map((template) => [
      template.template.lineageId,
      template,
    ])
  );
  const lastDoneByTemplateId: Record<string, string> = {};
  for (const day of history) {
    if (!day.lineage_id || !day.day_date) continue;
    const current = currentTemplateByLineage.get(day.lineage_id);
    if (current) lastDoneByTemplateId[current.template.id] = day.day_date;
  }

  const nextTemplateLineageId = pickNextTemplateId(
    templates.map((t) => t.template.lineageId),
    history.map((day) => day.lineage_id)
  );
  const legacyNextTemplate =
    currentTemplateByLineage.get(nextTemplateLineageId) ?? templates[0];
  const scheduledTemplate =
    active.schedule?.nextEvent?.kind === "resistance" &&
    active.schedule.nextEvent.routineLineageId
      ? (currentTemplateByLineage.get(
          active.schedule.nextEvent.routineLineageId,
        ) ?? null)
      : null;
  const nextTemplate = active.schedule
    ? scheduledTemplate
    : legacyNextTemplate;

  const lastCompletedProgramDay = history.find((day) => day.lineage_id != null);
  const previousCurrentTemplate = lastCompletedProgramDay?.lineage_id
    ? currentTemplateByLineage.get(lastCompletedProgramDay.lineage_id)
    : null;
  const nextTemplateReason: TodayData["nextTemplateReason"] =
    previousCurrentTemplate && lastCompletedProgramDay?.day_date
      ? {
          kind: "after_completed_program_day",
          previousTemplateName: previousCurrentTemplate.template.name,
          previousLocalDate: lastCompletedProgramDay.day_date,
        }
      : history.some((day) => day.day_date != null)
        ? { kind: "program_changed" }
        : { kind: "no_completed_program_day" };

  // Gap days count ANY completed session — a quick log is still training.
  const lastTrainingDate = history[0]?.last_training_date;
  const daysSinceLastSession = lastTrainingDate
    ? localDateDifference(currentLocalDate, lastTrainingDate)
    : null;

  return {
    programName: active.program.name,
    nextTemplate,
    nextTemplateReason,
    allTemplates: templates,
    lastDoneByTemplateId,
    currentLocalDate,
    daysSinceLastSession,
    inProgressSessionId: inProgress?.id ?? null,
    inProgressSessionName: inProgress?.templateName ?? null,
    inProgressSessionStartedAtISO: inProgress?.startedAt.toISOString() ?? null,
    inProgressTiming: inProgress
      ? classifyActiveSessionTiming(inProgress.startedAt, now)
      : null,
    schedule: active.schedule
      ? {
          scheduleVersionId: active.schedule.version.id,
          scheduleVersionHash: active.schedule.version.contentHash,
          complete: active.schedule.canStartNextCycle,
          nextEvent: active.schedule.nextEvent
            ? {
                id: active.schedule.nextEvent.id,
                kind: active.schedule.nextEvent.kind as "resistance" | "cardio" | "recovery" | "rest",
                scheduleKind: active.schedule.nextEvent.scheduleKind as "fixed_7_day" | "rolling",
                revision: active.schedule.nextEvent.revision,
                phaseName: active.schedule.nextEvent.sourcePhaseName,
                currentLocalDate: active.schedule.nextEvent.currentLocalDate,
                originalLocalDate: active.schedule.nextEvent.originalLocalDate,
                programWeek: active.schedule.nextEvent.programWeek,
                cyclePosition: active.schedule.nextEvent.cyclePosition,
                routineLineageId: active.schedule.nextEvent.routineLineageId,
                intentSnapshot: active.schedule.nextEvent.intentSnapshot,
                sourceProgramVersionChanged:
                  active.schedule.nextEvent.sourceProgramVersionId !== active.version.id,
                routineUnavailable:
                  active.schedule.nextEvent.kind === "resistance" &&
                  scheduledTemplate == null,
              }
            : null,
        }
      : null,
    inProgressOccurrences: (inProgress?.occurrences ?? []).map((occurrence, _, siblings) => ({
      id: occurrence.id,
      sequenceIdx: occurrence.sequenceIdx,
      kind: occurrence.kind,
      outcome: occurrence.outcome,
      label: occurrence.label,
      plannedExerciseName: occurrence.plannedExercise?.name ?? null,
      plannedExerciseId: occurrence.plannedExerciseId,
      currentExerciseId: occurrence.sessionExercise?.exerciseId ?? null,
      currentExerciseName: occurrence.sessionExercise?.exercise.name ?? null,
      origin: occurrence.origin,
      workingSetLabel: occurrence.kind === "working_set"
        ? workingSetDisplayPosition(occurrence, siblings).lowercaseLabel
        : null,
      plannedRepsMin: occurrence.plannedRepsMin,
      plannedRepsMax: occurrence.plannedRepsMax,
      plannedLoad: occurrence.plannedLoad,
      plannedLoadUnit: occurrence.plannedLoadUnit,
      plannedLoadPercent: occurrence.plannedLoadPercent,
      plannedLoadText: occurrence.plannedLoadText,
      plannedRestSec: occurrence.plannedRestSec,
      groupRound: occurrence.groupRound,
      groupMemberOrderIdx: occurrence.groupMemberOrderIdx,
    })),
  };
}

/** One post-authentication wave for every independent Today-page read. */
export async function getTodayPageData(
  db: Db,
  userId: string,
  timezone: string,
  now = new Date(),
) {
  const [today, pendingRows] = await Promise.all([
    getTodayData(db, userId, timezone, now),
    db.query.recommendations.findMany({
      where: and(
        eq(recommendations.userId, userId),
        eq(recommendations.status, "pending"),
        isNull(recommendations.archivedAt)
      ),
      with: { exercise: true },
    }),
  ]);
  const pendingRecs = await filterRecommendationsEligibleForAction(
    db,
    userId,
    pendingRows,
  );
  return { today, pendingRecs };
}

export type LastPerformance = {
  date: Date;
  sets: Array<{
    weight: number | null;
    weightUnit: "lb" | "kg" | null;
    reps: number;
    rpe: number | null;
  }>;
};

/**
 * Most recent completed performance per current logical slot ("last time" on
 * the session screen). Historical physical slots participate only when they
 * belong to the same Program, carry the same lineage, and still represent the
 * same exercise. Results remain keyed by the requested current physical ID.
 */
export async function getLastPerformances(
  db: Db,
  userId: string,
  templateExerciseIds: string[]
): Promise<Record<string, LastPerformance>> {
  if (!templateExerciseIds.length) return {};

  const slotList = sql.join(
    templateExerciseIds.map((id) => sql`${id}::uuid`),
    sql`, `
  );
  const executed = await db.execute(sql`
    WITH requested_slots AS MATERIALIZED (
      SELECT
        current_slot.id AS current_slot_id,
        current_slot.lineage_id,
        current_slot.exercise_id,
        current_version.program_id
      FROM workout_template_exercises current_slot
      JOIN workout_templates current_template
        ON current_template.id = current_slot.workout_template_id
      JOIN program_versions current_version
        ON current_version.id = current_template.program_version_id
      JOIN programs program ON program.id = current_version.program_id
      WHERE current_slot.id IN (${slotList})
        AND program.user_id = ${userId}::uuid
        AND program.status = 'active'
        AND program.archived_at IS NULL
        AND program.current_version_id = current_version.id
    )
    SELECT
      requested.current_slot_id AS slot_id,
      exposure.started_at,
      exposure.session_exercise_id,
      cs.weight,
      cs.weight_unit,
      cs.reps,
      cs.rpe,
      cs.set_no
    FROM requested_slots requested
    JOIN LATERAL (
      SELECT
        ws.started_at,
        se.id AS session_exercise_id
      FROM session_exercises se
      JOIN workout_sessions ws ON ws.id = se.session_id
      JOIN workout_template_exercises historical_slot
        ON historical_slot.id = se.planned_from_template_exercise_id
      JOIN workout_templates historical_template
        ON historical_template.id = historical_slot.workout_template_id
      JOIN program_versions historical_version
        ON historical_version.id = historical_template.program_version_id
      WHERE ws.user_id = ${userId}::uuid
        AND ws.status = 'completed'
        AND ws.archived_at IS NULL
        AND historical_version.program_id = requested.program_id
        AND historical_slot.lineage_id = requested.lineage_id
        AND historical_slot.exercise_id = requested.exercise_id
        AND se.modification_type = 'as_planned'
        AND se.exercise_id = requested.exercise_id
        AND EXISTS (
          SELECT 1
          FROM completed_sets qualifying_set
          JOIN session_occurrences qualifying_occurrence
            ON qualifying_occurrence.completed_set_id = qualifying_set.id
           AND qualifying_occurrence.session_exercise_id = se.id
           AND qualifying_occurrence.kind = 'working_set'
           AND qualifying_occurrence.outcome = 'completed'
          WHERE qualifying_set.session_exercise_id = se.id
            AND qualifying_set.archived_at IS NULL
            AND NOT qualifying_set.is_warmup
            AND qualifying_set.reps IS NOT NULL
        )
      ORDER BY ws.started_at DESC, se.id DESC
      LIMIT 1
    ) exposure ON true
    JOIN completed_sets cs ON cs.session_exercise_id = exposure.session_exercise_id
    JOIN session_occurrences occurrence
      ON occurrence.completed_set_id = cs.id
     AND occurrence.session_exercise_id = exposure.session_exercise_id
     AND occurrence.kind = 'working_set'
     AND occurrence.outcome = 'completed'
    WHERE cs.archived_at IS NULL
      AND NOT cs.is_warmup
      AND cs.reps IS NOT NULL
    ORDER BY requested.current_slot_id, cs.set_no
  `);
  const rows = resultRows<{
    slot_id: string;
    started_at: Date | string;
    session_exercise_id: string;
    weight: number | null;
    weight_unit: "lb" | "kg" | null;
    reps: number;
    rpe: number | null;
  }>(executed);

  const result: Record<string, LastPerformance> = {};
  for (const row of rows) {
    if (!result[row.slot_id]) {
      result[row.slot_id] = {
        date:
          row.started_at instanceof Date
            ? row.started_at
            : new Date(row.started_at),
        sets: [],
      };
    }
    result[row.slot_id].sets.push({
        weight: row.weight,
        weightUnit: row.weight_unit,
        reps: row.reps,
        rpe: row.rpe,
    });
  }
  return result;
}
