import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import {
  completedSets,
  equipmentItems,
  exerciseEquipmentRequirements,
  externalExerciseMappings,
  exercises,
  painLogs,
  plateLoadedMachineProfiles,
  recordVersions,
  sessionEquipmentSnapshots,
  sessionExercises,
  sessionOccurrences,
  userProfiles,
  users,
  workoutSessions,
  workoutTemplates,
} from "@/db/schema";
import { activateProgramAtomically } from "@/services/program-activation";
import { archiveCompletedSetRecord, restoreArchiveOperation } from "@/services/archive";
import { mutateSessionEquipmentSelection } from "@/services/session-equipment-selection";
import { startWorkoutSession } from "@/services/session-lifecycle";
import { logWorkoutSet } from "../helpers/log-workout-set";
import {
  PREVIOUS_COMPARABLE_SET_UNAVAILABLE,
  getPreviousComparableSets,
} from "@/services/previous-comparable-sets";
import type { PerformedLoadSemantics } from "@/lib/set-metric-semantics";
import {
  createMigratedTestDatabase,
  type TestDatabase,
} from "../helpers/database";

describe("previous comparable performed sets", () => {
  let database: TestDatabase;
  let userId: string;
  let otherUserId: string;
  let exerciseId: string;
  let currentSessionId: string;
  let currentSessionExerciseId: string;

  beforeEach(async () => {
    database = await createMigratedTestDatabase();
    [{ id: userId }, { id: otherUserId }] = await database.db
      .insert(users)
      .values([
        { email: `comparison-${crypto.randomUUID()}@example.com` },
        { email: `comparison-other-${crypto.randomUUID()}@example.com` },
      ])
      .returning({ id: users.id });
    [{ id: exerciseId }] = await database.db
      .insert(exercises)
      .values({
        name: "Synthetic comparison press",
        movementPattern: "horizontal_push",
        primaryMuscles: ["chest"],
        metricType: "weight_reps",
        loadType: "barbell",
        loadSemantics: "total",
      })
      .returning({ id: exercises.id });
    currentSessionId = crypto.randomUUID();
    await database.db.execute(sql`
      INSERT INTO workout_sessions (
        id, user_id, template_name, status, started_at, timezone, local_date
      ) VALUES (
        ${currentSessionId}::uuid,
        ${userId}::uuid,
        'Current synthetic workout',
        'in_progress'::session_status,
        '2026-08-10T14:00:00.000Z'::timestamptz,
        'America/Toronto',
        '2026-08-10'
      )
    `);
    [{ id: currentSessionExerciseId }] = await database.db
      .insert(sessionExercises)
      .values({
        sessionId: currentSessionId,
        exerciseId,
        prescribedSemanticsVersion: 1,
        prescribedExerciseName: "Synthetic comparison press",
        prescribedMetricType: "weight_reps",
        prescribedLoadType: "barbell",
        prescribedLoadSemantics: "total",
        orderIdx: 0,
      })
      .returning({ id: sessionExercises.id });
  }, 30_000);

  afterEach(async () => database.close());

  async function startPulleyWorkouts() {
    const { db } = database;
    const owner = otherUserId;
    await db.insert(userProfiles).values({ userId: owner, unit: "lb" });
    const [machine] = await db.insert(equipmentItems).values({
      userId: owner, type: "machine", label: "Synthetic pulley", attrs: { cablePulley: true },
      available: true,
    }).returning();
    await db.insert(plateLoadedMachineProfiles).values({
      userId: owner, equipmentItemId: machine.id, geometryCertainty: "known",
      startingResistance: null, startingResistanceUnit: "lb", loadingPointCount: 2,
      balancingRule: "identical_each_point", targetEntryMeaning: "added_plates",
    });
    const [movement] = await db.insert(exercises).values({
      name: "Synthetic pulley curl", movementPattern: "isolation_arms", primaryMuscles: ["biceps"],
      metricType: "weight_reps", loadType: "external", loadSemantics: "machine_stack",
    }).returning();
    await db.insert(exerciseEquipmentRequirements).values({
      exerciseId: movement.id, equipmentType: "cable",
    });
    const slot = {
      exerciseId: movement.id, sets: 2, repMin: 8, repMax: 12, targetLoad: 100,
      targetLoadUnit: "lb" as const, restSec: 90, supersetKey: null, notes: null,
    };
    const activation = await activateProgramAtomically(db, {
      userId: owner, loadUnit: "lb", programName: "Synthetic pulley workout",
      changeSummary: "Synthetic fixture", auditAction: "program.activate", auditSummary: "Synthetic fixture",
      days: [{ name: "Repeated movement", exercises: [slot, slot] }],
    });
    if (!activation.ok) throw new Error(activation.reason);
    const [day] = await db.select().from(workoutTemplates)
      .where(eq(workoutTemplates.programVersionId, activation.programVersionId));
    async function start(date: string) {
      const { sessionId } = await startWorkoutSession(db, owner, day.id, 45, {
        now: () => new Date(date + "T14:00:00Z"),
      });
      const entries = await db.select().from(sessionExercises)
        .where(eq(sessionExercises.sessionId, sessionId)).orderBy(sessionExercises.orderIdx);
      for (const [index, entry] of entries.entries()) {
        const selection = await mutateSessionEquipmentSelection(db, owner, {
          operation: "select", sessionExerciseId: entry.id, equipmentItemId: machine.id,
          attachmentItemId: null, expectedCurrentSnapshotId: null, clientKey: crypto.randomUUID(),
          provenance: "auto_unique",
        });
        if (!("snapshotId" in selection) || !selection.snapshotId) throw new Error("Setup failed");
        if (date === "2026-08-01") {
          expect(await logWorkoutSet(db, owner, {
            sessionExerciseId: entry.id, setNo: 1, weight: index === 0 ? 150 : 120,
            weightUnit: "lb", reps: 10, equipmentSnapshotId: selection.snapshotId,
            loadEntryMeaning: "added_plates", clientKey: crypto.randomUUID(),
          })).toMatchObject({ outcome: "saved" });
        }
      }
      return entries;
    }
    const previous = await start("2026-08-01");
    await db.update(workoutSessions).set({
      status: "completed", finishedAt: new Date("2026-08-01T14:45:00Z"),
    }).where(eq(workoutSessions.id, previous[0].sessionId));
    const current = await start("2026-08-08");
    const read = async () => getPreviousComparableSets(db, owner, current.map((entry) => ({
      sessionExerciseId: entry.id, loadEntryMeaning: "added_plates", targetLoadUnit: "lb",
    })));
    return { previous, current, owner, read };
  }

  it("identifies only the unchanged planned set in each repeated slot of the same pulley workout", async () => {
    const { previous, current, read } = await startPulleyWorkouts();
    const result = await read();
    for (const [index, entry] of current.entries()) {
      expect(result[entry.id]).toMatchObject({
        status: "available",
        sets: expect.arrayContaining([
          expect.objectContaining({
            setNo: 1, weight: 150, matchesCurrentPrescription: index === 0,
            equipmentLabel: "Synthetic pulley", attachmentLabel: null,
          }),
          expect.objectContaining({
            setNo: 1, weight: 120, matchesCurrentPrescription: index === 1,
            equipmentLabel: "Synthetic pulley", attachmentLabel: null,
          }),
        ]),
      });
    }
    const { db } = database;
    await db.update(workoutSessions).set({ sourceProgramVersionId: crypto.randomUUID() })
      .where(eq(workoutSessions.id, previous[0].sessionId));
    async function checkFirst(eligible: boolean) {
      expect((await read())[current[0].id]).toMatchObject({
        status: "available",
        sets: expect.arrayContaining([
          expect.objectContaining({ weight: 150, matchesCurrentPrescription: eligible }),
        ]),
      });
    }
    await checkFirst(true);
    for (const change of [
      { targetLoad: 110 }, { targetLoadUnit: "kg" as const }, { targetRepsMax: 10 },
      { targetSets: 1 }, { modificationType: "substituted" as const },
      { sourceSlotLineageId: current[1].sourceSlotLineageId },
    ]) {
      await db.update(sessionExercises).set({
        targetLoad: 100, targetLoadUnit: "lb", targetRepsMax: 12, targetSets: 2,
        modificationType: "as_planned", sourceSlotLineageId: current[0].sourceSlotLineageId,
        ...change,
      }).where(eq(sessionExercises.id, current[0].id));
      await checkFirst(false);
    }
    await db.update(sessionExercises).set({ sourceSlotLineageId: current[0].sourceSlotLineageId })
      .where(eq(sessionExercises.id, current[0].id));
    await checkFirst(true);
    await db.update(workoutSessions).set({ sourceDayLineageId: crypto.randomUUID() })
      .where(eq(workoutSessions.id, previous[0].sessionId));
    await checkFirst(false);
  });

  it("withholds all earlier evidence when the exercise or selected setup changed after the page read", async () => {
    const { current, owner } = await startPulleyWorkouts();
    const { db } = database;
    const { id, exerciseId } = current[0];
    const [selection] = await db.select({ snapshot: sessionExercises.currentEquipmentSnapshotId })
      .from(sessionExercises).where(eq(sessionExercises.id, id));
    if (!selection.snapshot) throw new Error("Expected the selected pulley");
    const read = async (snapshot: string | null, expectedExerciseId = exerciseId) =>
      (await getPreviousComparableSets(db, owner, [{
        sessionExerciseId: id, expectedEquipmentSnapshotId: snapshot, expectedExerciseId,
        loadEntryMeaning: "added_plates", targetLoadUnit: "lb",
      }]))[id];
    const stale = {
      status: "unavailable", currentSessionExerciseId: id,
      reason: "current_exercise_unavailable", message: PREVIOUS_COMPARABLE_SET_UNAVAILABLE,
    };
    expect(await read(selection.snapshot)).toMatchObject({
      status: "available",
      sets: expect.arrayContaining([expect.objectContaining({ weight: 150, matchesCurrentPrescription: true })]),
    });
    expect(await read(null)).toEqual(stale);
    expect(await read(crypto.randomUUID())).toEqual(stale);
    expect(await read(selection.snapshot, crypto.randomUUID())).toEqual(stale);

    // Another window clears the setup after the editor read its snapshot.
    expect(await mutateSessionEquipmentSelection(db, owner, {
      operation: "clear", sessionExerciseId: id,
      expectedCurrentSnapshotId: selection.snapshot, clientKey: crypto.randomUUID(),
    })).toMatchObject({ outcome: "applied", snapshotId: null });
    expect(await read(selection.snapshot)).toEqual(stale);
    expect(await read(null)).toMatchObject({
      reason: "no_comparable_history", previousRecorded: { setNo: 1 },
    });
  });

  it("keeps limited or painful efforts visible without authorizing a prefill and omits excluded sets", async () => {
    const { previous, current, owner, read } = await startPulleyWorkouts();
    const { db } = database;
    await db.update(completedSets).set({ limitationCause: "grip" })
      .where(eq(completedSets.sessionExerciseId, previous[0].id));
    expect((await read())[current[0].id]).toMatchObject({
      sets: expect.arrayContaining([
        expect.objectContaining({ weight: 150, hasPainOrLimitation: true, matchesCurrentPrescription: false }),
      ]),
    });
    await db.update(completedSets).set({ excludeFromAnalytics: true })
      .where(eq(completedSets.sessionExerciseId, previous[0].id));
    await db.insert(painLogs).values({
      userId: owner, sessionId: previous[1].sessionId, exerciseId: previous[1].exerciseId,
      bodyPart: "shoulder", severity: 3, source: "set_exception",
    });
    expect((await read())[current[1].id]).toMatchObject({
      sets: [{ weight: 120, hasPainOrLimitation: true, matchesCurrentPrescription: false }],
    });
  });

  async function addHistoricalSet(input: {
    startedAtISO: string;
    exerciseId?: string;
    performedSemanticsVersion?: 1 | null;
    performedLoadType?: string | null;
    performedLoadSemantics?: PerformedLoadSemantics | null;
    loadEntryMeaning?: "total_system" | "per_loading_point";
    weight?: number;
    weightUnit?: "lb" | "kg";
    reps?: number;
    restTakenSec?: number | null;
    observedCompletionQuality?: "trustworthy" | "owner_reported" | "unknown";
    setNos?: number[];
    excludeFromAnalytics?: boolean;
    source?: string;
    sourceExerciseName?: string | null;
    painSeverity?: number;
  }) {
    const startedAt = new Date(input.startedAtISO);
    const finishedAt = new Date(startedAt.getTime() + 45 * 60_000);
    const sessionId = crypto.randomUUID();
    await database.db.execute(sql`
      INSERT INTO workout_sessions (
        id, user_id, template_name, source, status, started_at, finished_at,
        timezone, local_date
      ) VALUES (
        ${sessionId}::uuid,
        ${userId}::uuid,
        'Historical synthetic workout',
        ${input.source ?? "tracker"},
        'completed'::session_status,
        ${startedAt}::timestamptz,
        ${finishedAt}::timestamptz,
        'America/Toronto',
        ${input.startedAtISO.slice(0, 10)}
      )
    `);
    const [sessionExercise] = await database.db
      .insert(sessionExercises)
      .values({
        sessionId,
        exerciseId: input.exerciseId ?? exerciseId,
        sourceExerciseName: input.sourceExerciseName ?? null,
        orderIdx: 0,
      })
      .returning({ id: sessionExercises.id });
    const [equipment] = await database.db
      .insert(sessionEquipmentSnapshots)
      .values({
        userId,
        sessionId,
        sessionExerciseId: sessionExercise.id,
        equipmentLabel: "Synthetic barbell",
        profileKind: "other",
        geometryCertainty: "known",
        unit: input.weightUnit ?? "lb",
        selectionProvenance: "user_selected",
        configurationRevision: 1,
        configurationHash: "0".repeat(64),
        geometryVersion: 1,
        geometrySnapshot: { version: 1, kind: "other" },
      })
      .returning({ id: sessionEquipmentSnapshots.id });
    const semanticsVersion = input.performedSemanticsVersion === undefined
      ? 1
      : input.performedSemanticsVersion;
    const createdSets = await database.db
      .insert(completedSets)
      .values((input.setNos ?? [1]).map((setNo) => ({
        sessionExerciseId: sessionExercise.id,
        setNo,
        weight: input.weight ?? 45,
        weightUnit: input.weightUnit ?? "kg",
        reps: input.reps ?? 8,
        restTakenSec: input.restTakenSec ?? null,
        metricType: "weight_reps" as const,
        performedSemanticsVersion: semanticsVersion,
        performedLoadType: semanticsVersion == null
          ? null
          : (input.performedLoadType ?? "barbell"),
        performedLoadSemantics: semanticsVersion == null
          ? null
          : (input.performedLoadSemantics ?? "total"),
        equipmentSnapshotId: equipment.id,
        loadEntryMeaning: input.loadEntryMeaning ?? "total_system",
        excludeFromAnalytics: input.excludeFromAnalytics ?? false,
        observedCompletedAt:
          input.observedCompletionQuality === "unknown"
            ? null
            : new Date(finishedAt.getTime() - setNo * 60_000),
        observedCompletionProvenance:
          input.observedCompletionQuality === "unknown"
            ? "unknown"
            : input.observedCompletionQuality === "owner_reported"
              ? "manual_explicit"
              : "live_client",
        observedCompletionQuality:
          input.observedCompletionQuality ?? "trustworthy",
      })))
      .returning({ id: completedSets.id, setNo: completedSets.setNo });
    await database.db.insert(sessionOccurrences).values(createdSets.map((set) => ({
      sessionId,
      sessionExerciseId: sessionExercise.id,
      kind: "working_set" as const,
      origin: input.source === "hevy" ? "imported" as const : "ad_hoc" as const,
      sequenceIdx: set.setNo - 1,
      kindOrdinal: set.setNo - 1,
      plannedExerciseId: input.exerciseId ?? exerciseId,
      outcome: "completed" as const,
      resolvedAt: finishedAt,
      completedSetId: set.id,
      equipmentSnapshotId: equipment.id,
    })));
    if (input.painSeverity != null) {
      await database.db.insert(painLogs).values({
        userId,
        sessionId,
        exerciseId: input.exerciseId ?? exerciseId,
        completedSetId: createdSets[0].id,
        bodyPart: "shoulder",
        severity: input.painSeverity,
        source: "set_exception",
      });
    }
    return {
      sessionId,
      sessionExerciseId: sessionExercise.id,
      equipmentSnapshotId: equipment.id,
      finishedAt,
      setIds: createdSets.map((set) => set.id),
    };
  }

  it("uses exact identity and complete semantics, scanning past newer unsafe rows", async () => {
    const safe = await addHistoricalSet({
      startedAtISO: "2026-08-01T14:00:00.000Z",
      weight: 45,
      weightUnit: "kg",
      setNos: [1, 2],
    });
    await database.db.insert(recordVersions).values([
      {
        userId,
        entityType: "completed_set",
        entityId: safe.setIds[0],
        action: "set.completed_correction",
        beforeData: { weight: 44, weight_unit: "kg" },
        afterData: { weight: 45, weight_unit: "kg" },
        changedFields: ["weight"],
        createdAt: new Date("2026-08-01T15:00:00.000Z"),
      },
      {
        userId,
        entityType: "completed_set",
        entityId: safe.setIds[0],
        action: "set.version_restore",
        beforeData: { weight: 47, weight_unit: "kg" },
        afterData: { weight: 45, weight_unit: "kg" },
        changedFields: ["weight"],
        createdAt: new Date("2026-08-01T15:01:00.000Z"),
      },
      {
        userId,
        entityType: "completed_set",
        entityId: safe.setIds[0],
        action: "set.completed_correction",
        beforeData: { reps: 7 },
        afterData: { reps: 8 },
        changedFields: ["reps"],
        createdAt: new Date("2026-08-01T15:02:00.000Z"),
      },
      {
        userId,
        entityType: "completed_set",
        entityId: safe.setIds[1],
        action: "set.snapshot_restore",
        beforeData: { weight: 46, weight_unit: "kg" },
        afterData: { weight: 45, weight_unit: "kg" },
        changedFields: ["weight"],
        createdAt: new Date("2026-08-01T15:03:00.000Z"),
      },
    ]);
    await addHistoricalSet({
      startedAtISO: "2026-08-03T14:00:00.000Z",
      performedSemanticsVersion: null,
      weight: 105,
      weightUnit: "lb",
    });
    await addHistoricalSet({
      startedAtISO: "2026-08-04T14:00:00.000Z",
      performedLoadSemantics: "per_implement",
      weight: 55,
      weightUnit: "lb",
    });
    await addHistoricalSet({
      startedAtISO: "2026-08-05T14:00:00.000Z",
      loadEntryMeaning: "per_loading_point",
      weight: 60,
      weightUnit: "lb",
    });
    const [differentIdentity] = await database.db
      .insert(exercises)
      .values({
        name: "Synthetic collision press",
        movementPattern: "horizontal_push",
        primaryMuscles: ["chest"],
        metricType: "weight_reps",
        loadType: "barbell",
        loadSemantics: "total",
      })
      .returning({ id: exercises.id });
    await addHistoricalSet({
      startedAtISO: "2026-08-06T14:00:00.000Z",
      exerciseId: differentIdentity.id,
      weight: 135,
      weightUnit: "lb",
    });

    const result = await getPreviousComparableSets(database.db, userId, [{
      sessionExerciseId: currentSessionExerciseId,
      loadEntryMeaning: "total_system",
      targetLoadUnit: "lb",
    }]);

    expect(result[currentSessionExerciseId]).toMatchObject({
      status: "available",
      exerciseId,
      semantics: {
        version: 1,
        metricType: "weight_reps",
        loadType: "barbell",
        loadSemantics: "total",
        loadEntryMeaning: "total_system",
      },
      source: {
        workoutId: safe.sessionId,
        localDate: "2026-08-01",
        historyHref: `/history/${safe.sessionId}`,
      },
      sets: [
        {
          setId: safe.setIds[0],
          setNo: 1,
          matchesCurrentPrescription: false,
          weight: 45,
          weightUnit: "kg",
          reps: 8,
          correctionProvenance: {
            state: "corrected",
            count: 3,
          },
        },
        {
          setId: safe.setIds[1],
          setNo: 2,
          weight: 45,
          weightUnit: "kg",
          reps: 8,
          correctionProvenance: {
            state: "snapshot_restored",
            count: 1,
          },
        },
      ],
    });
  });

  it("is explicit when current load meaning, ownership, or safe evidence is absent", async () => {
    const recorded = await addHistoricalSet({
      startedAtISO: "2026-08-01T14:00:00.000Z",
      performedSemanticsVersion: null,
    });
    const missingId = crypto.randomUUID();
    const [unknownMeaning, wrongOwner] = await Promise.all([
      getPreviousComparableSets(database.db, userId, [{
        sessionExerciseId: currentSessionExerciseId,
        loadEntryMeaning: "legacy_unknown",
      }]),
      getPreviousComparableSets(database.db, otherUserId, [{
        sessionExerciseId: currentSessionExerciseId,
        loadEntryMeaning: "total_system",
      }, {
        sessionExerciseId: missingId,
        loadEntryMeaning: "total_system",
      }]),
    ]);

    expect(unknownMeaning[currentSessionExerciseId]).toEqual({
      status: "unavailable",
      currentSessionExerciseId,
      message: PREVIOUS_COMPARABLE_SET_UNAVAILABLE,
      reason: "load_entry_meaning_unavailable",
      previousRecorded: {
        workoutId: recorded.sessionId, localDate: "2026-08-01",
        setNo: 1,
        historyHref: `/history/${recorded.sessionId}`,
        weight: 45, weightUnit: "kg", reps: 8,
      },
    });
    expect(wrongOwner[currentSessionExerciseId]).not.toHaveProperty("previousRecorded");
    expect(wrongOwner[currentSessionExerciseId]).toMatchObject({
      status: "unavailable",
      reason: "current_exercise_unavailable",
    });
    expect(wrongOwner[missingId]).toMatchObject({
      status: "unavailable",
      reason: "current_exercise_unavailable",
    });

    const noSafe = await getPreviousComparableSets(database.db, userId, [{
      sessionExerciseId: currentSessionExerciseId,
      loadEntryMeaning: "total_system",
    }]);
    expect(noSafe[currentSessionExerciseId]).toMatchObject({
      status: "unavailable",
      message: PREVIOUS_COMPARABLE_SET_UNAVAILABLE,
      reason: "no_comparable_history",
    });
  });

  it("hides individually archived and excluded sets from Last recorded, then honors restore", async () => {
    const read = async () => (await getPreviousComparableSets(database.db, userId, [{
      sessionExerciseId: currentSessionExerciseId,
      loadEntryMeaning: "legacy_unknown",
    }]))[currentSessionExerciseId];
    const retained = await addHistoricalSet({
      startedAtISO: "2026-08-01T14:00:00.000Z", weight: 40, setNos: [2],
      performedSemanticsVersion: null,
    });
    const newer = await addHistoricalSet({
      startedAtISO: "2026-08-03T14:00:00.000Z", weight: 60,
    });
    expect(await read()).toMatchObject({ previousRecorded: { workoutId: newer.sessionId, weight: 60 } });
    const archived = await archiveCompletedSetRecord(database.db, userId, newer.setIds[0]);
    if (!archived.ok) throw new Error(archived.reason);
    expect(await read()).toMatchObject({ previousRecorded: { workoutId: retained.sessionId, setNo: 2, weight: 40 } });
    await addHistoricalSet({
      startedAtISO: "2026-08-04T14:00:00.000Z", weight: 70, excludeFromAnalytics: true,
    });
    expect(await read()).toMatchObject({ previousRecorded: { workoutId: retained.sessionId, setNo: 2, weight: 40 } });
    await database.db.update(completedSets).set({ excludeFromAnalytics: true })
      .where(eq(completedSets.id, retained.setIds[0]));
    expect(await read()).not.toHaveProperty("previousRecorded");
    expect(await restoreArchiveOperation(database.db, userId, archived.operationId)).toMatchObject({ ok: true });
    expect(await read()).toMatchObject({ previousRecorded: { workoutId: newer.sessionId, setNo: 1, weight: 60 } });
  });

  it("does not promote older matching loads past a newer excluded workout", async () => {
    const { current, owner, read } = await startPulleyWorkouts();
    const currentId = current[0].id;
    expect((await read())[currentId]).toMatchObject({
      sets: expect.arrayContaining([expect.objectContaining({ weight: 150, matchesCurrentPrescription: true })]),
    });
    const [workout] = await database.db.insert(workoutSessions).values({
      userId: owner, status: "completed", templateName: "Synthetic excluded workout",
      startedAt: new Date("2026-08-05T14:00:00Z"), finishedAt: new Date("2026-08-05T15:00:00Z"),
      timezone: "America/Toronto", localDate: "2026-08-05",
    }).returning();
    const [slot] = await database.db.insert(sessionExercises).values({
      sessionId: workout.id, orderIdx: 0, exerciseId: current[0].exerciseId,
    }).returning();
    await database.db.insert(completedSets).values({
      sessionExerciseId: slot.id, setNo: 1, weight: 95, weightUnit: "lb", reps: 10,
      metricType: "weight_reps", excludeFromAnalytics: true,
    });
    expect((await read())[currentId]).toMatchObject({
      status: "available",
      sets: expect.arrayContaining([expect.objectContaining({ weight: 150, matchesCurrentPrescription: false })]),
    });
    const unknown = await getPreviousComparableSets(database.db, owner, [{
      sessionExerciseId: currentId, loadEntryMeaning: "legacy_unknown",
    }]);
    expect(unknown[currentId]).toMatchObject({ previousRecorded: { localDate: "2026-08-01" } });
  });

  it("only treats workouts finished by the current start as prior evidence", async () => {
    const boundary = await addHistoricalSet({ startedAtISO: "2026-08-10T13:15:00.000Z" });
    await addHistoricalSet({ startedAtISO: "2026-08-10T13:16:00.000Z" });
    await addHistoricalSet({ startedAtISO: "2026-08-10T14:00:00.000Z" });
    for (const loadEntryMeaning of ["total_system", "legacy_unknown"] as const) {
      const result = await getPreviousComparableSets(database.db, userId, [{
        sessionExerciseId: currentSessionExerciseId, loadEntryMeaning,
      }]);
      expect(result[currentSessionExerciseId]).toMatchObject(loadEntryMeaning === "total_system"
        ? { status: "available", source: { workoutId: boundary.sessionId } }
        : { status: "unavailable", previousRecorded: { workoutId: boundary.sessionId } });
    }
  });

  it("requires the current exact owner-reviewed mapping for Hevy evidence", async () => {
    const ordinary = await addHistoricalSet({
      startedAtISO: "2026-08-01T14:00:00.000Z",
    });
    const imported = await addHistoricalSet({
      startedAtISO: "2026-08-02T14:00:00.000Z",
      source: "hevy",
      sourceExerciseName: "Hevy Synthetic Press",
      weight: 50,
      weightUnit: "kg",
    });
    const request = [{
      sessionExerciseId: currentSessionExerciseId,
      loadEntryMeaning: "total_system" as const,
    }];

    await expect(
      getPreviousComparableSets(database.db, userId, request),
    ).resolves.toMatchObject({
      [currentSessionExerciseId]: {
        status: "available",
        source: { workoutId: ordinary.sessionId, workoutSource: "tracker" },
      },
    });

    await database.db.insert(externalExerciseMappings).values({
      userId,
      source: "hevy",
      sourceName: "Hevy Synthetic Press",
      normalizedKey: "hevy synthetic press||",
      exerciseId,
    });
    await expect(
      getPreviousComparableSets(database.db, userId, request),
    ).resolves.toMatchObject({
      [currentSessionExerciseId]: {
        status: "available",
        source: { workoutId: imported.sessionId, workoutSource: "hevy" },
      },
    });
  });

  it("rejects an ambiguous duplicate completed-occurrence link", async () => {
    const historical = await addHistoricalSet({
      startedAtISO: "2026-08-01T14:00:00.000Z",
    });
    await database.db.execute(sql`
      DROP INDEX session_occurrences_completed_set_uq
    `);
    await database.db.insert(sessionOccurrences).values({
      sessionId: historical.sessionId,
      sessionExerciseId: historical.sessionExerciseId,
      kind: "working_set",
      origin: "legacy",
      sequenceIdx: 50,
      kindOrdinal: 50,
      plannedExerciseId: exerciseId,
      outcome: "completed",
      resolvedAt: historical.finishedAt,
      completedSetId: historical.setIds[0],
      equipmentSnapshotId: historical.equipmentSnapshotId,
    });

    const result = await getPreviousComparableSets(database.db, userId, [{
      sessionExerciseId: currentSessionExerciseId,
      loadEntryMeaning: "total_system",
    }]);
    expect(result[currentSessionExerciseId]).toMatchObject({
      status: "unavailable",
      reason: "no_comparable_history",
    });
  });

  it("uses the same read-only proof for a completed current workout", async () => {
    const historical = await addHistoricalSet({
      startedAtISO: "2026-08-01T14:00:00.000Z",
      weight: 135,
      weightUnit: "lb",
    });
    await database.db.execute(sql`
      UPDATE workout_sessions
      SET
        status = 'completed'::session_status,
        finished_at = '2026-08-10T14:45:00.000Z'::timestamptz
      WHERE id = ${currentSessionId}::uuid
    `);

    const result = await getPreviousComparableSets(database.db, userId, [{
      sessionExerciseId: currentSessionExerciseId,
      loadEntryMeaning: "total_system",
    }]);

    expect(result[currentSessionExerciseId]).toMatchObject({
      status: "available",
      source: { workoutId: historical.sessionId },
    });
  });

  it("retains bounded usual-rest samples only from the same safe comparison proof", async () => {
    await addHistoricalSet({
      startedAtISO: "2026-07-30T14:00:00.000Z",
      setNos: [1, 2],
      restTakenSec: 50,
      painSeverity: 3,
    });
    await addHistoricalSet({
      startedAtISO: "2026-07-31T14:00:00.000Z",
      setNos: [1, 2],
      restTakenSec: 45,
      observedCompletionQuality: "unknown",
    });
    const earlier = await addHistoricalSet({
      startedAtISO: "2026-08-01T14:00:00.000Z",
      setNos: [1, 2],
      restTakenSec: 90,
    });
    const latest = await addHistoricalSet({
      startedAtISO: "2026-08-02T14:00:00.000Z",
      setNos: [1, 2],
      restTakenSec: 95,
    });
    await addHistoricalSet({
      startedAtISO: "2026-08-03T14:00:00.000Z",
      setNos: [1, 2],
      loadEntryMeaning: "per_loading_point",
      restTakenSec: 30,
    });

    const result = await getPreviousComparableSets(database.db, userId, [{
      sessionExerciseId: currentSessionExerciseId,
      loadEntryMeaning: "total_system",
    }]);

    expect(result[currentSessionExerciseId]).toMatchObject({
      status: "available",
      source: { workoutId: latest.sessionId },
      usualRestSamples: expect.arrayContaining([
        ...earlier.setIds.map((setId) => ({
          setId,
          workoutId: earlier.sessionId,
          restTakenSec: 90,
        })),
        ...latest.setIds.map((setId) => ({
          setId,
          workoutId: latest.sessionId,
          restTakenSec: 95,
        })),
      ]),
    });
    const available = result[currentSessionExerciseId];
    expect(available.status === "available" && available.usualRestSamples).toHaveLength(4);
  });
});
