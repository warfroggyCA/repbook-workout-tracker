import { and, eq, gt, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { Db } from "@/db";
import {
  equipmentItems, exercises, painLogs, programs, programVersions,
  sessionEquipmentSnapshots, sessionExercises, workoutSessions,
  workoutTemplateExercises, workoutTemplates,
} from "@/db/schema";
import type { PatternFlag } from "@/engine/constraint-filter";
import { progressionConfig } from "@/engine/progression/config";
import { classifyPainHold, type PainHoldEvidence } from "@/engine/progression/pain-hold";
import { programDayIntentSchema, programSlotIntentSchema } from "@/lib/program-document";
import type { WorkoutRehearsalIntent } from "@/lib/workout-rehearsal";
import { distinctPlanningNote } from "@/lib/day-guidance";

export type WorkoutRehearsalSource = {
  dayGuidance?: string;
  intentBySessionExerciseId: Record<string, WorkoutRehearsalIntent>;
  equipmentItemBySessionExerciseId: Record<string, string>;
  restrictedSessionExerciseIds: string[];
};

type PresentedSession = Pick<typeof workoutSessions.$inferSelect,
  "id" | "historyRevision" | "templateId" | "sourceProgramId" |
  "sourceProgramVersionId" | "sourceDayLineageId"
> & {
  exercises: Pick<typeof sessionExercises.$inferSelect,
    "id" | "exerciseId" | "currentEquipmentSnapshotId" | "modificationType" | "orderIdx" |
    "targetSets" | "plannedFromTemplateExerciseId" | "sourceSlotLineageId"
  >[];
};

/** One statement for the open workout. Never consult the active Program pointer. */
export async function loadWorkoutRehearsalSource(
  db: Db,
  userId: string,
  session: PresentedSession,
  flags: ReadonlyMap<string, PatternFlag>,
  now = new Date(),
): Promise<WorkoutRehearsalSource | null> {
  const source: WorkoutRehearsalSource = {
    intentBySessionExerciseId: {},
    equipmentItemBySessionExerciseId: {},
    restrictedSessionExerciseIds: [],
  };
  const expected = new Map(session.exercises.map((exercise) => [exercise.id, exercise]));
  if (!expected.size || expected.size !== session.exercises.length) return null;

  // Match loadExercisePainHold in one batch. Only a restriction flag reaches the client.
  const since = new Date(now.getTime() - progressionConfig.painWindowDays * 86_400_000);
  const recent = db.select({
    exerciseId: painLogs.exerciseId,
    evidence: sql<(Omit<PainHoldEvidence, "createdAt"> & { createdAt: string })[]>`
      jsonb_agg(jsonb_build_object(
        'id', ${painLogs.id}, 'sessionId', ${painLogs.sessionId},
        'severity', ${painLogs.severity}, 'createdAt', ${painLogs.createdAt}
      ))
    `.as("evidence"),
  }).from(painLogs)
    .innerJoin(workoutSessions, eq(workoutSessions.id, painLogs.sessionId))
    .where(and(
      eq(painLogs.userId, userId), eq(workoutSessions.userId, userId),
      eq(workoutSessions.status, "completed"),
      isNull(workoutSessions.archivedAt), isNull(painLogs.archivedAt),
      inArray(painLogs.exerciseId, [...new Set(session.exercises.map((row) => row.exerciseId))]),
      gt(painLogs.createdAt, since), lte(painLogs.createdAt, now),
      gt(painLogs.severity, 0), lte(painLogs.severity, 10),
      sql`length(btrim(${painLogs.bodyPart})) BETWEEN 1 AND 50`,
    ))
    .groupBy(painLogs.exerciseId).as("recent");

  const se = sessionExercises;
  const slot = workoutTemplateExercises;
  const snapshot = sessionEquipmentSnapshots;
  const rows = await db.select({
    id: se.id, exerciseId: se.exerciseId, currentEquipmentSnapshotId: se.currentEquipmentSnapshotId,
    modificationType: se.modificationType, targetSets: se.targetSets, orderIdx: se.orderIdx,
    plannedFromTemplateExerciseId: se.plannedFromTemplateExerciseId,
    sourceSlotLineageId: se.sourceSlotLineageId,
    movementPattern: exercises.movementPattern, evidence: recent.evidence,
    itemId: equipmentItems.id, selectedItemId: snapshot.equipmentItemId,
    dayIntent: workoutTemplates.intent, dayNotes: workoutTemplates.notes, slotIntent: slot.intent,
  }).from(workoutSessions)
    .innerJoin(se, eq(se.sessionId, workoutSessions.id))
    .innerJoin(exercises, and(eq(exercises.id, se.exerciseId),
      or(isNull(exercises.userId), eq(exercises.userId, userId))))
    .leftJoin(recent, eq(recent.exerciseId, se.exerciseId))
    .leftJoin(snapshot, and(eq(snapshot.id, se.currentEquipmentSnapshotId),
      eq(snapshot.sessionExerciseId, se.id), eq(snapshot.sessionId, se.sessionId),
      eq(snapshot.userId, userId)))
    .leftJoin(equipmentItems, and(eq(equipmentItems.id, snapshot.equipmentItemId),
      eq(equipmentItems.userId, userId), eq(equipmentItems.available, true),
      inArray(snapshot.selectionProvenance, ["user_selected", "auto_unique"]),
      gt(equipmentItems.quantity, 0)))
    .leftJoin(programs, and(eq(programs.id, workoutSessions.sourceProgramId),
      eq(programs.userId, userId)))
    .leftJoin(programVersions, and(eq(programVersions.programId, programs.id),
      eq(programVersions.id, workoutSessions.sourceProgramVersionId),
      inArray(programVersions.documentSchemaVersion, [2, 3])))
    .leftJoin(workoutTemplates, and(eq(workoutTemplates.programVersionId, programVersions.id),
      eq(workoutTemplates.id, workoutSessions.templateId),
      eq(workoutTemplates.lineageId, workoutSessions.sourceDayLineageId)))
    .leftJoin(slot, and(eq(slot.workoutTemplateId, workoutTemplates.id),
      eq(slot.id, se.plannedFromTemplateExerciseId), eq(slot.lineageId, se.sourceSlotLineageId),
      eq(slot.exerciseId, se.exerciseId), eq(se.modificationType, "as_planned"),
      isNull(se.substitutedForExerciseId)))
    .where(and(
      eq(workoutSessions.userId, userId), eq(workoutSessions.id, session.id),
      eq(workoutSessions.status, "in_progress"), isNull(workoutSessions.archivedAt),
      eq(workoutSessions.historyRevision, session.historyRevision),
      sql`${workoutSessions.templateId} IS NOT DISTINCT FROM ${session.templateId}::uuid`,
      sql`${workoutSessions.sourceProgramId} IS NOT DISTINCT FROM ${session.sourceProgramId}::uuid`,
      sql`${workoutSessions.sourceProgramVersionId} IS NOT DISTINCT FROM ${session.sourceProgramVersionId}::uuid`,
      sql`${workoutSessions.sourceDayLineageId} IS NOT DISTINCT FROM ${session.sourceDayLineageId}::uuid`,
    )).orderBy(se.orderIdx)
    // This optional read cannot block logging. Unknown restrictions disable rehearsal.
    .catch(() => null);

  // Setup changes and substitutions can happen between the page and this read.
  if (!rows || rows.length !== expected.size || rows.some((row) => {
    const original = expected.get(row.id);
    return !original || original.exerciseId !== row.exerciseId || original.orderIdx !== row.orderIdx ||
      original.currentEquipmentSnapshotId !== row.currentEquipmentSnapshotId ||
      original.modificationType !== row.modificationType || original.targetSets !== row.targetSets ||
      original.plannedFromTemplateExerciseId !== row.plannedFromTemplateExerciseId ||
      original.sourceSlotLineageId !== row.sourceSlotLineageId;
  })) return null;

  const day = programDayIntentSchema.safeParse(rows[0].dayIntent).data;
  // The joined day belongs to the exact version this workout started from.
  const notes = rows[0].dayNotes?.trim();
  const guidance = [distinctPlanningNote(notes, day?.note), notes].filter(Boolean).join("\n");
  if (guidance) source.dayGuidance = guidance;
  const anchors = day?.identity.anchorSlotLineageIds ?? [];
  const lineages = rows.flatMap((row) => row.sourceSlotLineageId ?? []);
  const reviewedDay = day && new Set(lineages).size === lineages.length &&
    (day.identity.kind !== "anchor_slots" || anchors.length > 0) &&
    anchors.every((anchor) => lineages.includes(anchor));

  for (const row of rows) {
    if (row.itemId) source.equipmentItemBySessionExerciseId[row.id] = row.itemId;
    const flag = flags.get(row.movementPattern);
    const held = row.evidence && classifyPainHold({
      exerciseName: "This exercise", now,
      evidence: row.evidence.map((item) => ({ ...item, createdAt: new Date(item.createdAt) })),
    }).blocksProgression;
    if (flag?.avoid || flag?.cautious || held || (row.selectedItemId && !row.itemId)) {
      source.restrictedSessionExerciseIds.push(row.id);
    }
    if (!reviewedDay || !row.sourceSlotLineageId || row.targetSets == null) continue;
    const intent = programSlotIntentSchema.safeParse(row.slotIntent).data;
    if (!intent || intent.minimumDose.unit !== "sets" || intent.idealDose.unit !== "sets" ||
        row.targetSets < intent.minimumDose.value || row.targetSets > intent.idealDose.value) continue;
    source.intentBySessionExerciseId[row.id] = {
      priority: intent.priority,
      minimumSets: intent.minimumDose.value,
      protectedOrder: intent.protectedOrder,
      omissionPolicy: intent.omissionPolicy,
      anchor: intent.role === "anchor" || anchors.includes(row.sourceSlotLineageId),
    };
  }
  return source;
}
