import type { HistoryPattern } from "@/lib/history-patterns";
import type { Db } from "@/db";
import { and, desc, eq, gte, isNull, lte, or } from "drizzle-orm";
import {
  coachingInsights,
  contextualNotes,
  workoutSessions,
  type CoachingPrefs,
} from "@/db/schema";
import { runControlledStructuredGeneration } from "@/services/ai-control";
import {
  coachingReviewSchema,
  conciseCoachingReviewSchema,
  type CoachingReview,
} from "@/ai/tasks/coaching-review/schema";
import { coachingReviewSystemPrompt } from "@/ai/tasks/coaching-review/prompt";
import {
  coachingAnswerSchema,
  type CoachingAnswer,
} from "@/ai/tasks/coaching-qa/schema";
import { coachingQaSystemPrompt } from "@/ai/tasks/coaching-qa/prompt";
import { buildTrainingDigest, renderCoachingBrief, sampleStatusForWorkout, sampleWorkoutColumns } from "@/services/digest";
import { TRAINING_CADENCE_ALGORITHM_VERSION } from "@/lib/training-cadence";
import { PRESCRIPTION_OUTCOME_ALGORITHM_VERSION } from "@/lib/set-metric-semantics";
import { COACHING_WINDOW_DAYS, coachingWindowStart } from "@/lib/coach-review-status";

export type CoachingContext = Awaited<ReturnType<typeof buildCoachingContext>>;

export async function buildCoachingContext(
  db: Db,
  userId: string,
  coachingPreferences: CoachingPrefs,
  now = new Date(),
) {
  const since = coachingWindowStart(now);
  const [trainingDigest, visibleContextualNotes] = await Promise.all([
    buildTrainingDigest(db, userId, since, now),
    db
      .select({
        id: contextualNotes.id,
        linkedWorkout: sampleWorkoutColumns,
        body: contextualNotes.body,
        attachmentKind: contextualNotes.attachmentKind,
        sessionId: contextualNotes.sessionId,
        sessionExerciseId: contextualNotes.sessionExerciseId,
        occurrenceId: contextualNotes.occurrenceId,
        completedSetId: contextualNotes.completedSetId,
        programId: contextualNotes.programId,
        programVersionId: contextualNotes.programVersionId,
        workoutTemplateId: contextualNotes.workoutTemplateId,
        workoutTemplateExerciseId: contextualNotes.workoutTemplateExerciseId,
        capturedContext: contextualNotes.capturedContext,
        recordedAt: contextualNotes.recordedAt,
      })
      .from(contextualNotes)
      .leftJoin(
        workoutSessions,
        eq(contextualNotes.sessionId, workoutSessions.id),
      )
      .where(
        and(
          eq(contextualNotes.userId, userId),
          eq(contextualNotes.coachVisible, true),
          isNull(contextualNotes.archivedAt),
          or(
            isNull(contextualNotes.sessionId),
            and(eq(workoutSessions.userId, userId), isNull(workoutSessions.archivedAt)),
          ),
          gte(contextualNotes.recordedAt, since),
          lte(contextualNotes.recordedAt, now),
        ),
      )
      .orderBy(desc(contextualNotes.recordedAt), desc(contextualNotes.id))
      .limit(40),
  ]);
  const sampleSessions = trainingDigest.sessions.filter(s => s.sampleStatus === "verified");
  const unverified = trainingDigest.sessions.filter(s => s.sampleStatus === "uncertain");
  const linkedExamples =
    trainingDigest.pain.some(row => row.sampleStatus) ||
    trainingDigest.fatigue.some(row => row.sampleStatus) ||
    trainingDigest.liveCoachContext.messages.some(row => row.sampleStatus) ||
    visibleContextualNotes.some(row => sampleStatusForWorkout(row.linkedWorkout));

  return {
    generatedAt: now.toISOString(),
    windowDays: COACHING_WINDOW_DAYS,
    coachingPreferences,
    sampleData: {
      included: sampleSessions.length > 0 || unverified.length > 0 || linkedExamples,
      sessionCount: sampleSessions.length,
      realSessionCount: trainingDigest.sessions.length - sampleSessions.length - unverified.length,
      unverifiedSessionCount: unverified.length,
      rule: "Verified samples are examples. Records marked uncertain may be older examples. Exclude both, and totals containing either, from personal conclusions and Program decisions. A title alone cannot identify a sample.",
    },
    trainingDigest,
    contextualNotes: visibleContextualNotes.map(({ linkedWorkout, ...note }) => ({
      ...note,
      sampleStatus: sampleStatusForWorkout(linkedWorkout),
      body: note.body.slice(0, 1_000),
      semantics: "User observation; not an objective diagnosis.",
    })),
  };
}

