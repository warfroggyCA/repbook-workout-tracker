import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import {
  aiParsingEvents,
  aiUsageEvents,
  archiveOperationRecords,
  auditLogs,
  coachingInsights,
  dataSnapshots,
  exercises,
  importEvents,
  programs,
  userProfiles,
  users,
  workoutSessions,
} from "@/db/schema";
import { equipmentParseSchema } from "@/ai/tasks/equipment-parse/schema";
import {
  claimAIUsage,
  completeAIUsage,
  runControlledStructuredGeneration,
} from "@/services/ai-control";
import {
  createLiveCoachRetry,
  listLiveCoachMessages,
  markLiveCoachResponseFailed,
  startLiveCoachTurn,
} from "@/services/live-coaching";
import { runPrivacyRetention } from "@/services/privacy-retention";
import { activateProgramAtomically } from "@/services/program-activation";
import { captureUserSnapshot } from "@/services/snapshot-capture";
import {
  archiveAIHistory,
  getAIHistoryArchivePreview,
} from "@/services/ai-privacy";
import { getArchiveList, restoreArchiveOperation } from "@/services/archive";
import {
  createPermanentDeleteGrant,
  getPermanentDeletePreview,
  permanentlyDeleteArchiveOperation,
  PERMANENT_DELETE_CONFIRMATION,
} from "@/services/permanent-delete";
import {
  createMigratedTestDatabase,
  createStartBarrier,
  type TestDatabase,
} from "../helpers/database";

const NOW = new Date("2026-07-13T20:00:00.000Z");

