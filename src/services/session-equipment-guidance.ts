import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "@/db";
import {
  users, userProfiles, workoutSessions, sessionExercises, plateInventory, equipmentItems,
  exerciseExecutionRequirements, constraints as constraintsTable,
} from "@/db/schema";
import type { SessionRunnerProps } from "@/components/session/types";
import { patternFlags } from "@/engine/constraint-filter";
import { getPreviousComparableSets } from "@/services/previous-comparable-sets";
import { loadWorkoutRehearsalSource } from "@/services/workout-rehearsal-source";
import type { PlateMathConfig } from "@/engine/plate-math";
import { cableGeometryRevision } from "@/services/session-equipment-selection";
import { loadEquipmentLoadProfiles } from "@/services/equipment-load-profiles";
import { buildSessionEquipmentPresentation } from "@/lib/session-equipment-presentation";
import { sessionEquipmentGeometrySnapshotSchema } from "@/lib/session-equipment-snapshot-contract";
import {
  parseSessionEquipmentRequirementsEvidence,
  retainedPrimaryEquipmentCandidateMatchesBroad,
} from "@/lib/session-equipment-requirements";
import { mergeIncrementalEquipmentConfigs } from "@/services/progression";

function activeSession(userId: string, sessionId: string, revision: number) {
  return and(
    eq(workoutSessions.id, sessionId),
    eq(workoutSessions.userId, userId),
    eq(workoutSessions.status, "in_progress"),
    eq(workoutSessions.historyRevision, revision),
    isNull(workoutSessions.archivedAt),
  );
}

function activeEquipmentSource(db: Db, userId: string, sessionId: string, revision: number) {
  return db.query.workoutSessions.findFirst({
    where: activeSession(userId, sessionId, revision),
    columns: {
      id: true, historyRevision: true, templateId: true, sourceProgramId: true,
      sourceProgramVersionId: true, sourceDayLineageId: true,
    },
    with: {
      user: { columns: { analysisEvidenceRevision: true } },
      exercises: {
        orderBy: sessionExercises.orderIdx,
        columns: {
          id: true, exerciseId: true, orderIdx: true, modificationType: true, targetSets: true,
          plannedFromTemplateExerciseId: true, sourceSlotLineageId: true, prescribedSemanticsVersion: true,
          prescribedLoadType: true, targetLoad: true, targetLoadUnit: true, currentEquipmentSnapshotId: true,
          equipmentRequirementsSemanticsVersion: true, equipmentRequirementsSnapshot: true,
        },
        with: {
          exercise: { columns: { loadType: true }, with: { equipmentRequirements: true } },
          currentEquipmentSnapshot: true,
        },
      },
      occurrences: {
        columns: { id: true, sessionExerciseId: true, outcome: true, revision: true },
      },
    },
  });
}

