import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import {
  auditLogs,
  exercises,
  scheduledProgramEvents,
  userProfiles,
  users,
  workoutTemplates,
} from "@/db/schema";
import { activateProgramAtomically } from "@/services/program-activation";
import {
  adjustScheduledProgramEvent,
  completeNonResistanceScheduledEvent,
  getCurrentProgramSchedule,
  getProgramScheduleEditorState,
  publishProgramSchedule,
} from "@/services/program-schedules";
import { completeWorkoutSession, startWorkoutSession } from "@/services/session-lifecycle";
import { captureUserSnapshot } from "@/services/snapshot-capture";
import { validateSnapshotPayload } from "@/services/snapshot-restore";
import { addLocalDays, workoutLocalDate } from "@/lib/workout-calendar";
import { getTodayData } from "@/services/today";
import {
  createMigratedTestDatabase,
  type TestDatabase,
} from "../helpers/database";

function fixedDocument(
  firstLineageId: string,
  secondLineageId: string,
  overrides: { startsOn?: string; phaseName?: string } = {},
) {
  const startsOn = overrides.startsOn ?? "2026-08-10";
  return {
    schemaVersion: "program-schedule/1" as const,
    startsOn,
    targetEndsOn: "2026-08-16",
    phases: [
      {
        id: crypto.randomUUID(),
        name: overrides.phaseName ?? "Foundation",
        order: 1,
        boundary: {
          kind: "program_week_range" as const,
          startWeek: 1,
          endWeek: 1,
        },
        schedule: {
          kind: "fixed_7_day" as const,
          days: [
            {
              isoWeekday: 1,
              event: {
                id: crypto.randomUUID(),
                kind: "resistance" as const,
                routineLineageId: firstLineageId,
              },
            },
            {
              isoWeekday: 2,
              event: {
                id: crypto.randomUUID(),
                kind: "cardio" as const,
                modality: "Elliptical",
                durationMinutes: { min: 20, max: 25 },
                intensity: "RPE 3-4",
              },
            },
            {
              isoWeekday: 3,
              event: {
                id: crypto.randomUUID(),
                kind: "resistance" as const,
                routineLineageId: secondLineageId,
              },
            },
            ...Array.from({ length: 4 }, (_, index) => ({
              isoWeekday: index + 4,
              event: {
                id: crypto.randomUUID(),
                kind: (index === 0 ? "recovery" : "rest") as
                  | "recovery"
                  | "rest",
              },
            })),
          ],
        },
      },
    ],
  };
}

function rollingDocument(lineageId: string) {
  return {
    schemaVersion: "program-schedule/1" as const,
    startsOn: "2026-08-10",
    targetEndsOn: "2026-08-17",
    phases: [
      {
        id: crypto.randomUUID(),
        name: "Eight day rotation",
        order: 1,
        boundary: {
          kind: "local_date_range" as const,
          startsOn: "2026-08-10",
          endsOn: "2026-08-17",
        },
        schedule: {
          kind: "rolling" as const,
          lengthDays: 8,
          days: Array.from({ length: 8 }, (_, index) => ({
            position: index + 1,
            event:
              index === 1
                ? {
                    id: crypto.randomUUID(),
                    kind: "cardio" as const,
                    modality: "Walk",
                    durationMinutes: { min: 20, max: 20 },
                  }
                : {
                    id: crypto.randomUUID(),
                    kind: "resistance" as const,
                    routineLineageId: lineageId,
                  },
          })),
        },
      },
    ],
  };
}

