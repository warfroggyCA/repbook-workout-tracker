import { sql } from "drizzle-orm";
import type { Db } from "@/db";
import { resultRows } from "@/db/result";
import {
  bulkActivityArchivePreviewFromRow,
  bulkActivityArchivePreviewSql,
  type SampleHistoryArchivePreview,
} from "@/services/archive";
import { sampleHistoryScopeSql } from "@/services/sample-history-scope";

export type CompletedHistoryContextualNote = {
  id: string;
  body: string;
  coachVisible: boolean;
  inputMode: "typed" | "reviewed_dictation";
  attachmentKind: string;
  sessionExerciseId: string | null;
  occurrenceId: string | null;
  completedSetId: string | null;
  capturedContext: Record<string, unknown>;
  revision: number;
  recordedAt: Date;
};

/** Owner-visible observations for one completed workout, bounded and ordered. */
export async function getCompletedHistoryContextualNotes(
  db: Db,
  userId: string,
  sessionId: string
): Promise<CompletedHistoryContextualNote[]> {
  const rows = resultRows(await db.execute(sql`
    SELECT note.id, note.body, note.coach_visible, note.input_mode,
      note.attachment_kind, note.session_exercise_id, note.occurrence_id,
      note.completed_set_id, note.captured_context, note.revision,
      note.recorded_at
    FROM contextual_notes note
    JOIN workout_sessions session ON session.id = note.session_id
    WHERE note.user_id = ${userId}::uuid
      AND note.session_id = ${sessionId}::uuid
      AND note.archived_at IS NULL
      AND session.user_id = ${userId}::uuid
      AND session.status = 'completed'
      AND session.archived_at IS NULL
    ORDER BY note.recorded_at, note.id
  `));
  return rows.map((row) => ({
    id: String(row.id),
    body: String(row.body),
    coachVisible: Boolean(row.coach_visible),
    inputMode:
      row.input_mode === "reviewed_dictation" ? "reviewed_dictation" : "typed",
    attachmentKind: String(row.attachment_kind),
    sessionExerciseId:
      row.session_exercise_id == null ? null : String(row.session_exercise_id),
    occurrenceId: row.occurrence_id == null ? null : String(row.occurrence_id),
    completedSetId:
      row.completed_set_id == null ? null : String(row.completed_set_id),
    capturedContext:
      row.captured_context && typeof row.captured_context === "object"
        ? (row.captured_context as Record<string, unknown>)
        : {},
    revision: Number(row.revision),
    recordedAt: new Date(String(row.recorded_at)),
  }));
}

/** Fixed-size maintenance controls for the History page in one read. */
export async function getHistoryPageMaintenance(db: Db, userId: string) {
  const row = resultRows(
    await db.execute(sql`
      WITH ${sampleHistoryScopeSql(userId)}, activity_preview AS (
        ${bulkActivityArchivePreviewSql(userId)}
      )
      SELECT
        scope.record_counts, scope.membership_digest,
        activity_preview.activities,
        activity_preview.activity_fingerprint,
        activity_preview.earliest,
        activity_preview.latest
      FROM activity_preview CROSS JOIN scope
    `)
  )[0];
  const samplePreview: SampleHistoryArchivePreview = {
    ...(row.record_counts as Omit<SampleHistoryArchivePreview, "membershipDigest">),
    membershipDigest: String(row.membership_digest),
  };
  const activityArchivePreview = bulkActivityArchivePreviewFromRow(row);
  return {
    testSessionCount: samplePreview.workouts,
    samplePreview,
    activityArchivePreview,
  };
}