// Use the same retained requirements, load semantics, comparison and rehearsal
// evidence on first render and when a different tab confirms a selection.
export async function sessionEquipmentGuidance(
  db: Db,
  userId: string,
  unit: SessionRunnerProps["unit"],
  session: Omit<NonNullable<Awaited<ReturnType<typeof activeEquipmentSource>>>, "user">,
) {
  const exerciseIds = session.exercises.map((exercise) => exercise.exerciseId);
  const [plates, equipment, equipmentProfiles, exactRequirements, userConstraints] =
    await Promise.all([
      db.query.plateInventory.findMany({
        where: eq(plateInventory.userId, userId),
      }),
      db.query.equipmentItems.findMany({
        where: eq(equipmentItems.userId, userId),
      }),
      loadEquipmentLoadProfiles(db, userId),
      exerciseIds.length > 0
        ? db.query.exerciseExecutionRequirements.findMany({
            where: inArray(
              exerciseExecutionRequirements.exerciseId,
              exerciseIds,
            ),
          })
        : Promise.resolve([]),
      db.query.constraints.findMany({
        where: eq(constraintsTable.userId, userId),
      }),
    ]);

  const exactByExercise = new Map(
    exactRequirements.map((requirement) => [requirement.exerciseId, requirement]),
  );
  const plateConfigs: Record<string, PlateMathConfig> = {};
  const equipmentSetups: SessionRunnerProps["equipmentSetups"] = {};
  const equipmentById = new Map(equipment.map((item) => [item.id, item]));
  for (const sessionExercise of session.exercises) {
    const usesPrescribedMeaning =
      sessionExercise.prescribedSemanticsVersion === 1 &&
      sessionExercise.modificationType !== "substituted" &&
      sessionExercise.modificationType !== "added";
    const retainedRequirements = parseSessionEquipmentRequirementsEvidence(
      sessionExercise.equipmentRequirementsSemanticsVersion,
      sessionExercise.equipmentRequirementsSnapshot,
      sessionExercise.exerciseId,
    );
    const retainedSnapshot = retainedRequirements.state === "retained"
      ? retainedRequirements.snapshot
      : null;
    const legacyExact = usesPrescribedMeaning
      ? null
      : exactByExercise.get(sessionExercise.exerciseId) ?? null;
    const exact = retainedSnapshot?.exact ?? legacyExact;
    const presentation = buildSessionEquipmentPresentation({
      exercise: {
        id: sessionExercise.id,
        exerciseId: sessionExercise.exerciseId,
        loadType: usesPrescribedMeaning
          ? sessionExercise.prescribedLoadType!
          : sessionExercise.exercise.loadType,
        targetLoad: sessionExercise.targetLoad,
        targetLoadUnit: sessionExercise.targetLoadUnit,
        requirements: retainedSnapshot
          ? retainedSnapshot.broad.map((requirement) => ({
              equipmentType: requirement.equipmentType,
              minWeight: requirement.minWeight,
            }))
          : usesPrescribedMeaning
            ? []
            : sessionExercise.exercise.equipmentRequirements.map((requirement) => ({
                equipmentType: requirement.equipmentType,
                minWeight: requirement.minWeight,
              })),
        exactRequirement: exact ? {
          requiredProfileKind: exact.requiredProfileKind,
          requiredEquipmentDefinitionId:
            "requiredEquipmentDefinition" in exact
              ? exact.requiredEquipmentDefinition?.id ?? null
              : exact.requiredEquipmentDefinitionId,
          requiredAttachmentKind: exact.requiredAttachmentKind,
          requiredAttachmentDefinitionId:
            "requiredAttachmentDefinition" in exact
              ? exact.requiredAttachmentDefinition?.id ?? null
              : exact.requiredAttachmentDefinitionId,
          requiresKnownGeometry: exact.requiresKnownGeometry,
        } : null,
        currentSelection: sessionExercise.currentEquipmentSnapshot ? {
          id: sessionExercise.currentEquipmentSnapshot.id,
          equipmentItemId: sessionExercise.currentEquipmentSnapshot.equipmentItemId,
          attachmentItemId: sessionExercise.currentEquipmentSnapshot.attachmentItemId,
          equipmentLabel: sessionExercise.currentEquipmentSnapshot.equipmentLabel,
          attachmentLabel: sessionExercise.currentEquipmentSnapshot.attachmentLabel,
          geometrySnapshot: sessionEquipmentGeometrySnapshotSchema.parse(
            sessionExercise.currentEquipmentSnapshot.geometrySnapshot,
          ),
        } : null,
      },
      profiles: equipmentProfiles,
      cableGeometryRevision,
      inventory: equipment.map((item) => ({
        type: item.type,
        available: item.available,
        attrs: item.attrs,
      })),
      plates: plates.map((plate) => ({
        id: plate.id,
        denomination: plate.denomination,
        quantity: plate.quantity,
        unit: plate.unit,
      })),
      primaryEquipmentAllowed: retainedSnapshot
        ? (equipmentItemId) => {
            const item = equipmentById.get(equipmentItemId);
            return item != null && retainedPrimaryEquipmentCandidateMatchesBroad(
              retainedSnapshot.broad,
              {
                equipmentType: item.type,
                equipmentDefinitionId: item.definitionId,
                attrs: item.attrs,
              },
            );
          }
        : undefined,
    });
    if (presentation.setup) equipmentSetups[sessionExercise.id] = presentation.setup;
    if (presentation.plateConfig) plateConfigs[sessionExercise.id] = presentation.plateConfig;
  }

  const incrementals = mergeIncrementalEquipmentConfigs(equipment, unit);

  const flags = patternFlags(userConstraints);
  const comparisons = session.exercises.map((exercise) => ({
    sessionExerciseId: exercise.id,
    expectedExerciseId: exercise.exerciseId,
    expectedEquipmentSnapshotId: exercise.currentEquipmentSnapshot?.id ?? null,
    loadEntryMeaning: equipmentSetups[exercise.id]?.loadEntryMeaning ?? null,
    targetLoadUnit: unit,
  }));
  // Comparisons are keyed by slot. Read the alternative in one separate
  // batch so the two meanings cannot replace each other in that map.
  const combined = comparisons.flatMap((request) => {
    const setup = equipmentSetups[request.sessionExerciseId];
    return request.expectedEquipmentSnapshotId != null && setup?.loadEntryMeaningChoices.includes("combined_stacks")
      ? [{ ...request, loadEntryMeaning: "combined_stacks" as const }]
      : [];
  });
  const [previousComparableByExercise, previousCombinedByExercise, rehearsalSource] = await Promise.all([
    getPreviousComparableSets(db, userId, comparisons),
    getPreviousComparableSets(db, userId, combined),
    loadWorkoutRehearsalSource(db, userId, session, flags),
  ]);
  return {
    flags, equipmentSetups, plateConfigs, incrementals,
    previousComparableByExercise, previousCombinedByExercise, rehearsalSource,
  };
}