/** Reuse the authoritative readable report instead of sending duplicate raw projections. */
export function coachingModelContext(context: CoachingContext) {
  const digest = context.trainingDigest;
  return {
    ...context,
    modelContextVersion: "coaching-brief-v1",
    trainingDigest: {
      cadence: digest.cadence,
      reporting: {
        targetAttainment: digest.reporting.targetAttainment,
        confidence: digest.reporting.confidence,
        coachSummary: digest.reporting.coachSummary,
      },
      pain: digest.pain,
      fatigue: digest.fatigue,
      dataGaps: digest.dataGaps,
      brief: renderCoachingBrief(digest),
    },
  };
}

// The provider receives context transiently. Keep only the facts needed to
// date a saved review or answer and check the inputs behind its calculations.
function savedCoachDigest(context: CoachingContext) {
  return {
    schemaVersion: "2",
    modelContextRetained: false,
    generatedAt: context.generatedAt,
    windowDays: context.windowDays,
    sourceEvidenceRevision: context.trainingDigest.reporting.evidenceRevision,
    sinceLocalDate: context.trainingDigest.range.sinceLocalDate,
    untilLocalDate: context.trainingDigest.range.untilLocalDate,
    cadenceAlgorithmVersion: TRAINING_CADENCE_ALGORITHM_VERSION,
    prescriptionOutcomeAlgorithmVersion: PRESCRIPTION_OUTCOME_ALGORITHM_VERSION,
  };
}

export async function createTrainingReview(
  db: Db,
  userId: string,
  coachingPreferences: CoachingPrefs,
) {
  const context = await buildCoachingContext(db, userId, coachingPreferences);
  const result = await runControlledStructuredGeneration(db, userId, {
    task: "weekly_review",
    system: coachingReviewSystemPrompt,
    input: JSON.stringify(coachingModelContext(context)),
    schema: conciseCoachingReviewSchema,
  });
  const [insight] = await db
    .insert(coachingInsights)
    .values({
      userId,
      kind: "manual_review",
      contentMd: JSON.stringify(result.value),
      dataDigest: savedCoachDigest(context),
      model: result.model,
    })
    .returning();

  return { insight, review: result.value, context };
}

export async function createCoachingAnswer(
  db: Db,
  userId: string,
  coachingPreferences: CoachingPrefs,
  question: string,
  pattern?: HistoryPattern,
) {
  const context = await buildCoachingContext(db, userId, coachingPreferences);
  const modelInput = {
    question,
    context: coachingModelContext(context),
    ...(pattern ? { historyPattern: pattern } : {}),
  };
  const result = await runControlledStructuredGeneration(db, userId, {
    task: "coaching_qa",
    system: coachingQaSystemPrompt,
    input: JSON.stringify(modelInput),
    schema: coachingAnswerSchema,
  });
  const [insight] = await db
    .insert(coachingInsights)
    .values({
      userId,
      kind: "qa",
      contentMd: JSON.stringify(result.value),
      dataDigest: { ...savedCoachDigest(context), question },
      model: result.model,
    })
    .returning();

  return { insight, answer: result.value, context };
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

export function parseStoredCoachingReview(
  content: string,
): CoachingReview | null {
  const parsed = coachingReviewSchema.safeParse(parseJson(content));
  return parsed.success ? parsed.data : null;
}

export function parseStoredCoachingAnswer(
  content: string,
): CoachingAnswer | null {
  const parsed = coachingAnswerSchema.safeParse(parseJson(content));
  return parsed.success ? parsed.data : null;
}

export function questionFromInsightDigest(digest: unknown): string | null {
  if (
    typeof digest !== "object" ||
    digest === null ||
    !("question" in digest) ||
    typeof digest.question !== "string" ||
    !digest.question.trim() ||
    digest.question.length > 600
  ) {
    return null;
  }
  return digest.question;
}

export async function getSavedCoachingAnswers(db: Db, userId: string) {
  const rows = await db.query.coachingInsights.findMany({
    where: and(
      eq(coachingInsights.userId, userId),
      eq(coachingInsights.kind, "qa"),
      isNull(coachingInsights.archivedAt),
    ),
    columns: { id: true, createdAt: true, contentMd: true, dataDigest: true },
    orderBy: [desc(coachingInsights.createdAt), desc(coachingInsights.id)],
    limit: 12,
  });
  return rows.flatMap((row) => {
    const answer = parseStoredCoachingAnswer(row.contentMd);
    if (!answer) return [];
    return [{ row, answer, question: questionFromInsightDigest(row.dataDigest) }];
  }).slice(0, 5);
}
