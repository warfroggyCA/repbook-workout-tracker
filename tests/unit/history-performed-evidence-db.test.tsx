import { renderToStaticMarkup } from "react-dom/server";
import { eq, inArray } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { completedSets, sessionOccurrences } from "@/db/schema";
import { HistoryExercisesWorkspace } from "@/components/history/history-exercises-workspace";
import { getHistoryCalendarRecords, getHistoryReport, type HistoryReport } from "@/services/history-report";
import { formatHistorySetMeasurement } from "@/lib/history-set-measurement";
import { createMigratedTestDatabase, type TestDatabase } from "../helpers/database";
import { seedV2H02CadenceTargetsTime, V2_H02_NOW } from "../helpers/v2-h02-cadence-targets-time";
import {
  completeT01Workout,
  recordT01SupportedSets,
  seedT01RecordingTruth,
} from "../helpers/v2-t01-recording-truth";

function renderExercises(report: HistoryReport, exerciseId?: string) {
  return renderToStaticMarkup(
    <HistoryExercisesWorkspace
      report={report}
      context={{ range: "all", view: "exercises", exerciseId }}
      unit="lb"
    />,
  );
}

describe("History performed measurements", () => {
  let database: TestDatabase;
  beforeEach(async () => { database = await createMigratedTestDatabase(); }, 30_000);
  afterEach(async () => database.close());

  it("shows timed, assisted, substituted and legacy results even when none can be ranked", async () => {
    const { db } = database;
    const fixture = await seedT01RecordingTruth(db);
    await recordT01SupportedSets(db, fixture);
    const sessionExerciseId = fixture.sessionExerciseIds.loadedDuration;
    const [hold] = await db.insert(completedSets).values({
      sessionExerciseId, setNo: 1, weight: 16, weightUnit: "kg",
      metricType: "weight_duration_per_side", durationSeconds: 25,
      performedSemanticsVersion: 1, performedLoadType: "kettlebell",
      performedLoadSemantics: "per_implement",
    }).returning();
    await db.update(sessionOccurrences).set({
      outcome: "completed", revision: 1, completedSetId: hold.id, resolvedAt: new Date(),
    }).where(eq(sessionOccurrences.sessionExerciseId, sessionExerciseId));
    await completeT01Workout(db, fixture);
    const report = await getHistoryReport(db, fixture.userId, "all", 0);
    const html = renderExercises(report);
    const session = report.recentSessions.find((item) => item.id === fixture.sessionId)!;
    const calendar = await getHistoryCalendarRecords(db, fixture.userId, "lb", {
      view: "month", date: session.calendarDateKey,
    });
    expect(calendar.find((item) => item.id === fixture.sessionId)).toMatchObject({
      sets: 6, volume: 0, hasLoadedVolume: false,
    });
    expect(report.weekly.every((week) => !week.hasLoadedVolume)).toBe(true);
    expect(report.overview).toMatchObject({ timedActivitySeconds: 645, timedPerSideSeconds: 25 });
    expect(html).toContain("16 kg · 25 sec/side (both sides)");
    expect(html).toContain("45 seconds (counting basis unknown)");
    expect(html).toContain("1.2 km · 600 sec");
    expect(html).toContain("Assistance: 25 kg · 6 reps");
    expect(html).toContain("bodyweight × 8 reps");
    expect(html).toContain("50 lb × 10 reps (repetition counting basis unknown)");
    expect(html).not.toContain("— reps");
    expect(html).not.toContain("25 lb");
    expect(report.records).toEqual([]);
    expect(report.exerciseProgress.every((item) => item.changePercent == null)).toBe(true);
    expect(report.exerciseEvidence.flatMap((item) => item.evidence)).toContainEqual(
      expect.objectContaining({
        plannedExerciseId: fixture.exerciseIds.plannedSubstitution,
        performedExerciseId: fixture.exerciseIds.bodyweightSubstitution,
        comparisonEligible: false,
      }),
    );
  });

  it("normalizes only the score, compares distinct workouts and refuses mixed measurements", async () => {
    const { db } = database;
    const { userId, setIds, sessionIds, exerciseId } = await seedV2H02CadenceTargetsTime(db);
    const report = () => getHistoryReport(db, userId, "all", 0, V2_H02_NOW, { timezone: "UTC", unit: "lb" });
    await db.update(completedSets).set({ weight: 60 }).where(eq(completedSets.id, setIds.compatibleUnit));
    await db.update(completedSets).set({ excludeFromAnalytics: true }).where(eq(completedSets.id, setIds.unsupportedTarget));
    const measured = await report();
    expect(measured.exerciseProgress).toMatchObject([{
      first: { sourceSessionId: sessionIds.first, weight: 100, weightUnit: "lb" },
      latest: { sourceSessionId: sessionIds.renamed, weight: 60, weightUnit: "kg" },
      changePercent: 32.3,
    }]);
    expect(measured.records[0]).toMatchObject({ weight: 60, weightUnit: "kg" });
    expect(measured.weekly.some((week) => week.hasLoadedVolume)).toBe(true);
    const html = renderExercises(measured, exerciseId);
    expect(html).toContain("60 kg × 8");
    expect(html).toContain("+32.3% estimated strength");
    expect(html).toContain(`/history/${sessionIds.first}`);
    expect(html).toContain(`/history/${sessionIds.renamed}`);
    expect(html).not.toContain("60 lb");

    await db.update(completedSets).set({ excludeFromAnalytics: true })
      .where(inArray(completedSets.id, [setIds.compatibleUnit, setIds.above]));
    const repeated = await report();
    expect(repeated.exerciseProgress[0]).toMatchObject({
      changePercent: null,
      first: { sourceSessionId: sessionIds.first },
      latest: { sourceSessionId: sessionIds.first },
    });
    const { sessionExerciseId } = (await db.query.completedSets.findFirst({
      where: eq(completedSets.id, setIds.at),
    }))!;
    const [reps] = await db.insert(completedSets).values({
      sessionExerciseId, setNo: 3, performedSemanticsVersion: 1,
      metricType: "reps", weight: null, weightUnit: null, reps: 140,
      performedLoadType: "bodyweight", performedLoadSemantics: "bodyweight",
      loadEntryMeaning: "legacy_unknown", equipmentSnapshotId: null,
    }).returning();
    await db.insert(sessionOccurrences).values({
      sessionId: sessionIds.first, sessionExerciseId, kind: "working_set",
      origin: "ad_hoc", sequenceIdx: 3, kindOrdinal: 2,
      outcome: "completed", completedSetId: reps.id, resolvedAt: V2_H02_NOW,
      plannedExerciseId: exerciseId,
    });
    const mixed = await report();
    expect(mixed.records).toEqual([]);
    expect(mixed.exerciseProgress[0].changePercent).toBeNull();
    expect(mixed.exerciseEvidence[0].comparisonEligibleSets).toBe(0);
    expect(renderExercises(mixed, exerciseId)).toContain("140 reps");
  });
});

it("never supplies a missing historical unit", () => {
  expect(formatHistorySetMeasurement({
    metricType: "weight_reps", weight: 45, weightUnit: null, reps: 8,
  })).toContain("45 (unit unknown)");
});
