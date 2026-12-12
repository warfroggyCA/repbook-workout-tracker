import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { completedSets, sessionExercises } from "@/db/schema";
import { HistoryExercisesWorkspace } from "@/components/history/history-exercises-workspace";
import type { HistoryEvidencePage } from "@/lib/history-navigation";
import { getHistoryReport, type HistoryReport } from "@/services/history-report";
import { createMigratedTestDatabase } from "../helpers/database";
import { seedV2H02CadenceTargetsTime, V2_H02_NOW } from "../helpers/v2-h02-cadence-targets-time";

function ids(report: HistoryReport) {
  return report.exerciseEvidence.flatMap((item) => item.evidence)
    .sort((a, b) => a.displayOrder - b.displayOrder)
    .map((item) => item.setId);
}

it("pages matching sets across tied work, keeps scores and rejects foreign and stale anchors", async () => {
  const database = await createMigratedTestDatabase();
  const { db } = database;
  try {
    const { userId, sessionIds, exerciseId, setIds } = await seedV2H02CadenceTargetsTime(db);
    const slots = await db.insert(sessionExercises).values(
      [sessionIds.first, sessionIds.first, sessionIds.otherOwner].map((sessionId, i) => ({
        sessionId, exerciseId, orderIdx: 10 + i, modificationType: "added" as const,
      })),
    ).returning();
    // Two saved slots with the same set numbers, day, time and session.
    const sets = await db.insert(completedSets).values(
      slots.slice(0, 2).flatMap((slot) => Array.from({ length: 26 }, (_, i) => ({
        sessionExerciseId: slot.id, setNo: i + 1, metricType: "reps" as const, reps: 8,
      }))),
    ).returning();
    const expected = sets.sort((a, b) =>
      b.setNo - a.setNo || b.id.localeCompare(a.id),
    ).map((set) => set.id);
    const [foreign] = await db.insert(completedSets).values({
      sessionExerciseId: slots[2].id, setNo: 8, metricType: "reps", reps: 8,
    }).returning();
    const profile = { timezone: "America/Toronto", unit: "lb" } as const;
    const read = (page?: HistoryEvidencePage) => getHistoryReport(
      db, userId, "all", 3, V2_H02_NOW, profile, { exerciseId, tier: "legacy", page },
    );
    const render = (report: HistoryReport, evidencePage?: HistoryEvidencePage) => renderToStaticMarkup(
      <HistoryExercisesWorkspace
        report={report}
        unit="lb"
        context={{ range: "all", view: "exercises", exerciseId, evidenceTier: "legacy", evidencePage }}
      />,
    );
    const spy = vi.spyOn(database.client, "query");
    const first = await read();
    const queryCount = spy.mock.calls.length;
    expect(ids(first)).toEqual(expected.slice(0, 24));
    expect(first.hasMoreExerciseEvidence).toBe(true);
    expect(render(first)).not.toContain("Newer sets");
    const older = `older.${expected[23]}` as const;
    expect(render(first)).toContain(`evidencePage=${older}#history-exercise-records`);

    // A new result in front of page one must not move the next boundary.
    await db.insert(completedSets).values({
      sessionExerciseId: slots[0].id, setNo: 30, metricType: "reps", reps: 10,
    });
    spy.mockClear();
    const second = await read(older);
    expect(spy.mock.calls).toHaveLength(queryCount);
    expect(ids(second)).toEqual(expected.slice(24, 48));
    expect(second.exerciseProgress).toEqual(first.exerciseProgress);
    expect(second.records).toEqual(first.records);
    const html = render(second, older);
    expect(html).toContain(`evidenceTier=legacy&amp;evidencePage=${older}&amp;returnRow=history-set-${expected[24]}`);
    expect(html).toContain(`evidencePage=newer.${expected[24]}`);
    expect(html).not.toContain(`evidenceTier=imported&amp;evidencePage=`);
    const third = await read(`older.${expected[47]}`);
    expect(ids(third)).toEqual(expected.slice(48));
    expect(third.hasMoreExerciseEvidence).toBe(false);
    expect(ids(await read(`newer.${expected[48]}`))).toEqual(ids(second));
    expect(ids(await read(`newer.${expected[24]}`))).toEqual(ids(first));

    for (const invalid of [foreign.id, setIds.below, crypto.randomUUID()]) {
      const boundary = `older.${invalid}` as const;
      const stale = await read(boundary);
      expect(ids(stale)).toEqual([]);
      expect(render(stale, boundary)).toContain("Show newest sets");
    }
    const insights = await getHistoryReport(db, userId, "all", 3, V2_H02_NOW, profile, "summary");
    expect(insights.exerciseEvidence).toEqual([]);
    expect(insights.records).toEqual(first.records);
    expect(insights.exerciseProgress).toEqual(first.exerciseProgress);
    expect(insights.overview).toEqual(first.overview);
    spy.mockRestore();
  } finally {
    await database.close();
  }
}, 30_000);