export async function readSessionEquipmentGuidance(
  db: Db,
  userId: string,
  unit: SessionRunnerProps["unit"],
  sessionId: string,
  revision: number,
) {
  const session = await activeEquipmentSource(db, userId, sessionId, revision);
  if (!session) return null;
  const evidenceRevision = session.user.analysisEvidenceRevision;
  if (!Number.isSafeInteger(evidenceRevision)) return null;
  const {
    equipmentSetups, plateConfigs, incrementals,
    previousComparableByExercise, previousCombinedByExercise, rehearsalSource,
  } = await sessionEquipmentGuidance(db, userId, unit, session);
  const comparisons = [
    ...Object.values(previousComparableByExercise), ...Object.values(previousCombinedByExercise),
  ];
  if (comparisons.some((comparison) =>
    comparison.status === "unavailable" && comparison.reason === "current_exercise_unavailable"
  )) return null;

  // Equipment selections, occurrence edits and inventory changes advance the
  // owner evidence revision even when the workout history revision stays put.
  // Only release guidance if the entire read still describes the active setup.
  const [current] = await db.select({ id: workoutSessions.id })
    .from(workoutSessions)
    .innerJoin(users, eq(users.id, workoutSessions.userId))
    .innerJoin(userProfiles, eq(userProfiles.userId, users.id))
    .where(and(
      activeSession(userId, sessionId, revision),
      eq(users.analysisEvidenceRevision, evidenceRevision),
      eq(userProfiles.unit, unit),
    ));
  if (!current) return null;
  return {
    sessionId, historyRevision: revision, unit,
    exerciseIds: Object.fromEntries(session.exercises.map((row) => [row.id, row.exerciseId])),
    occurrences: session.occurrences,
    equipmentSetups, plateConfigs, incrementals, previousComparableByExercise, previousCombinedByExercise, rehearsalSource,
  };
}

export type SessionEquipmentGuidance = NonNullable<Awaited<ReturnType<typeof readSessionEquipmentGuidance>>>;