describe("AI cost, concurrency, and privacy controls", () => {
  let database: TestDatabase;

  beforeEach(async () => {
    database = await createMigratedTestDatabase();
  }, 30_000);

  afterEach(async () => {
    vi.unstubAllEnvs();
    await database.close();
  });

  async function createUser(label: string) {
    const [user] = await database.db
      .insert(users)
      .values({ email: `${label}-${crypto.randomUUID()}@example.com` })
      .returning({ id: users.id });
    return user.id;
  }

  function reservation(totalTokens = 1_000) {
    return {
      inputTokens: Math.max(0, totalTokens - 100),
      outputTokens: Math.min(100, totalTokens),
      totalTokens,
    };
  }

  async function completedEvents(
    userId: string,
    count: number,
    overrides: Partial<typeof aiUsageEvents.$inferInsert> = {},
  ) {
    await database.db.insert(aiUsageEvents).values(
      Array.from({ length: count }, (_, index) => ({
        userId,
        task: "equipment_parse",
        logicalKey: `completed:${crypto.randomUUID()}:${index}`,
        status: "completed",
        leaseId: crypto.randomUUID(),
        leaseExpiresAt: new Date(NOW.getTime() + 60_000),
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        estimatedCostMicrousd: 0,
        startedAt: new Date(NOW.getTime() - 60_000),
        completedAt: NOW,
        ...overrides,
      })),
    );
  }

  it("distinguishes an oversized request from exhausted daily usage without reserving it", async () => {
    const userId = await createUser("oversized");
    await expect(
      claimAIUsage(database.db, {
        userId,
        task: "weekly_review",
        reservedUsage: reservation(250_001),
        now: NOW,
      }),
    ).rejects.toMatchObject({ code: "request_too_large" });
    expect(await database.db.select().from(aiUsageEvents)).toHaveLength(0);
  });

  it("atomically allows two running requests and rejects a simultaneous third", async () => {
    const userId = await createUser("concurrency");
    const start = createStartBarrier(3);
    const attempts = await Promise.allSettled(
      Array.from({ length: 3 }, (_, index) =>
        (async () => {
          await start();
          return claimAIUsage(database.db, {
            userId,
            task: "equipment_parse",
            logicalKey: `parallel:${index}`,
            reservedUsage: reservation(),
            now: NOW,
          });
        })(),
      ),
    );
    const claims = attempts.flatMap((attempt) =>
      attempt.status === "fulfilled" ? [attempt.value] : [],
    );
    const failures = attempts.flatMap((attempt) =>
      attempt.status === "rejected" ? [attempt.reason] : [],
    );

    expect(claims).toHaveLength(2);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({ code: "concurrent_limit" });
    expect(await database.db.select().from(aiUsageEvents)).toHaveLength(2);

    await Promise.all(
      claims.map((claim) =>
        completeAIUsage(database.db, claim, {
          model: "test-model",
          usage: reservation(250),
          now: NOW,
        }),
      ),
    );
  });

  it("enforces request, network, token, cost, and transcription budgets", async () => {
    const rateUser = await createUser("rate");
    await completedEvents(rateUser, 20);
    await expect(
      claimAIUsage(database.db, {
        userId: rateUser,
        task: "equipment_parse",
        reservedUsage: reservation(),
        now: NOW,
      }),
    ).rejects.toMatchObject({ code: "rate_limit" });

    const networkSource = await createUser("network-source");
    const networkTarget = await createUser("network-target");
    await completedEvents(networkSource, 40, { networkHash: "daily-network" });
    await expect(
      claimAIUsage(database.db, {
        userId: networkTarget,
        task: "equipment_parse",
        networkHash: "daily-network",
        reservedUsage: reservation(),
        now: NOW,
      }),
    ).rejects.toMatchObject({ code: "network_rate_limit" });

    const tokenUser = await createUser("tokens");
    await completedEvents(tokenUser, 1, { totalTokens: 249_500 });
    await expect(
      claimAIUsage(database.db, {
        userId: tokenUser,
        task: "equipment_parse",
        reservedUsage: reservation(1_000),
        now: NOW,
      }),
    ).rejects.toMatchObject({ code: "token_limit" });

    const costUser = await createUser("cost");
    await completedEvents(costUser, 1, { estimatedCostMicrousd: 4_950_000 });
    await expect(
      claimAIUsage(database.db, {
        userId: costUser,
        task: "equipment_parse",
        reservedUsage: {
          inputTokens: 0,
          outputTokens: 1_000,
          totalTokens: 1_000,
        },
        now: NOW,
      }),
    ).rejects.toMatchObject({ code: "cost_limit" });

    const routineUser = await createUser("routine-override");
    await completedEvents(routineUser, 1, {
      totalTokens: 249_500,
      estimatedCostMicrousd: 4_950_000,
    });
    const routineClaim = await claimAIUsage(database.db, {
      userId: routineUser,
      task: "routine_build",
      reservedUsage: reservation(10_000),
      now: NOW,
    });
    await completeAIUsage(database.db, routineClaim, {
      model: "test-model",
      usage: reservation(100),
      now: NOW,
    });

    const transcriptionRateUser = await createUser("transcription-rate");
    await completedEvents(transcriptionRateUser, 10, {
      task: "live_coach_transcription",
      audioSeconds: 1,
    });
    await expect(
      claimAIUsage(database.db, {
        userId: transcriptionRateUser,
        task: "live_coach_transcription",
        reservedUsage: reservation(0),
        audioSeconds: 1,
        now: NOW,
      }),
    ).rejects.toMatchObject({ code: "transcription_rate_limit" });

    const durationUser = await createUser("transcription-duration");
    await completedEvents(durationUser, 1, {
      task: "live_coach_transcription",
      audioSeconds: 1_190,
    });
    await expect(
      claimAIUsage(database.db, {
        userId: durationUser,
        task: "live_coach_transcription",
        reservedUsage: reservation(0),
        audioSeconds: 20,
        now: NOW,
      }),
    ).rejects.toMatchObject({ code: "transcription_duration_limit" });
  });

  it("reclaims expired work and records model usage without storing prompts", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("AI_FAKE", "1");
    const userId = await createUser("usage");
    const expired = await claimAIUsage(database.db, {
      userId,
      task: "equipment_parse",
      logicalKey: "reclaimable",
      reservedUsage: reservation(),
      leaseSeconds: 1,
      now: new Date(NOW.getTime() - 2_000),
    });
    const reclaimed = await claimAIUsage(database.db, {
      userId,
      task: "equipment_parse",
      logicalKey: "reclaimable",
      reservedUsage: reservation(),
      now: NOW,
    });
    expect(reclaimed.id).not.toBe(expired.id);
    expect(
      await database.db.query.aiUsageEvents.findFirst({
        where: eq(aiUsageEvents.id, expired.id),
      }),
    ).toMatchObject({ status: "timed_out", failureCode: "lease_expired" });
    await completeAIUsage(database.db, reclaimed, {
      model: "test-model",
      usage: reservation(10),
      now: NOW,
    });

    const prompt = "Private equipment prompt that must not enter metering";
    const result = await runControlledStructuredGeneration(
      database.db,
      userId,
      {
        task: "equipment_parse",
        system: "Return structured equipment.",
        input: prompt,
        schema: equipmentParseSchema,
        logicalKey: "metered-success",
      },
    );
    expect(result.usage.totalTokens).toBeGreaterThan(0);
    const usage = await database.db.query.aiUsageEvents.findFirst({
      where: eq(aiUsageEvents.logicalKey, "metered-success"),
    });
    expect(usage).toMatchObject({
      status: "completed",
      model: "fake-dev",
      totalTokens: result.usage.totalTokens,
    });
    expect(JSON.stringify(usage)).not.toContain(prompt);
  });

  it("cancels a slow provider at the hard deadline and marks the lease timed out", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("AI_FAKE", "1");
    vi.stubEnv("AI_FAKE_PARSE_DELAY_MS", "100");
    const userId = await createUser("timeout");
    await expect(
      runControlledStructuredGeneration(database.db, userId, {
        task: "equipment_parse",
        system: "Return structured equipment.",
        input: "A rack and barbell",
        schema: equipmentParseSchema,
        logicalKey: "hard-timeout",
        deadlineMs: 10,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(
      await database.db.query.aiUsageEvents.findFirst({
        where: eq(aiUsageEvents.logicalKey, "hard-timeout"),
      }),
    ).toMatchObject({ status: "timed_out", failureCode: "timed_out" });
  });

  it("expires abandoned raw material while preserving validated application data", async () => {
    const userId = await createUser("retention");
    await database.db.insert(userProfiles).values({ userId, unit: "lb" });
    const [exercise] = await database.db
      .insert(exercises)
      .values({
        name: `Retention exercise ${crypto.randomUUID()}`,
        movementPattern: "squat",
        primaryMuscles: ["quadriceps"],
        loadType: "barbell",
      })
      .returning({ id: exercises.id });
    const [workout] = await database.db
      .insert(workoutSessions)
      .values({
        userId,
        templateName: "Retained workout",
        status: "completed",
        startedAt: new Date("2026-07-12T18:00:00.000Z"),
        finishedAt: new Date("2026-07-12T19:00:00.000Z"),
        timezone: "America/Toronto",
        localDate: "2026-07-12",
      })
      .returning();
    const program = await activateProgramAtomically(database.db, {
      userId,
      loadUnit: "lb",
      programName: "Retained program",
      days: [
        {
          name: "Retained day",
          exercises: [
            {
              exerciseId: exercise.id,
              sets: 3,
              repMin: 6,
              repMax: 8,
              targetLoad: 100,
              restSec: 90,
              supersetKey: null,
              notes: null,
            },
          ],
        },
      ],
      changeSummary: "Privacy retention fixture",
      auditAction: "program.activate",
      auditSummary: "Activated privacy retention fixture",
    });
    if (!program.ok) throw new Error(program.reason);
    const [confirmedImport, abandonedImport] = await database.db
      .insert(importEvents)
      .values([
        {
          userId,
          source: "paste",
          rawPayload: "confirmed private routine",
          parsedPayload: { temporary: true },
          confirmedPayload: { schemaVersion: "1", resolutions: [] },
          status: "confirmed",
        },
        {
          userId,
          source: "csv",
          rawPayload: "abandoned private csv",
          parsedPayload: { temporary: true },
          status: "parsed",
          retentionExpiresAt: new Date(NOW.getTime() - 1),
        },
      ])
      .returning();
    const [parseEvent] = await database.db
      .insert(aiParsingEvents)
      .values({
        userId,
        scope: "setup",
        task: "equipment_parse",
        rawInput: "private setup text",
        rawOutput: "private provider output",
        parsedJson: { temporary: true },
        confirmed: true,
        confirmedPayload: { items: [] },
      })
      .returning();
    const [coach] = await database.db
      .insert(coachingInsights)
      .values({
        userId,
        kind: "qa",
        contentMd: "Durable answer",
        dataDigest: {
          question: "Private question",
          fullContext: "x".repeat(2_000),
        },
      })
      .returning();
    await completedEvents(userId, 1, {
      startedAt: new Date("2026-03-01T00:00:00.000Z"),
      completedAt: new Date("2026-03-01T00:00:01.000Z"),
    });

    const safeBackup = await captureUserSnapshot(
      database.db,
      userId,
      NOW,
      "privacy-test",
    );
    expect(safeBackup.schemaVersion).toBe("38");
    expect(safeBackup.tables.import_events).toHaveLength(2);
    expect(safeBackup.tables.import_events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: confirmedImport.id,
          status: "confirmed",
          raw_payload: "",
          parsed_payload: null,
        }),
        expect.objectContaining({
          id: abandonedImport.id,
          status: "discarded",
          raw_payload: "",
          parsed_payload: null,
        }),
      ]),
    );
    expect(safeBackup.tables.ai_parsing_events).toEqual([
      expect.objectContaining({
        id: parseEvent.id,
        raw_input: "",
        raw_output: null,
        parsed_json: null,
      }),
    ]);
    expect(JSON.stringify(safeBackup.tables.coaching_insights)).not.toContain(
      "fullContext",
    );
    expect(
      await database.db.query.importEvents.findFirst({
        where: eq(importEvents.id, abandonedImport.id),
      }),
    ).toMatchObject({ rawPayload: "abandoned private csv", status: "parsed" });

    const result = await runPrivacyRetention(database.db, NOW);
    expect(result).toMatchObject({
      expiredImports: 1,
      redactedImports: 2,
      redactedAiParses: 1,
      minimizedCoachContexts: 1,
      expiredUsageEvents: 1,
    });

    expect(
      await database.db.query.importEvents.findFirst({
        where: eq(importEvents.id, confirmedImport.id),
      }),
    ).toMatchObject({
      status: "confirmed",
      rawPayload: "",
      parsedPayload: null,
      confirmedPayload: { schemaVersion: "1", resolutions: [] },
      payloadSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(
      await database.db.query.importEvents.findFirst({
        where: eq(importEvents.id, abandonedImport.id),
      }),
    ).toMatchObject({
      status: "discarded",
      rawPayload: "",
      parsedPayload: null,
    });
    expect(
      await database.db.query.aiParsingEvents.findFirst({
        where: eq(aiParsingEvents.id, parseEvent.id),
      }),
    ).toMatchObject({
      rawInput: "",
      rawOutput: null,
      parsedJson: null,
      confirmedPayload: { items: [] },
      inputSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(
      await database.db.query.coachingInsights.findFirst({
        where: eq(coachingInsights.id, coach.id),
      }),
    ).toMatchObject({
      contentMd: "Durable answer",
      dataDigest: {
        schemaVersion: "2",
        question: "Private question",
        modelContextRetained: false,
      },
    });
    expect(
      await database.db.query.workoutSessions.findFirst({
        where: eq(workoutSessions.id, workout.id),
      }),
    ).toBeDefined();
    expect(
      await database.db.query.programs.findFirst({
        where: eq(programs.id, program.programId),
      }),
    ).toBeDefined();
  });

  it("rejects another owner and same-count changes to either cleanup collection", async () => {
    const { db } = database;
    const owner = await createUser("reviewed");
    const other = await createUser("unrelated");
    const [answer] = await db.insert(coachingInsights).values([owner, other].map(userId => ({
      userId, kind: "qa", contentMd: "Original answer", dataDigest: { question: "Question" },
    }))).returning();
    const [input] = await db.insert(aiParsingEvents).values([owner, other].map(userId => ({
      userId, scope: "log" as const, task: "log_parse", rawInput: "First draft",
    }))).returning();
    const first = await getAIHistoryArchivePreview(db, owner);
    expect((await archiveAIHistory(db, other, first)).ok).toBe(false);
    await db.update(coachingInsights).set({ contentMd: "Corrected answer" })
      .where(eq(coachingInsights.id, answer.id));
    expect((await archiveAIHistory(db, owner, first)).ok).toBe(false);
    const second = await getAIHistoryArchivePreview(db, owner);
    await db.update(aiParsingEvents).set({ rawInput: "Second draft" })
      .where(eq(aiParsingEvents.id, input.id));
    expect((await archiveAIHistory(db, owner, second)).ok).toBe(false);
    expect(await db.$count(archiveOperationRecords)).toBe(0);
    expect(await db.$count(auditLogs)).toBe(0);
    const current = await getAIHistoryArchivePreview(db, owner);
    expect(current).toMatchObject({ coachingInsights: 1, parsingInputs: 1 });
    expect((await archiveAIHistory(db, owner, current)).ok).toBe(true);
    expect((await archiveAIHistory(db, owner, current)).ok).toBe(false);
    expect(await getAIHistoryArchivePreview(db, other)).toMatchObject({
      coachingInsights: 1, parsingInputs: 1,
    });
  });

  it("does not unarchive another owner's Coach row linked to the same operation", async () => {
    const { db } = database;
    const userId = await createUser("restore-owner");
    const other = await createUser("restore-other");
    await db.insert(coachingInsights).values({
      userId, kind: "qa", contentMd: "Owner answer", dataDigest: {},
    });
    const result = await archiveAIHistory(db, userId, await getAIHistoryArchivePreview(db, userId));
    if (!result.ok || !result.operationId) throw new Error("Missing archive.");
    await db.insert(coachingInsights).values({
      userId: other, kind: "qa", contentMd: "Separate answer", dataDigest: {},
      archivedAt: NOW, archiveOperationId: result.operationId,
    });
    expect((await restoreArchiveOperation(db, userId, result.operationId)).ok).toBe(true);
    expect(await getAIHistoryArchivePreview(db, userId)).toMatchObject({ coachingInsights: 1 });
    expect(await getAIHistoryArchivePreview(db, other)).toMatchObject({ coachingInsights: 0 });
  });

  it("audits irreversible input-only cleanup without creating an empty restore operation", async () => {
    const { db } = database;
    const userId = await createUser("inputs-only");
    await db.insert(coachingInsights).values({
      userId, kind: "future_kind", contentMd: "Different workflow", dataDigest: { version: 1 },
    });
    await db.insert(aiParsingEvents).values({
      userId, scope: "setup", task: "equipment_parse", rawInput: "",
      ambiguities: [{ note: "Stored clarification" }],
    });
    const preview = await getAIHistoryArchivePreview(db, userId);
    expect(preview).toMatchObject({ coachingInsights: 0, parsingInputs: 1 });
    expect(await archiveAIHistory(db, userId, preview)).toMatchObject({ ok: true, operationId: null });
    expect(await getArchiveList(db, userId, ["ai_history"])).toHaveLength(0);
    expect(await db.$count(archiveOperationRecords)).toBe(0);
    expect(await db.select().from(auditLogs)).toMatchObject([{
      action: "ai_history.clear_inputs", causeRef: { rawInputsRedacted: 1 },
    }]);
    expect(await db.select().from(aiParsingEvents)).toMatchObject([{
      rawRedactedAt: expect.any(Date), ambiguities: [],
    }]);
    expect(await db.select().from(coachingInsights)).toMatchObject([{
      archivedAt: null, dataDigest: { version: 1 },
    }]);
  });

  it("rolls back the archive and raw-input clear if the audit is missing", async () => {
    const { db, client } = database;
    const userId = await createUser("interrupted");
    await db.insert(coachingInsights).values({
      userId, kind: "manual_review", contentMd: "Durable review", dataDigest: {},
    });
    await db.insert(aiParsingEvents).values({
      userId, scope: "import", task: "routine_parse", rawInput: "Draft routine",
    });
    const before = await getAIHistoryArchivePreview(db, userId);
    await client.exec(`
      CREATE FUNCTION omit_cleanup_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RETURN NULL; END; $$;
      CREATE TRIGGER omit_cleanup BEFORE INSERT ON audit_logs
        FOR EACH ROW WHEN (NEW.action = 'ai_history.archive')
        EXECUTE FUNCTION omit_cleanup_audit();
    `);
    await expect(archiveAIHistory(db, userId, before)).rejects.toThrow("could not be verified");
    expect(await getAIHistoryArchivePreview(db, userId)).toEqual(before);
    expect(await getArchiveList(db, userId, ["ai_history"])).toHaveLength(0);
    expect(await db.$count(archiveOperationRecords)).toBe(0);
    expect(await db.select().from(aiParsingEvents)).toMatchObject([{
      rawInput: "Draft routine", rawRedactedAt: null,
    }]);
  });

  it("protects an active reply, refuses archived retries and resumes the same question after Undo", async () => {
    const { db } = database;
    const userId = await createUser("live");
    const [{ id: sessionId }] = await db.insert(workoutSessions).values({
      userId, status: "in_progress", startedAt: NOW, timezone: "UTC", localDate: "2026-07-13",
    }).returning();
    const input = {
      sessionId, clientKey: crypto.randomUUID(), content: "How was that set?",
      messageKind: "question" as const, inputMode: "text" as const,
    };
    const turn = await startLiveCoachTurn(db, userId, input);
    const responseId = turn.pendingResponse!.id;
    const pending = await getAIHistoryArchivePreview(db, userId);
    await db.update(coachingInsights).set({
      responseStatus: "generating", generationLeaseId: crypto.randomUUID(),
      generationStartedAt: new Date(), generationLeaseExpiresAt: new Date(Date.now() + 60_000),
    }).where(eq(coachingInsights.id, responseId));
    const busy = await getAIHistoryArchivePreview(db, userId);
    expect(busy.liveCoachBusy).toBe(true);
    expect((await archiveAIHistory(db, userId, pending)).ok).toBe(false);
    expect((await archiveAIHistory(db, userId, { ...busy, liveCoachBusy: false })).ok).toBe(false);
    await db.update(coachingInsights).set({
      responseStatus: "pending", generationLeaseId: null, generationLeaseExpiresAt: null,
    }).where(eq(coachingInsights.id, responseId));
    await markLiveCoachResponseFailed(db, userId, responseId, "Interrupted.");
    const result = await archiveAIHistory(db, userId, await getAIHistoryArchivePreview(db, userId));
    if (!result.ok || !result.operationId) throw new Error("Coach archive failed.");
    await expect(startLiveCoachTurn(db, userId, input)).rejects.toThrow("could not be matched");
    await expect(createLiveCoachRetry(db, userId, turn.userMessage.id)).rejects.toThrow("unavailable");
    expect(await listLiveCoachMessages(db, userId, sessionId)).toHaveLength(0);
    expect((await restoreArchiveOperation(db, userId, result.operationId)).ok).toBe(true);
    expect(await listLiveCoachMessages(db, userId, sessionId)).toHaveLength(2);
    const retried = await createLiveCoachRetry(db, userId, turn.userMessage.id);
    expect(retried).toMatchObject({ responseStatus: "pending", replyToId: turn.userMessage.id });
    expect((await startLiveCoachTurn(db, userId, input)).pendingResponse?.id).toBe(retried.id);
  });

  it("lets the user archive, restore, and permanently delete the exact AI history scope", async () => {
    const userId = await createUser("ai-archive");
    await database.db.insert(coachingInsights).values([
      {
        userId,
        kind: "manual_review",
        contentMd: "First durable answer",
        dataDigest: { fullContext: "private context one" },
      },
      {
        userId,
        kind: "qa",
        contentMd: "Second durable answer",
        dataDigest: {
          question: "Private question",
          fullContext: "private context two",
        },
      },
    ]);
    const [parseEvent] = await database.db
      .insert(aiParsingEvents)
      .values({
        userId,
        scope: "import",
        task: "routine_parse",
        rawInput: "private imported routine",
        rawOutput: "private model result",
        parsedJson: { temporary: true },
      })
      .returning();

    const preview = await getAIHistoryArchivePreview(database.db, userId);
    expect(preview).toEqual({
      coachingInsights: 2, parsingInputs: 1,
      membershipDigest: expect.stringMatching(/^[0-9a-f]{64}$/),
      liveCoachBusy: false,
    });
    const archived = await archiveAIHistory(database.db, userId, preview);
    expect(archived.ok).toBe(true);
    if (!archived.ok) throw new Error(archived.reason);
    if (!archived.operationId) throw new Error("Missing Coach archive.");
    expect(
      await getArchiveList(database.db, userId, ["ai_history"]),
    ).toHaveLength(1);
    expect(await database.db.query.coachingInsights.findMany()).toEqual([
      expect.objectContaining({ archivedAt: expect.any(Date) }),
      expect.objectContaining({ archivedAt: expect.any(Date) }),
    ]);
    expect(
      await database.db.query.aiParsingEvents.findFirst({
        where: eq(aiParsingEvents.id, parseEvent.id),
      }),
    ).toMatchObject({
      rawInput: "",
      rawOutput: null,
      parsedJson: null,
      inputSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    });

    expect(
      await restoreArchiveOperation(database.db, userId, archived.operationId),
    ).toMatchObject({ ok: true });
    expect(
      (await database.db.query.coachingInsights.findMany()).every(
        (insight) => insight.archivedAt == null,
      ),
    ).toBe(true);

    const archiveAgain = await archiveAIHistory(
      database.db,
      userId,
      await getAIHistoryArchivePreview(database.db, userId),
    );
    expect(archiveAgain.ok).toBe(true);
    if (!archiveAgain.ok) throw new Error(archiveAgain.reason);
    if (!archiveAgain.operationId) throw new Error("Missing Coach archive.");
    const deletePreview = await getPermanentDeletePreview(
      database.db,
      userId,
      archiveAgain.operationId,
    );
    expect(deletePreview).toMatchObject({
      rootType: "ai_history",
      deleteCounts: { coachingInsights: 2 },
      blockers: [],
    });
    const deleteNow = new Date();
    const grant = await createPermanentDeleteGrant(
      database.db,
      userId,
      archiveAgain.operationId,
      "dev-login",
      deleteNow,
      deleteNow,
    );
    expect(grant.ok).toBe(true);
    if (!grant.ok) throw new Error(grant.reason);
    const snapshotId = crypto.randomUUID();
    await database.db.insert(dataSnapshots).values({
      id: snapshotId,
      userId,
      name: "AI history delete safety snapshot",
      reason: "pre_permanent_delete",
      sourceOperationId: archiveAgain.operationId,
      status: "verified",
      objectPath: `snapshots/${userId}/${snapshotId}.wtbk`,
      appVersion: "test",
      schemaVersion: "14",
      sizeBytes: 1,
      recordCounts: {},
      plaintextChecksum: "plaintext",
      ciphertextChecksum: "ciphertext",
      encryptionAlgorithm: "aes-256-gcm",
      encryptionKeyVersion: "v1",
      snapshotKind: "automatic",
      verifiedAt: deleteNow,
    });
    const deleted = await permanentlyDeleteArchiveOperation(
      database.db,
      userId,
      archiveAgain.operationId,
      grant.token,
      PERMANENT_DELETE_CONFIRMATION,
      snapshotId,
    );
    if (!deleted.ok) throw new Error(deleted.reason);
    expect(await database.db.query.coachingInsights.findMany()).toHaveLength(0);
    expect(
      await database.db.query.aiParsingEvents.findFirst({
        where: eq(aiParsingEvents.id, parseEvent.id),
      }),
    ).toMatchObject({ rawInput: "", rawOutput: null, parsedJson: null });
  });
});
