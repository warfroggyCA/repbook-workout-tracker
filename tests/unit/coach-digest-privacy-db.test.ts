import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { coachingInsights, healthActivities, userProfiles, users } from "@/db/schema";
import { coachReviewStatus } from "@/lib/coach-review-status";
import { PRESCRIPTION_OUTCOME_ALGORITHM_VERSION } from "@/lib/set-metric-semantics";
import { TRAINING_CADENCE_ALGORITHM_VERSION } from "@/lib/training-cadence";
import { getAIHistoryArchivePreview, archiveAIHistory } from "@/services/ai-privacy";
import { restoreArchiveOperation } from "@/services/archive";
import { createCoachingAnswer, createTrainingReview, getSavedCoachingAnswers } from "@/services/coaching";
import { runPrivacyRetention } from "@/services/privacy-retention";
import { captureUserSnapshot } from "@/services/snapshot-capture";
import { createMigratedTestDatabase, type TestDatabase } from "../helpers/database";

// Exercise the actual digest builders and writes without contacting a provider.
vi.mock("@/services/ai-control", () => ({
  AI_USAGE_RETENTION_DAYS: 90,
  runControlledStructuredGeneration: async () => ({
    value: { summary: "Synthetic response" },
    model: "synthetic",
  }),
}));

const marker = { schemaVersion: "2", modelContextRetained: false };
const algorithms = {
  cadenceAlgorithmVersion: TRAINING_CADENCE_ALGORITHM_VERSION,
  prescriptionOutcomeAlgorithmVersion: PRESCRIPTION_OUTCOME_ALGORITHM_VERSION,
};
const question = "What changed?";
const now = new Date("2026-09-29T12:00:00.000Z");
const windowFacts = {
  generatedAt: now.toISOString(),
  windowDays: 84,
  sinceLocalDate: "2026-07-07",
  untilLocalDate: "2026-09-29",
};

