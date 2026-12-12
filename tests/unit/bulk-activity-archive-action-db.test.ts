import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetActivityHistory } from "@/app/actions/activities";
import { healthActivities, users } from "@/db/schema";
import { getArchiveList, getBulkActivityArchivePreview } from "@/services/archive";
import { createMigratedTestDatabase, type TestDatabase } from "../helpers/database";

const mocks = vi.hoisted(() => ({ user: vi.fn(), db: vi.fn(), protect: vi.fn() }));
vi.mock("@/lib/user", () => ({ getCurrentUser: mocks.user }));
vi.mock("@/db", () => ({ getDb: mocks.db }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/services/snapshots", () => ({ createAutomaticSafetySnapshot: mocks.protect }));

describe("manual activity archive confirmation", () => {
  let database: TestDatabase;
  let owner: string;
  let other: string;
  let activityId: string;

  beforeEach(async () => {
    vi.resetAllMocks();
    database = await createMigratedTestDatabase();
    const { db } = database;
    [{ id: owner }, { id: other }] = await db.insert(users).values([
      { email: "archive-owner@example.test" }, { email: "archive-other@example.test" },
    ]).returning();
    [{ id: activityId }] = await db.insert(healthActivities).values([owner, other].map((userId) => ({
      userId, activityType: "walk", startedAt: new Date("2026-07-01T12:00:00Z"),
      timezone: "America/Toronto", durationSeconds: 600, fingerprint: "same-walk",
    }))).returning();
    mocks.user.mockResolvedValue({ id: owner });
    mocks.db.mockResolvedValue(db);
    mocks.protect.mockResolvedValue({ ok: true });
  }, 30_000);
  afterEach(async () => database.close());

  it("refuses count-only clients, a different owner and edited activities before protection", async () => {
    const { db } = database;
    const preview = await getBulkActivityArchivePreview(db, owner);
    const foreign = await getBulkActivityArchivePreview(db, other);
    // @ts-expect-error A cached earlier client may still submit just a count.
    expect(await resetActivityHistory(1)).toMatchObject({ ok: false });
    expect(await resetActivityHistory(foreign)).toMatchObject({ ok: false });
    await db.update(healthActivities).set({ notes: "Edited walk" })
      .where(eq(healthActivities.id, activityId));
    expect(await resetActivityHistory(preview)).toMatchObject({ ok: false });
    expect(mocks.protect).not.toHaveBeenCalled();
    expect(await getArchiveList(db, owner, ["activity_history"])).toEqual([]);
  });

  it("rechecks revisions after protection and fails closed on an unverified safety copy", async () => {
    const { db } = database;
    const preview = await getBulkActivityArchivePreview(db, owner);
    mocks.protect.mockImplementationOnce(async () => {
      await db.update(healthActivities).set({ durationSeconds: 630 })
        .where(eq(healthActivities.id, activityId));
      return { ok: true };
    });
    expect(await resetActivityHistory(preview)).toMatchObject({ ok: false });
    expect(mocks.protect).toHaveBeenCalledOnce();
    expect(await getArchiveList(db, owner, ["activity_history"])).toEqual([]);
    const refreshed = await getBulkActivityArchivePreview(db, owner);
    expect(refreshed.activities).toBe(1);
    mocks.protect.mockResolvedValueOnce({ ok: false, reason: "Unavailable" });
    expect(await resetActivityHistory(refreshed)).toMatchObject({ ok: false });
    expect(await getBulkActivityArchivePreview(db, owner)).toEqual(refreshed);
    await db.update(healthActivities).set({ notes: "Unrelated" })
      .where(eq(healthActivities.userId, other));
    expect(await resetActivityHistory(refreshed)).toMatchObject({ ok: true, counts: { activities: 1 } });
    expect((await getBulkActivityArchivePreview(db, other)).activities).toBe(1);
    expect((await getBulkActivityArchivePreview(db, owner)).activities).toBe(0);
  });
});
