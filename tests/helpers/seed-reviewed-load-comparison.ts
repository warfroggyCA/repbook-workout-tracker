import { and, eq } from "drizzle-orm";
import type { Db } from "@/db";
import {
  adaptationEvents, barbellConfigs, completedSets, equipmentItems, exerciseEquipmentRequirements,
  exercises, plateInventory, programs, recommendations,
  sessionEquipmentSnapshots, sessionExercises, sessionOccurrences, userDecisions,
  workoutSessions, workoutTemplateExercises, workoutTemplates,
} from "@/db/schema";
import { PROGRESSION_REVIEW_SOURCE_VERSION, withRecommendationReviewEvidence } from "@/lib/review-evidence";
import { activateProgramAtomically } from "@/services/program-activation";
import { publishRecommendationProgramVersion } from "@/services/program-publication";
import { approveRecommendationDecision } from "@/services/recommendation-decisions";
import { mutateSessionEquipmentSelection } from "@/services/session-equipment-selection";
import { logWorkoutSet, startWorkoutSession } from "@/services/session-lifecycle";

/** Disposable synthetic owner with a profile and no open workout. */
export async function seedReviewedLoadComparison(
  db: Db,
  userId: string,
  options: {
    exerciseName?: string;
    editedToLoad?: number;
    lastWorkout?: "mixed_metrics" | "different_setup" | "imported_setup" |
      "missing_unit" | "contradictory_unit";
  } = {},
) {
  const { editedToLoad } = options;
  const [exercise] = await db.insert(exercises).values({
    userId, name: options.exerciseName ?? `Synthetic squat ${crypto.randomUUID().slice(0, 8)}`,
    movementPattern: "squat", primaryMuscles: ["quadriceps"], loadType: "barbell",
    metricType: "weight_reps", loadSemantics: "total",
  }).returning();
  async function addBar(label: string) {
    const [item] = await db.insert(equipmentItems).values({
      userId, type: "barbell", label, available: true,
    }).returning();
    await db.insert(barbellConfigs).values({
      userId, equipmentItemId: item.id, label, barType: "olympic", loadingKind: "olympic",
      unit: "lb", sharedPlatePoolCompatible: true, barWeight: 45, collarWeight: 0,
    });
    return item.id;
  }
  const barId = await addBar("Training bar");
  await db.insert(plateInventory).values([
    { userId, denomination: 25, unit: "lb", quantity: 2 },
    { userId, denomination: 2.5, unit: "lb", quantity: 4 },
    { userId, denomination: 1.25, unit: "lb", quantity: 2 },
  ]);
  await db.insert(exerciseEquipmentRequirements).values([
    { exerciseId: exercise.id, equipmentType: "barbell" },
    { exerciseId: exercise.id, equipmentType: "plates" },
  ]);
  const activation = await activateProgramAtomically(db, {
    userId, loadUnit: "lb", programName: "Synthetic load comparison",
    days: [{ name: "Squat day", exercises: [{
      exerciseId: exercise.id, sets: 3, repMin: 6, repMax: 8, targetLoad: 100,
      targetLoadUnit: "lb", restSec: 90, supersetKey: null, notes: null,
    }] }],
    destination: "create_new_active",
    changeSummary: "Synthetic comparison", auditAction: "program.activate", auditSummary: "Synthetic comparison",
  });
  if (!activation.ok) throw new Error(activation.reason);
  async function currentDay() {
    const [day] = await db.select({
      id: workoutTemplates.id, slotId: workoutTemplateExercises.id,
      lineage: workoutTemplateExercises.lineageId,
    }).from(programs).innerJoin(workoutTemplates, eq(workoutTemplates.programVersionId, programs.currentVersionId))
      .innerJoin(workoutTemplateExercises, eq(workoutTemplateExercises.workoutTemplateId, workoutTemplates.id))
      .where(and(eq(programs.id, programId), eq(programs.userId, userId)));
    return day;
  }
  const { programId } = activation;
  async function train(dayId: string, date: string, weight: number, variant?: typeof options.lastWorkout) {
    const at = new Date(date + "T12:00:00Z");
    const result = await startWorkoutSession(db, userId, dayId, 45, { now: () => at });
    if (result.outcome !== "created") throw new Error("Expected a fresh synthetic workout");
    const sessionId = result.sessionId;
    const [slot] = await db.select().from(sessionExercises).where(eq(sessionExercises.sessionId, sessionId));
    const selection = await mutateSessionEquipmentSelection(db, userId, {
      operation: "select", sessionExerciseId: slot.id, clientKey: crypto.randomUUID(),
      equipmentItemId: variant === "different_setup" ? await addBar("Second bar") : barId,
      attachmentItemId: null, expectedCurrentSnapshotId: null, provenance: "user_selected",
    });
    if (selection.outcome !== "applied" || !selection.snapshotId) {
      throw new Error(`Synthetic bar selection failed (${selection.outcome}).`);
    }
    let equipmentSnapshotId = selection.snapshotId;
    const occurrences = await db.select().from(sessionOccurrences).where(and(
      eq(sessionOccurrences.sessionExerciseId, slot.id), eq(sessionOccurrences.kind, "working_set"),
    )).orderBy(sessionOccurrences.kindOrdinal);
    // Only the negative fixtures need evidence that a live writer would reject.
    if (variant === "imported_setup" || variant === "missing_unit" || variant === "contradictory_unit") {
      const [equipment] = await db.select().from(sessionEquipmentSnapshots)
        .where(eq(sessionEquipmentSnapshots.id, equipmentSnapshotId));
      const [alternate] = await db.insert(sessionEquipmentSnapshots).values({
        ...equipment, id: crypto.randomUUID(),
        selectionProvenance: variant === "imported_setup" ? "imported" : equipment.selectionProvenance,
        unit: variant === "missing_unit" ? null : variant === "contradictory_unit" ? "kg" : equipment.unit,
      }).returning();
      equipmentSnapshotId = alternate.id;
    }
    const setIds: string[] = [];
    for (const occurrence of occurrences) {
      if (!variant || variant === "different_setup") {
        const saved = await logWorkoutSet(db, userId, {
          sessionExerciseId: slot.id, setNo: occurrence.kindOrdinal + 1, clientKey: crypto.randomUUID(),
          occurrenceId: occurrence.id, expectedOccurrenceRevision: occurrence.revision,
          performedExerciseId: exercise.id, performedSemanticsVersion: 1,
          performedLoadType: "barbell", performedLoadSemantics: "total",
          metricType: "weight_reps", weight, weightUnit: "lb", reps: 8,
          distanceKm: null, durationSeconds: null, rpe: 8,
          equipmentSnapshotId, loadEntryMeaning: "total_system", observedCompletedAtISO: at.toISOString(),
        });
        if (saved.outcome !== "saved") throw new Error(`Synthetic set failed (${saved.outcome}).`);
        setIds.push(saved.setId);
        continue;
      }
      const assisted = variant === "mixed_metrics" && occurrence.kindOrdinal === 0;
      const timed = variant === "mixed_metrics" && occurrence.kindOrdinal === 1;
      const [set] = await db.insert(completedSets).values({
        sessionExerciseId: slot.id, setNo: occurrence.kindOrdinal + 1,
        weight, weightUnit: "lb", reps: timed ? null : 8, durationSeconds: timed ? 30 : null, rpe: 8,
        metricType: assisted ? "assisted_reps" : timed ? "weight_duration_per_side" : "weight_reps",
        performedSemanticsVersion: 1, performedLoadType: "barbell",
        performedLoadSemantics: assisted ? "assistance" : "total", equipmentSnapshotId, loadEntryMeaning: "total_system",
        loggedAt: at,
      }).returning();
      await db.update(sessionOccurrences).set({
        outcome: "completed", revision: occurrence.revision + 1, resolvedAt: at, completedSetId: set.id,
        equipmentSnapshotId,
      }).where(eq(sessionOccurrences.id, occurrence.id));
      setIds.push(set.id);
    }
    await db.update(workoutSessions).set({
      status: "completed", finishedAt: new Date(at.getTime() + 30 * 60_000),
    }).where(eq(workoutSessions.id, sessionId));
    return { sessionId, exerciseId: slot.id, equipmentSnapshotId, setIds };
  }
  const original = await currentDay();
  const before = [
    await train(original.id, "2026-01-01", 100),
    await train(original.id, "2026-01-05", 100),
    await train(original.id, "2026-01-09", 100),
  ];
  const payload = {
    kind: "load_change" as const, templateExerciseId: original.slotId,
    fromLoad: 100, toLoad: 105, loadUnit: "lb" as const,
  };
  const [recommendation] = await db.insert(recommendations).values({
    userId, source: "rule", status: "pending", ruleId: "double_progression",
    exerciseId: exercise.id, sourceTemplateExerciseId: original.slotId, sourceSlotLineageId: original.lineage,
    payload, reason: "Three recorded squat workouts at the earlier target.",
    evidence: withRecommendationReviewEvidence({
      signals: { cleanExposures: 3, fromLoad: 100, toLoad: 105 },
      sessionIds: before.map((workout) => workout.sessionId),
      setIds: before.flatMap((workout) => workout.setIds),
    }, { payload, producer: "progression_rules", sourceVersion: PROGRESSION_REVIEW_SOURCE_VERSION }),
  }).returning();
  const recommendationId = recommendation.id;
  const approved = await approveRecommendationDecision(db, userId, {
    recommendationId, expectedReviewRevision: recommendation.reviewRevision,
    expectedDeferRevision: recommendation.deferRevision, editedToLoad,
  }, { publishProgramVersion: publishRecommendationProgramVersion });
  if (!approved.ok) throw new Error(approved.reason);
  // Place the synthetic publication between the synthetic training dates.
  const appliedAt = new Date("2026-01-10T12:00:00Z");
  await db.update(adaptationEvents).set({ appliedAt }).where(eq(adaptationEvents.recommendationId, recommendationId));
  await db.update(recommendations).set({ decidedAt: appliedAt }).where(eq(recommendations.id, recommendationId));
  await db.update(userDecisions).set({ decidedAt: appliedAt }).where(eq(userDecisions.recommendationId, recommendationId));
  const changed = await currentDay();
  const after = [
    await train(changed.id, "2026-01-12", 100),
    await train(changed.id, "2026-01-16", editedToLoad ?? 105),
    await train(changed.id, "2026-01-20", editedToLoad ?? 105, options.lastWorkout),
  ];
  return { recommendationId, appliedAt, before, after, programId };
}