describe("Coach review and question retention", () => {
  let database: TestDatabase;
  let userId: string;
  beforeEach(async () => {
    database = await createMigratedTestDatabase();
    const [owner] = await database.db.insert(users)
      .values({ email: "synthetic-coach@example.test" }).returning();
    userId = owner.id;
  }, 30_000);
  afterEach(async () => {
    await database.close();
  });

  async function revision() {
    const owner = await database.db.query.users.findFirst({ where: eq(users.id, userId) });
    return String(owner?.analysisEvidenceRevision);
  }

  it("saves only dated review evidence and the QA question, and detects a same-day correction after Undo", async () => {
    const { db } = database;
    const [profile] = await db.insert(userProfiles).values({ userId, timezone: "UTC" }).returning();
    const [walk] = await db.insert(healthActivities).values({
      userId, activityType: "walk", timezone: "UTC", startedAt: new Date(),
      notes: "Synthetic activity notes", durationSeconds: 900, fingerprint: "sample-walk",
    }).returning();
    const before = await revision();
    const review = await createTrainingReview(db, userId, profile.coachingPrefs);
    const answer = await createCoachingAnswer(db, userId, profile.coachingPrefs, question);
    for (const { insight, context } of [review, answer]) {
      expect(insight.dataDigest).toEqual({
        ...marker, ...algorithms,
        generatedAt: context.generatedAt,
        windowDays: 84,
        sinceLocalDate: context.trainingDigest.range.sinceLocalDate,
        untilLocalDate: context.trainingDigest.range.untilLocalDate,
        sourceEvidenceRevision: before,
        ...(insight.kind === "qa" ? { question } : {}),
      });
      expect(coachReviewStatus(insight.dataDigest, before, new Date(context.generatedAt), "UTC").current).toBe(true);
    }
    expect((await runPrivacyRetention(db)).minimizedCoachContexts).toBe(0);
    const snapshot = await captureUserSnapshot(db, userId, new Date(), "synthetic");
    for (const saved of snapshot.tables.coaching_insights ?? []) {
      // Version 38's restore comparator has a narrower projection.
      expect(coachReviewStatus((saved as Record<string, unknown>).data_digest, before, new Date(), "UTC").current).toBe(false);
    }
    const archived = await archiveAIHistory(db, userId, await getAIHistoryArchivePreview(db, userId));
    if (!archived.ok || !archived.operationId) throw new Error("Expected a Coach archive");
    expect((await runPrivacyRetention(db)).minimizedCoachContexts).toBe(0);
    expect(await restoreArchiveOperation(db, userId, archived.operationId)).toMatchObject({ ok: true });
    expect(await revision()).toBe(before);
    const restored = await db.query.coachingInsights.findMany();
    expect(restored).toHaveLength(2);
    await db.update(healthActivities).set({ durationSeconds: 1200 }).where(eq(healthActivities.id, walk.id));
    const after = await revision();
    expect(after).not.toBe(before);
    for (const { insight, context } of [review, answer]) {
      const row = restored.find(item => item.id === insight.id);
      expect(row).toMatchObject({ archivedAt: null, contentMd: insight.contentMd });
      expect(row?.dataDigest).toEqual({
        ...(insight.dataDigest as Record<string, unknown>), retentionArchiveInsightId: insight.id,
      });
      const checkedAt = new Date(context.generatedAt);
      expect(coachReviewStatus(row?.dataDigest, before, checkedAt, "UTC").current).toBe(true);
      expect(coachReviewStatus(row?.dataDigest, after, checkedAt, "UTC").current).toBe(false);
    }
  });

  it("shows valid answers with missing questions only for active QA rows belonging to the owner", async () => {
    const { db } = database;
    const [other] = await db.insert(users).values({ email: "other@example.test" }).returning();
    const answer = { answer: "Saved answer.", evidence: [], dataGaps: [], safetyNote: null };
    const entry = { userId, kind: "qa", contentMd: JSON.stringify(answer), dataDigest: { question } };
    const [visible] = await db.insert(coachingInsights).values([
      { ...entry, dataDigest: { question: { context: "Private" } } },
      { ...entry, userId: other.id },
      { ...entry, kind: "manual_review" },
      { ...entry, contentMd: "invalid" },
    ]).returning();
    const operation = await archiveAIHistory(db, other.id, await getAIHistoryArchivePreview(db, other.id));
    expect(operation.ok).toBe(true);
    expect(await getSavedCoachingAnswers(db, other.id)).toEqual([]);
    await db.insert(coachingInsights).values({ ...entry, userId: other.id });
    const expected = [{ row: expect.objectContaining({ id: visible.id }), question: null, answer }];
    expect(await getSavedCoachingAnswers(db, userId)).toEqual(expected);
    await runPrivacyRetention(db, now);
    expect(await getSavedCoachingAnswers(db, userId)).toEqual(expected);
  });

  it("minimizes previous writers twice without inventing evidence or changing external receipts", async () => {
    const { db } = database;
    const sourceEvidenceRevision = await revision();
    const valid = { ...windowFacts, ...algorithms, sourceEvidenceRevision };
    const untrusted = { notes: "Synthetic private context", provider: { raw: "Synthetic raw input" } };
    const legacy = { ...valid, ...untrusted, sampleData: untrusted, completedSessions: 3 };
    const receipt = { schemaVersion: "external-analysis-import/1", rawResponseRetained: false };
    const cases = [
      { kind: "manual_review", input: { ...legacy, question }, expected: { ...marker, ...valid }, current: true },
      { kind: "qa", input: { ...marker, ...legacy, question }, expected: { ...marker, ...valid, question }, current: true },
      { kind: "qa", input: { ...marker, question }, expected: { ...marker, question }, current: false },
      { kind: "manual_review", input: { ...legacy, schemaVersion: "unknown" },
        expected: { ...marker, generatedAt: windowFacts.generatedAt, windowDays: 84 }, current: false },
      { kind: "qa", input: { ...marker, ...untrusted, question: untrusted, windowDays: untrusted,
        generatedAt: "2026-02-30T00:00:00.000Z", sinceLocalDate: "2026-02-30", untilLocalDate: untrusted,
        sourceEvidenceRevision: "9223372036854775808", retentionArchiveInsightId: crypto.randomUUID(),
        cadenceAlgorithmVersion: "calendar-cadence-v1 plus notes", prescriptionOutcomeAlgorithmVersion: untrusted },
        expected: marker, current: false },
      { kind: "qa", input: { question: "x".repeat(601), sourceEvidenceRevision: 0 }, expected: marker, current: false },
      { kind: "post_workout", input: [untrusted], expected: marker, current: false },
    ];
    const inserted = await db.insert(coachingInsights).values(
      cases.map(({ kind, input }) => ({ userId, kind, dataDigest: input, contentMd: "Saved wording" })),
    ).returning();
    const [external] = await db.insert(coachingInsights).values({
      userId, kind: "external_analysis_import", contentMd: "Saved observations", clientKey: crypto.randomUUID(),
      completedAt: now, responseStatus: "completed", dataDigest: receipt,
    }).returning();
    expect((await runPrivacyRetention(db, now)).minimizedCoachContexts).toBe(cases.length - 1);
    expect((await runPrivacyRetention(db, now)).minimizedCoachContexts).toBe(0);
    const rows = await db.query.coachingInsights.findMany();
    expect(rows.find(row => row.id === external.id)).toEqual(external);
    for (const [index, { expected, current }] of cases.entries()) {
      const row = rows.find(item => item.id === inserted[index].id);
      expect(row?.contentMd).toBe("Saved wording");
      expect(row?.dataDigest).toEqual(expected);
      expect(coachReviewStatus(row?.dataDigest, sourceEvidenceRevision, now, "UTC").current).toBe(current);
    }
  });
});