describe("Program schedule service", () => {
  let database: TestDatabase;
  let userId: string;
  let exerciseId: string;
  let programId: string;
  let programVersionId: string;
  let firstTemplateId: string;
  let firstLineageId: string;
  let secondLineageId: string;

  beforeEach(async () => {
    database = await createMigratedTestDatabase();
    userId = crypto.randomUUID();
    await database.db.insert(users).values({
      id: userId,
      email: `program-schedule-${userId}@example.com`,
    });
    await database.db.insert(userProfiles).values({
      userId,
      timezone: "America/Toronto",
      unit: "lb",
    });
    exerciseId = crypto.randomUUID();
    await database.db.insert(exercises).values({
      id: exerciseId,
      name: `Schedule press ${exerciseId}`,
      movementPattern: "horizontal_push",
      primaryMuscles: ["chest"],
      loadType: "barbell",
      metricType: "weight_reps",
      loadSemantics: "total",
    });
    const activated = await activateProgramAtomically(database.db, {
      userId,
      loadUnit: "lb",
      programName: "Simple scheduled Program",
      days: [
        {
          name: "Routine A",
          exercises: [
            {
              exerciseId,
              sets: 3,
              repMin: 6,
              repMax: 8,
              targetLoad: 100,
              targetLoadUnit: "lb",
              restSec: 90,
              supersetKey: null,
              notes: null,
            },
          ],
        },
        {
          name: "Routine B",
          exercises: [
            {
              exerciseId,
              sets: 2,
              repMin: 8,
              repMax: 10,
              targetLoad: 80,
              targetLoadUnit: "lb",
              restSec: 60,
              supersetKey: null,
              notes: null,
            },
          ],
        },
      ],
      changeSummary: "Create schedule service fixture",
      auditAction: "program.activate",
      auditSummary: "Activated schedule service fixture",
    });
    if (!activated.ok) throw new Error(activated.reason);
    programId = activated.programId;
    programVersionId = activated.programVersionId;
    const templates = await database.db.query.workoutTemplates.findMany({
      where: eq(workoutTemplates.programVersionId, programVersionId),
      orderBy: asc(workoutTemplates.orderIdx),
    });
    firstTemplateId = templates[0].id;
    firstLineageId = templates[0].lineageId;
    secondLineageId = templates[1].lineageId;
  }, 30_000);

  afterEach(async () => database.close());

  async function publish(
    document: unknown,
    overrides: Partial<Parameters<typeof publishProgramSchedule>[2]> = {},
  ) {
    return publishProgramSchedule(database.db, userId, {
      programId,
      sourceProgramVersionId: programVersionId,
      expectedCurrentScheduleVersionId: null,
      requestId: crypto.randomUUID(),
      timezone: "America/Toronto",
      document,
      ...overrides,
    });
  }

  it("appends only a reviewed future cycle and preserves workout and schedule evidence", async () => {
    const db = database.db;
    const zone = "America/Toronto";
    const original = fixedDocument(firstLineageId, secondLineageId);
    const result = await publish(original);
    if (result.outcome !== "published") throw new Error("Publication failed.");
    const read = () => getProgramScheduleEditorState(db, userId, programId, zone);
    const first = (await read())?.nextEvent;
    if (!first) throw new Error("Expected the first scheduled event.");
    const started = await startWorkoutSession(db, userId, firstTemplateId, undefined, {
      timezone: zone,
      startRequestKey: crypto.randomUUID(),
      scheduledStart: {
        scheduledProgramEventId: first.id,
        expectedEventRevision: first.revision,
        programScheduleVersionId: result.scheduleVersionId,
        programScheduleVersionHash: result.contentHash,
      },
    });
    if (started.outcome !== "created") throw new Error("Start failed.");
    const late = addLocalDays(workoutLocalDate(new Date(), zone), 21);
    const later = addLocalDays(late, 1);
    const next = { ...original, startsOn: later, targetEndsOn: addLocalDays(later, 6) };
    const review = {
      mode: "append" as const,
      reviewedTimezone: zone,
      expectedOwnerRevision: (await read())!.expectedOwnerRevision,
      expectedCurrentScheduleVersionId: result.scheduleVersionId,
      requestId: crypto.randomUUID(),
    };
    const remaining = await db.query.scheduledProgramEvents.findMany({
      where: eq(scheduledProgramEvents.status, "scheduled"),
      orderBy: asc(scheduledProgramEvents.sequenceNo),
    });
    for (const event of remaining) {
      const moved = event.sequenceNo === 7;
      if (moved) {
        expect(await adjustScheduledProgramEvent(db, userId, {
          eventId: event.id, requestId: crypto.randomUUID(), expectedRevision: 0,
          adjustment: { kind: "manual_reschedule", toLocalDate: late },
        })).toMatchObject({ outcome: "applied" });
      }
      expect(await adjustScheduledProgramEvent(db, userId, {
        eventId: event.id, requestId: crypto.randomUUID(), expectedRevision: moved ? 1 : 0,
        adjustment: { kind: "skip" },
      })).toMatchObject({ outcome: "applied" });
    }
    expect(await read()).toMatchObject({ canStartNextCycle: false, hasStartedEvent: true });
    expect(await publish(next, review)).toEqual({ outcome: "conflict" });
    await completeWorkoutSession(db, {
      id: userId,
      coachingPrefs: { aggressiveness: "conservative", substitutionSuggestions: true,
        deloadSuggestions: true, weeklyReview: true },
    }, { sessionId: started.sessionId, completionReason: "user_choice" });
    const ready = await read();
    expect(ready).toMatchObject({ canStartNextCycle: true, earliestNextStartDate: later });
    review.expectedOwnerRevision = ready!.expectedOwnerRevision;
    const before = await captureUserSnapshot(db, userId, new Date(), "test");
    expect(before.tables.workout_sessions).toHaveLength(1);
    expect(before.tables.scheduled_program_events).toHaveLength(7);

    const overlap = { ...next, startsOn: late, targetEndsOn: addLocalDays(late, 6) };
    expect(await publish(overlap, review)).toEqual({ outcome: "conflict" });
    expect(await publish(next, { ...review, expectedOwnerRevision: "1" })).toEqual({ outcome: "conflict" });
    expect(await publish(next, { ...review, reviewedTimezone: "UTC" })).toEqual({ outcome: "invalid" });
    expect(await publish(next, { ...review, expectedCurrentScheduleVersionId: null })).toEqual({ outcome: "invalid" });
    expect(await publish(next, { expectedCurrentScheduleVersionId: result.scheduleVersionId })).toEqual({ outcome: "conflict" });
    const saved = await publish(next, review);
    if (saved.outcome !== "published") throw new Error("Append failed.");
    expect(saved).toMatchObject({ scheduleId: result.scheduleId, versionNo: 2, eventCount: 7 });
    expect(await publish(next, review)).toEqual({ ...saved, outcome: "replayed" });
    expect(await publish(overlap, review)).toEqual({ outcome: "conflict" });
    expect(await read()).toMatchObject({
      version: { parentVersionId: result.scheduleVersionId },
      nextEvent: { currentLocalDate: later },
      earliestReplacementDate: later, canStartNextCycle: false,
    });
    expect(await publish(overlap, { expectedCurrentScheduleVersionId: saved.scheduleVersionId }))
      .toEqual({ outcome: "conflict" });
    const newEvent = (await read())!.nextEvent!;
    const move = (toLocalDate: string) => adjustScheduledProgramEvent(db, userId, {
      eventId: newEvent.id, requestId: crypto.randomUUID(), expectedRevision: newEvent.revision,
      adjustment: { kind: "manual_reschedule", toLocalDate },
    });
    expect(await move(late)).toEqual({ outcome: "conflict" });
    expect(await move(addLocalDays(later, 8))).toMatchObject({ outcome: "applied" });
    const after = await captureUserSnapshot(db, userId, new Date(), "test");
    expect(after.tables.workout_sessions).toEqual(before.tables.workout_sessions);
    expect(after.tables.scheduled_program_events).toHaveLength(14);
    expect(after.tables.scheduled_program_events).toEqual(
      expect.arrayContaining(before.tables.scheduled_program_events),
    );
    expect(after.tables.program_schedule_versions).toHaveLength(2);
    expect(after.tables.program_versions).toEqual(before.tables.program_versions);
    validateSnapshotPayload(after, userId);
  });

  it("publishes one finite schedule without cloning or changing routines", async () => {
    const before = await database.db.query.workoutTemplates.findFirst({
      where: eq(workoutTemplates.id, firstTemplateId),
      with: { exercises: { with: { prescriptions: true } } },
    });
    const result = await publish(
      fixedDocument(firstLineageId, secondLineageId),
    );
    expect(result).toMatchObject({
      outcome: "published",
      versionNo: 1,
      eventCount: 7,
    });
    const current = await getCurrentProgramSchedule(
      database.db,
      userId,
      programId,
    );
    expect(current?.nextEvent).toMatchObject({
      kind: "resistance",
      routineLineageId: firstLineageId,
      currentLocalDate: "2026-08-10",
      status: "scheduled",
    });
    expect(
      await database.db.query.workoutTemplates.findFirst({
        where: eq(workoutTemplates.id, firstTemplateId),
        with: { exercises: { with: { prescriptions: true } } },
      }),
    ).toEqual(before);
  });

  it("makes the next scheduled event authoritative for Today", async () => {
    const published = await publish(
      fixedDocument(firstLineageId, secondLineageId),
    );
    if (published.outcome !== "published") throw new Error("Publish failed.");

    const today = await getTodayData(
      database.db,
      userId,
      "America/Toronto",
      new Date("2026-08-10T12:00:00.000Z"),
    );
    expect(today).toMatchObject({
      programName: "Simple scheduled Program",
      nextTemplate: { template: { lineageId: firstLineageId } },
      schedule: {
        scheduleVersionId: published.scheduleVersionId,
        complete: false,
        nextEvent: {
          kind: "resistance",
          phaseName: "Foundation",
          currentLocalDate: "2026-08-10",
          programWeek: 1,
          routineLineageId: firstLineageId,
          routineUnavailable: false,
        },
      },
    });

    const firstEvent = await database.db.query.scheduledProgramEvents.findFirst({
      where: and(
        eq(scheduledProgramEvents.scheduleVersionId, published.scheduleVersionId),
        eq(scheduledProgramEvents.sequenceNo, 1),
      ),
    });
    if (!firstEvent) throw new Error("First event missing.");
    await database.db.update(scheduledProgramEvents).set({
      status: "completed",
      revision: 1,
      resolvedAt: new Date("2026-08-10T13:00:00.000Z"),
    }).where(eq(scheduledProgramEvents.id, firstEvent.id));

    const cardioToday = await getTodayData(
      database.db,
      userId,
      "America/Toronto",
      new Date("2026-08-11T12:00:00.000Z"),
    );
    expect(cardioToday?.nextTemplate).toBeNull();
    expect(cardioToday?.schedule?.nextEvent).toMatchObject({
      kind: "cardio",
      currentLocalDate: "2026-08-11",
      intentSnapshot: {
        kind: "cardio",
        modality: "Elliptical",
        durationMinutes: { min: 20, max: 25 },
      },
    });
  });

  it("marks a cycle complete only when Today can verify every scheduled day", async () => {
    const published = await publish(fixedDocument(firstLineageId, secondLineageId));
    if (published.outcome !== "published") throw new Error("Publish failed.");
    const { scheduleVersionId } = published;
    const read = async () =>
      (await getTodayData(database.db, userId, "America/Toronto"))?.schedule;
    const first = and(
      eq(scheduledProgramEvents.scheduleVersionId, scheduleVersionId),
      eq(scheduledProgramEvents.sequenceNo, 1),
    );
    const resolvedAt = new Date("2026-08-16T20:00:00Z");
    await database.db.update(scheduledProgramEvents)
      .set({ status: "skipped", revision: 1, resolvedAt })
      .where(eq(scheduledProgramEvents.scheduleVersionId, scheduleVersionId));
    await database.db.update(scheduledProgramEvents)
      .set({ status: "started", revision: 2, resolvedAt: null }).where(first);
    expect(await read()).toMatchObject({ nextEvent: null, complete: false });
    await database.db.update(scheduledProgramEvents)
      .set({ status: "completed", revision: 3, resolvedAt }).where(first);
    expect(await read()).toMatchObject({ nextEvent: null, complete: true });

    // Simulate incomplete historical data on this disposable fixture. The
    // remaining sequence is contiguous but shorter than the immutable plan.
    await database.client.transaction(async (tx) => {
      await tx.query("SET LOCAL workout_tracker.authorized_delete = 'snapshot_restore'");
      await tx.query(`
        DELETE FROM scheduled_program_events WHERE schedule_version_id = $1 AND sequence_no = 7
      `, [scheduleVersionId]);
    });
    expect(await read()).toMatchObject({ nextEvent: null, complete: false });
    await database.db.update(scheduledProgramEvents)
      .set({ status: "scheduled", revision: 0, resolvedAt: null })
      .where(eq(scheduledProgramEvents.scheduleVersionId, scheduleVersionId));
    expect(await getProgramScheduleEditorState(database.db, userId, programId)).toMatchObject({
      intact: false, canStartNextCycle: false,
    });
    expect(await publish(fixedDocument(firstLineageId, secondLineageId), {
      expectedCurrentScheduleVersionId: scheduleVersionId,
    })).toEqual({ outcome: "conflict" });
  });

  it("does not let a routine import strand an unfinished active schedule", async () => {
    await publish(fixedDocument(firstLineageId, secondLineageId));
    const replacement = await activateProgramAtomically(database.db, {
      userId,
      loadUnit: "lb",
      programName: "Replacement",
      days: [{
        name: "Replacement A",
        exercises: [{
          exerciseId,
          sets: 2,
          repMin: 8,
          repMax: 10,
          targetLoad: 80,
          targetLoadUnit: "lb",
          restSec: 60,
          supersetKey: null,
          notes: null,
        }],
      }],
      changeSummary: "Attempt replacement",
      auditAction: "program.activate",
      auditSummary: "Attempt replacement",
      expectedCurrentProgramVersionId: programVersionId,
    });
    expect(replacement).toEqual({
      ok: false,
      reason: "This active Program has an unfinished schedule. Add these routines as a new Program, or finish the current schedule before replacing it.",
    });
    expect((await getCurrentProgramSchedule(database.db, userId, programId))?.nextEvent)
      .toMatchObject({ status: "scheduled", routineLineageId: firstLineageId });

    const separate = await activateProgramAtomically(database.db, {
      userId,
      loadUnit: "lb",
      programName: "Separate",
      days: [{
        name: "Separate A",
        exercises: [{
          exerciseId,
          sets: 2,
          repMin: 8,
          repMax: 10,
          targetLoad: 80,
          targetLoadUnit: "lb",
          restSec: 60,
          supersetKey: null,
          notes: null,
        }],
      }],
      changeSummary: "Create separate Program",
      auditAction: "program.activate",
      auditSummary: "Create separate Program",
      expectedCurrentProgramVersionId: programVersionId,
      destination: "create_new_active",
    });
    expect(separate).toMatchObject({ ok: true, replacedPrograms: 1 });
    expect((await getCurrentProgramSchedule(database.db, userId, programId))?.nextEvent)
      .toMatchObject({ status: "scheduled", routineLineageId: firstLineageId });
  });

  it("replays an exact request and rejects conflicting reuse", async () => {
    const requestId = crypto.randomUUID();
    const document = fixedDocument(firstLineageId, secondLineageId);
    const first = await publish(document, { requestId });
    expect(first.outcome).toBe("published");
    await expect(publish(document, { requestId })).resolves.toMatchObject({
      outcome: "replayed",
      scheduleVersionId:
        first.outcome === "published" ? first.scheduleVersionId : "",
    });
    await expect(
      publish(fixedDocument(firstLineageId, secondLineageId, {
        phaseName: "Changed",
      }), { requestId }),
    ).resolves.toEqual({ outcome: "conflict" });
    expect(
      await database.db.query.programScheduleVersions.findMany(),
    ).toHaveLength(1);
  });

  it("rejects missing routine lineage, cross-owner access, and stale publication", async () => {
    await expect(
      publish(fixedDocument(crypto.randomUUID(), secondLineageId)),
    ).resolves.toEqual({ outcome: "conflict" });
    const published = await publish(
      fixedDocument(firstLineageId, secondLineageId),
    );
    if (published.outcome !== "published") throw new Error("Publish failed.");
    await expect(
      publish(
        fixedDocument(firstLineageId, secondLineageId, {
          phaseName: "Version 2",
        }),
      ),
    ).resolves.toEqual({ outcome: "conflict" });
    await expect(
      publishProgramSchedule(database.db, crypto.randomUUID(), {
        programId,
        sourceProgramVersionId: programVersionId,
        expectedCurrentScheduleVersionId: published.scheduleVersionId,
        requestId: crypto.randomUUID(),
        timezone: "America/Toronto",
        document: fixedDocument(firstLineageId, secondLineageId),
      }),
    ).resolves.toEqual({ outcome: "conflict" });
  });

  it("replaces a schedule only while every occurrence is untouched", async () => {
    const first = await publish(
      fixedDocument(firstLineageId, secondLineageId),
    );
    if (first.outcome !== "published") throw new Error("Publish failed.");
    const second = await publish(
      fixedDocument(firstLineageId, secondLineageId, {
        phaseName: "Revised",
      }),
      { expectedCurrentScheduleVersionId: first.scheduleVersionId },
    );
    expect(second).toMatchObject({ outcome: "published", versionNo: 2 });
    const oldAfter = await database.db.query.scheduledProgramEvents.findMany({
      where: eq(
        scheduledProgramEvents.scheduleVersionId,
        first.scheduleVersionId,
      ),
      orderBy: asc(scheduledProgramEvents.sequenceNo),
    });
    expect(oldAfter.every((event) => event.status === "superseded")).toBe(
      true,
    );
    const current = await getCurrentProgramSchedule(
      database.db,
      userId,
      programId,
    );
    expect(current?.version.id).toBe(
      second.outcome === "published" ? second.scheduleVersionId : "",
    );
    expect(current?.nextEvent?.currentLocalDate).toBe("2026-08-10");
  });

  it.each([
    "started",
    "completed",
    "skipped",
    "abandoned",
    "manual-rescheduled",
    "rolling-shifted",
  ])(
    "rejects schedule replacement after an occurrence is %s",
    async (state) => {
      const document =
        state === "rolling-shifted"
          ? rollingDocument(firstLineageId)
          : fixedDocument(firstLineageId, secondLineageId);
      const first = await publish(document);
      if (first.outcome !== "published") throw new Error("Publish failed.");
      const events = await database.db.query.scheduledProgramEvents.findMany({
        where: eq(
          scheduledProgramEvents.scheduleVersionId,
          first.scheduleVersionId,
        ),
        orderBy: asc(scheduledProgramEvents.sequenceNo),
      });
      const resolvedAt = new Date("2026-08-10T18:00:00.000Z");
      if (state === "started") {
        await database.db
          .update(scheduledProgramEvents)
          .set({ status: "started", revision: 1 })
          .where(eq(scheduledProgramEvents.id, events[0].id));
      } else if (
        state === "completed" ||
        state === "skipped" ||
        state === "abandoned"
      ) {
        await database.db
          .update(scheduledProgramEvents)
          .set({ status: state, revision: 1, resolvedAt })
          .where(eq(scheduledProgramEvents.id, events[0].id));
      } else {
        await database.db
          .update(scheduledProgramEvents)
          .set({
            currentLocalDate: "2026-08-11",
            adjustmentKind:
              state === "rolling-shifted" ? "shift" : "manual",
            revision: 1,
          })
          .where(eq(scheduledProgramEvents.id, events[0].id));
      }
      const before = await database.db.query.scheduledProgramEvents.findMany({
        where: eq(
          scheduledProgramEvents.scheduleVersionId,
          first.scheduleVersionId,
        ),
        orderBy: asc(scheduledProgramEvents.sequenceNo),
      });

      await expect(
        publish(document, {
          expectedCurrentScheduleVersionId: first.scheduleVersionId,
        }),
      ).resolves.toEqual({ outcome: "conflict" });

      expect(
        await database.db.query.programScheduleVersions.findMany(),
      ).toHaveLength(1);
      expect(
        await database.db.query.scheduledProgramEvents.findMany({
          where: eq(
            scheduledProgramEvents.scheduleVersionId,
            first.scheduleVersionId,
          ),
          orderBy: asc(scheduledProgramEvents.sequenceNo),
        }),
      ).toEqual(before);
      expect(
        (await database.db.query.programSchedules.findFirst())?.currentVersionId,
      ).toBe(first.scheduleVersionId);
    },
  );

  it("shifts a rolling tail, rejects stale revisions, and replays exactly", async () => {
    const published = await publish(rollingDocument(firstLineageId));
    if (published.outcome !== "published") throw new Error("Publish failed.");
    const events = await database.db.query.scheduledProgramEvents.findMany({
      where: eq(
        scheduledProgramEvents.scheduleVersionId,
        published.scheduleVersionId,
      ),
      orderBy: asc(scheduledProgramEvents.sequenceNo),
    });
    const requestId = crypto.randomUUID();
    const shifted = await adjustScheduledProgramEvent(database.db, userId, {
      eventId: events[1].id,
      expectedRevision: 0,
      requestId,
      adjustment: { kind: "shift_rolling", days: 2 },
    });
    expect(shifted).toEqual({ outcome: "applied", affected: 7 });
    await expect(
      adjustScheduledProgramEvent(database.db, userId, {
        eventId: events[1].id,
        expectedRevision: 0,
        requestId,
        adjustment: { kind: "shift_rolling", days: 2 },
      }),
    ).resolves.toEqual({ outcome: "replayed", affected: 7 });
    const after = await database.db.query.scheduledProgramEvents.findMany({
      where: eq(
        scheduledProgramEvents.scheduleVersionId,
        published.scheduleVersionId,
      ),
      orderBy: asc(scheduledProgramEvents.sequenceNo),
    });
    expect(after.map((event) => event.currentLocalDate)).toEqual([
      "2026-08-10",
      "2026-08-13",
      "2026-08-14",
      "2026-08-15",
      "2026-08-16",
      "2026-08-17",
      "2026-08-18",
      "2026-08-19",
    ]);
    await expect(
      adjustScheduledProgramEvent(database.db, userId, {
        eventId: events[1].id,
        expectedRevision: 0,
        requestId: crypto.randomUUID(),
        adjustment: { kind: "skip" },
      }),
    ).resolves.toEqual({ outcome: "conflict" });
  });

  it("requires explicit non-resistance completion and rejects same-day resistance compression", async () => {
    const published = await publish(
      fixedDocument(firstLineageId, secondLineageId),
    );
    if (published.outcome !== "published") throw new Error("Publish failed.");
    const events = await database.db.query.scheduledProgramEvents.findMany({
      where: eq(
        scheduledProgramEvents.scheduleVersionId,
        published.scheduleVersionId,
      ),
      orderBy: asc(scheduledProgramEvents.sequenceNo),
    });
    await expect(
      adjustScheduledProgramEvent(database.db, userId, {
        eventId: events[2].id,
        expectedRevision: 0,
        requestId: crypto.randomUUID(),
        adjustment: {
          kind: "manual_reschedule",
          toLocalDate: events[0].currentLocalDate,
        },
      }),
    ).resolves.toEqual({ outcome: "conflict" });
    await expect(
      completeNonResistanceScheduledEvent(database.db, userId, {
        eventId: events[0].id,
        expectedRevision: 0,
        requestId: crypto.randomUUID(),
      }),
    ).resolves.toEqual({ outcome: "conflict" });
    await expect(
      completeNonResistanceScheduledEvent(database.db, userId, {
        eventId: events[1].id,
        expectedRevision: 0,
        requestId: crypto.randomUUID(),
        completedAt: new Date("2026-08-11T17:00:00.000Z"),
      }),
    ).resolves.toEqual({ outcome: "applied", affected: 1 });
    expect(
      await database.db.query.scheduledProgramEvents.findFirst({
        where: and(
          eq(scheduledProgramEvents.id, events[1].id),
          eq(scheduledProgramEvents.status, "completed"),
        ),
      }),
    ).toMatchObject({ revision: 1, resolvedAt: expect.any(Date) });
    expect(
      await database.db.query.auditLogs.findMany({
        where: eq(auditLogs.userId, userId),
      }),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: "program_schedule.complete_non_resistance",
        }),
      ]),
    );
  });
});
