import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { archiveAIHistoryAction } from "@/app/actions/ai-privacy";
import { aiParsingEvents, archiveOperations, coachingInsights, users } from "@/db/schema";
import { getAIHistoryArchivePreview } from "@/services/ai-privacy";
import { createMigratedTestDatabase, type TestDatabase } from "../helpers/database";

const mocks = vi.hoisted(() => ({ user: vi.fn(), db: vi.fn(), protect: vi.fn() }));
vi.mock("@/lib/user", () => ({ getCurrentUser: mocks.user }));
vi.mock("@/db", () => ({ getDb: mocks.db }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/services/snapshots", () => ({ createAutomaticSafetySnapshot: mocks.protect }));

describe("AI history confirmation", () => {
  let database: TestDatabase;
  let owner: string;
  let other: string;

  beforeEach(async () => {
    vi.resetAllMocks();
    database = await createMigratedTestDatabase();
    const { db } = database;
    [{ id: owner }, { id: other }] = await db.insert(users).values([
      { email: "coach-owner@example.test" }, { email: "coach-other@example.test" },
    ]).returning();
    await db.insert(coachingInsights).values([owner, other].map((userId) => ({
      userId, kind: "qa", contentMd: "Original answer", dataDigest: {},
    })));
    await db.insert(aiParsingEvents).values([owner, other].map((userId) => ({
      userId, scope: "log" as const, task: "log_parse", rawInput: "Draft input",
    })));
    mocks.user.mockResolvedValue({ id: owner });
    mocks.db.mockResolvedValue(db);
    mocks.protect.mockResolvedValue({ ok: true });
  }, 30_000);
  afterEach(async () => database.close());

  it("refuses count-only clients, a different owner and stale history before creating a snapshot", async () => {
    const { db } = database;
    const preview = await getAIHistoryArchivePreview(db, owner);
    const foreign = await getAIHistoryArchivePreview(db, other);
    // @ts-expect-error A cached Settings page may still submit counts alone.
    expect(await archiveAIHistoryAction({ coachingInsights: 1, parsingInputs: 1 })).toMatchObject({ ok: false });
    expect(await archiveAIHistoryAction(foreign)).toMatchObject({ ok: false });
    await db.update(coachingInsights).set({ contentMd: "Edited answer" })
      .where(eq(coachingInsights.userId, owner));
    expect(await archiveAIHistoryAction(preview)).toMatchObject({ ok: false });
    expect(mocks.protect).not.toHaveBeenCalled();
    expect(await db.$count(archiveOperations)).toBe(0);
  });

  it("rechecks after snapshot creation and requires verified protection before clearing", async () => {
    const { db } = database;
    const preview = await getAIHistoryArchivePreview(db, owner);
    mocks.protect.mockImplementationOnce(async () => {
      await db.update(aiParsingEvents).set({ rawInput: "Revised draft" })
        .where(eq(aiParsingEvents.userId, owner));
      return { ok: true };
    });
    expect(await archiveAIHistoryAction(preview)).toMatchObject({ ok: false });
    expect(mocks.protect).toHaveBeenCalledOnce();
    const refreshed = await getAIHistoryArchivePreview(db, owner);
    expect(refreshed).toMatchObject({ coachingInsights: 1, parsingInputs: 1 });
    mocks.protect.mockRejectedValueOnce(new Error("private storage details"));
    const interrupted = await archiveAIHistoryAction(await getAIHistoryArchivePreview(db, owner));
    expect(interrupted).toMatchObject({
      ok: false, reason: expect.stringContaining("Check Settings and Archive"),
    });
    expect(JSON.stringify(interrupted)).not.toContain("private storage");
    mocks.protect.mockResolvedValueOnce({ ok: false, reason: "Unavailable" });
    expect(await archiveAIHistoryAction(refreshed)).toMatchObject({ ok: false });
    expect(await getAIHistoryArchivePreview(db, owner)).toEqual(refreshed);
    expect(await db.$count(archiveOperations)).toBe(0);
    expect(await archiveAIHistoryAction(refreshed)).toMatchObject({
      ok: true, operationId: expect.any(String), recordCounts: { coachingInsights: 1 },
    });
    expect(await getAIHistoryArchivePreview(db, owner)).toMatchObject({
      coachingInsights: 0, parsingInputs: 0,
    });
    expect(await getAIHistoryArchivePreview(db, other)).toMatchObject({
      coachingInsights: 1, parsingInputs: 1,
    });
  });
});
