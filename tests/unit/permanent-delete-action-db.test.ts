import { revalidatePath } from "next/cache";
import { renderToStaticMarkup } from "react-dom/server";
import PermanentDeletePage from "@/app/(main)/archive/[operationId]/delete/page";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { permanentlyDeleteArchiveOperation as submit } from "@/app/actions/permanent-delete";
import * as schema from "@/db/schema";
import * as calendar from "@/lib/workout-calendar";
import { PERMANENT_DELETE_COOKIE } from "@/lib/permanent-delete-cookie";
import { archiveActivityRecord } from "@/services/archive";
import {
  createPermanentDeleteGrant,
  getPermanentDeletePreview,
  getValidPermanentDeleteGrant,
  permanentDeleteReviewKey,
  recordedPermanentDeletion,
  permanentlyDeleteArchiveOperation as execute,
  PERMANENT_DELETE_CONFIRMATION,
} from "@/services/permanent-delete";
import { MemorySnapshotObjectStore } from "@/services/snapshot-store";
import { getSnapshotRestorePreview } from "@/services/snapshot-restore";
import { createDataSnapshot } from "@/services/snapshots";
import { createMigratedTestDatabase, type TestDatabase } from "../helpers/database";

const reviewRequired = { ok: false, reviewRequired: true, reason: expect.stringMatching(/review/i) };

const mocks = vi.hoisted(() => ({ user: vi.fn(), db: vi.fn(), cookies: vi.fn(), session: vi.fn() }));
vi.mock("@/lib/user", () => ({ getCurrentUser: mocks.user, readCurrentSession: mocks.session }));
vi.mock("@/lib/auth", () => ({ isAllowedEmail: vi.fn(), isGitHubAuthConfigured: vi.fn(), signIn: vi.fn() }));
vi.mock("@/db", () => ({ getDb: mocks.db }));
vi.mock("next/headers", () => ({ cookies: mocks.cookies }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }),
  notFound: () => { throw new Error("Preview unavailable"); },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/services/permanent-delete", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/permanent-delete")>();
  return { ...actual, permanentlyDeleteArchiveOperation: vi.fn(actual.permanentlyDeleteArchiveOperation) };
});
vi.mock("@/services/snapshots", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/snapshots")>();
  return {
    ...actual,
    createDataSnapshot: vi.fn<typeof actual.createDataSnapshot>((db, userId, input, dependencies) =>
      actual.createDataSnapshot(db, userId, input, {
        ...dependencies, store: new MemorySnapshotObjectStore(), appVersion: "synthetic",
        keyring: { currentVersion: "v1", resolve: () => Buffer.alloc(32, 12) },
      })),
  };
});

describe("permanent deletion binds the rendered review to this tab's approval", () => {
  let database: TestDatabase;
  let owner: string;
  let operationId: string;
  let firstId: string;
  let secondId: string;
  const cookies = new Map<string, string>();
  const session = { lastAuthProvider: "dev-login", lastProviderSignInAt: Date.now() - 1_000 };

  beforeEach(async () => {
    vi.clearAllMocks();
    cookies.clear();
    mocks.session.mockResolvedValue(session);
    mocks.cookies.mockResolvedValue({
      get: (name: string) => cookies.has(name) ? { value: cookies.get(name) } : undefined,
      set: (name: string, value: string) => cookies.set(name, value),
    });
    database = await createMigratedTestDatabase();
    const { db } = database;
    const timezone = "America/Toronto";
    [{ id: owner }] = await db.insert(schema.users).values({ email: "review@example.test" }).returning();
    await db.insert(schema.userProfiles).values({ userId: owner, unit: "lb", timezone });
    mocks.db.mockResolvedValue(db);
    mocks.user.mockResolvedValue({ id: owner, profile: { timezone } });
    [{ id: firstId }, { id: secondId }] = await db.insert(schema.healthActivities).values(
      ["Morning walk", "Afternoon walk"].map((title, hour) => ({
        userId: owner, activityType: "walk", title, timezone, durationSeconds: 900,
        startedAt: new Date(Date.UTC(2026, 0, 1, 12 + hour * 6)),
        source: "manual", fingerprint: crypto.randomUUID(),
      })),
    ).returning();
    const archive = await archiveActivityRecord(db, owner, firstId);
    if (!archive.ok) throw new Error(archive.reason);
    operationId = archive.operationId;
  }, 30_000);
  afterEach(async () => database.close());

  async function approve() {
    const { db } = database;
    const verifiedAt = new Date(Date.now() - 100);
    const result = await createPermanentDeleteGrant(db, owner, operationId, "dev-login", verifiedAt, verifiedAt);
    if (!result.ok) throw new Error(result.reason);
    cookies.set(PERMANENT_DELETE_COOKIE, result.token);
    const grant = await getValidPermanentDeleteGrant(db, owner, operationId, result.token, session);
    if (!grant) throw new Error("Expected a fresh approval");
    return { id: grant.id, preview: grant.preview, reviewKey: permanentDeleteReviewKey(grant.id, grant.preview) };
  }

  async function renderPage() {
    return renderToStaticMarkup(await PermanentDeletePage({
      params: Promise.resolve({ operationId }),
      searchParams: Promise.resolve({}),
    }));
  }

  function confirmation() {
    return { operationId, confirmation: PERMANENT_DELETE_CONFIRMATION, acknowledged: true };
  }

  async function expectUntouched(activityId: string) {
    expect(createDataSnapshot).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    const { db } = database;
    expect(await db.select().from(schema.dataSnapshots)).toHaveLength(0);
    expect(await db.select({ id: schema.healthActivities.id }).from(schema.healthActivities)
      .where(eq(schema.healthActivities.archiveOperationId, operationId))).toEqual([{ id: activityId }]);
    const grant = await getValidPermanentDeleteGrant(db, owner, operationId, cookies.get(PERMANENT_DELETE_COOKIE) ?? null, session);
    expect(grant?.consumedAt).toBeNull();
  }

  it("requires the exact confirmation, including case, spaces and line endings", async () => {
    const { reviewKey } = await approve();
    for (const value of [
      PERMANENT_DELETE_CONFIRMATION.toLowerCase(),
      PERMANENT_DELETE_CONFIRMATION.replace(" ", "  "),
      PERMANENT_DELETE_CONFIRMATION + " ",
      PERMANENT_DELETE_CONFIRMATION + "\n",
    ]) {
      await expect(submit({ ...confirmation(), reviewKey, confirmation: value })).resolves
        .toMatchObject({ ok: false, reason: expect.stringContaining(PERMANENT_DELETE_CONFIRMATION) });
    }
    await expectUntouched(firstId);
  });

  it("does not reuse an Archive cookie after signing in again", async () => {
    const { reviewKey } = await approve();
    mocks.session.mockResolvedValueOnce({ ...session, lastProviderSignInAt: Date.now() });
    await expect(submit({ ...confirmation(), reviewKey })).resolves.toMatchObject(reviewRequired);
    await expectUntouched(firstId);
  });

  it("rejects a cached client with no review key before making a copy", async () => {
    await approve();
    // @ts-expect-error An older form has no review key.
    expect(await submit(confirmation())).toMatchObject(reviewRequired);
    expect(await submit({ ...confirmation(), reviewKey: "incomplete" })).toMatchObject(reviewRequired);
    await expectUntouched(firstId);
  });

  it("never falls back to a prior safety copy if current workout dates fail restore validation", async () => {
    const { db } = database;
    const [workout] = await db.insert(schema.workoutSessions).values({
      userId: owner, status: "completed", timezone: "America/Vancouver", localDate: "2026-07-21",
      startedAt: new Date("2026-07-21T07:12:12Z"), finishedAt: new Date("2026-07-21T07:32:12Z"),
    }).returning();
    const storage = {
      store: new MemorySnapshotObjectStore(), appVersion: "synthetic",
      keyring: { currentVersion: "v1", resolve: () => Buffer.alloc(32, 12) },
    };
    const snapshots = await vi.importActual<typeof import("@/services/snapshots")>("@/services/snapshots");
    const prior = await snapshots.createDataSnapshot(db, owner, {
      name: "Earlier safety copy", reason: "pre_permanent_delete", sourceOperationId: operationId,
    }, storage);
    if (!prior.ok) throw new Error(prior.reason);

    // Model a changed timezone rule after the records and original copy were saved.
    const changedDay = vi.spyOn(calendar, "workoutLocalDate").mockReturnValue("2026-07-20");
    try {
      await expect(getSnapshotRestorePreview(db, owner, prior.snapshotId, "full", storage))
        .rejects.toThrow(/workout calendar identity/);
      const manual = await snapshots.createDataSnapshot(db, owner, {
        name: "Keep original records", reason: "manual",
      }, storage);
      if (!manual.ok) throw new Error(manual.reason);
      const copy = await snapshots.readVerifiedDataSnapshot(db, owner, manual.snapshotId, storage);
      expect(copy.payload.tables.workout_sessions).toMatchObject([{ id: workout.id, local_date: "2026-07-21" }]);

      const { reviewKey } = await approve();
      const request = { ...confirmation(), reviewKey };
      for (let attempt = 0; attempt < 2; attempt++) {
        await expect(submit(request)).resolves.toEqual({
          ok: false,
          reason: "Nothing was deleted because the safety snapshot could not be verified. Check your records in Recovery before trying again.",
        });
      }
      expect(createDataSnapshot).toHaveBeenCalledTimes(2);
      expect(execute).not.toHaveBeenCalled();
      expect(await db.select().from(schema.permanentDeleteGrants)).toMatchObject([{ consumedAt: null }]);
      expect(await db.select().from(schema.dataSnapshots)).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: prior.snapshotId, status: "verified" }),
        expect.objectContaining({ id: manual.snapshotId, status: "verified" }),
      ]));
      expect(await db.select().from(schema.dataSnapshots)).toHaveLength(2);
      expect(await db.select().from(schema.workoutSessions)).toEqual([workout]);
      expect(await db.query.healthActivities.findFirst({ where: eq(schema.healthActivities.id, firstId) }))
        .toMatchObject({ archiveOperationId: operationId });
    } finally {
      changedDay.mockRestore();
    }
  });

  it("refuses the earlier tab after reauthentication even with identical scope and accepts the fresh tab once", async () => {
    expect(await recordedPermanentDeletion(database.db, owner, operationId)).toBeNull();
    const a = await approve();
    const b = await approve();
    expect(a.preview).toEqual(b.preview);
    const review = await renderPage();
    expect(review).toContain("Confirm permanent deletion");
    expect(review).toContain("1 Archive entry");
    expect(review).toMatch(/<textarea[^>]*id="delete-confirmation"/);
    expect(review).not.toContain("Deletion recorded");
    expect(a.reviewKey).not.toBe(b.reviewKey);
    expect(await submit({ ...confirmation(), reviewKey: a.reviewKey })).toMatchObject(reviewRequired);
    await expectUntouched(firstId);

    // A related audit entry changes only the counts preserved by the SQL grant check.
    const { db } = database;
    await db.insert(schema.auditLogs).values({
      userId: owner, actorType: "user", action: "archive.review", entityType: "archive_operation",
      entityId: operationId, summary: "Synthetic review",
    });
    const current = await getPermanentDeletePreview(db, owner, operationId);
    if (!current) throw new Error("Expected a current preview");
    expect(current.preservedCounts.auditRecords).toBe(b.preview.preservedCounts.auditRecords + 1);
    expect(await submit({ ...confirmation(), reviewKey: b.reviewKey })).toMatchObject(reviewRequired);
    await expectUntouched(firstId);

    const fresh = { ...confirmation(), reviewKey: permanentDeleteReviewKey(b.id, current) };
    expect((await submit(fresh)).ok).toBe(true);
    expect(revalidatePath).toHaveBeenCalledWith(`/archive/${operationId}/delete`);
    const backup = vi.mocked(createDataSnapshot).mock.calls[0][2];
    expect(backup.sourceOperationId).toBe(operationId);
    expect(backup.note).toContain("full account backup");
    expect(backup.note).not.toContain(operationId);
    const deletedAt = await recordedPermanentDeletion(db, owner, operationId);
    expect(deletedAt).toBeInstanceOf(Date);
    const receipt = await renderPage();
    expect(receipt).toContain("Deletion recorded");
    expect(receipt).toContain(deletedAt!.toISOString());
    expect(receipt).toContain("Open Recovery");
    expect(receipt).not.toContain("delete-confirmation");
    mocks.user.mockResolvedValueOnce({ id: crypto.randomUUID() });
    await expect(renderPage()).rejects.toThrow("Preview unavailable");
    expect(await recordedPermanentDeletion(db, crypto.randomUUID(), operationId)).toBeNull();
    expect(await recordedPermanentDeletion(db, owner, "invalid")).toBeNull();
    expect(await recordedPermanentDeletion(db, owner, crypto.randomUUID())).toBeNull();
    expect((await submit(fresh)).ok).toBe(false);
    expect(createDataSnapshot).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenCalledOnce();
    expect(await db.select().from(schema.dataSnapshots)).toMatchObject([
      { userId: owner, reason: "pre_permanent_delete", sourceOperationId: operationId, status: "verified" },
    ]);
    expect(await db.select({ id: schema.healthActivities.id }).from(schema.healthActivities))
      .toEqual([{ id: secondId }]);
    expect(cookies.get(PERMANENT_DELETE_COOKIE)).toBe("");
  });

  it("recovers the same receipt after a committed deletion loses its reply and refuses replay", async () => {
    const { db } = database;
    const { reviewKey } = await approve();
    const request = { ...confirmation(), reviewKey };
    const grantCookie = cookies.get(PERMANENT_DELETE_COOKIE);
    if (!grantCookie) throw new Error("Missing synthetic grant");

    // The real delete and backup commit before the action refreshes the page.
    vi.mocked(revalidatePath).mockImplementationOnce(() => {
      throw new Error("Interrupted response after commit");
    });
    await expect(submit(request)).rejects.toThrow("Interrupted response after commit");
    // The browser never received the response clearing its old cookie.
    cookies.set(PERMANENT_DELETE_COOKIE, grantCookie);
    const deletedAt = await recordedPermanentDeletion(db, owner, operationId);
    if (!deletedAt) throw new Error("Expected a recorded deletion");
    for (const receipt of [await renderPage(), await renderPage()]) {
      expect(receipt).toContain("Deletion recorded");
      expect(receipt).toContain(deletedAt.toISOString());
      expect(receipt).toContain('href="/archive"');
      expect(receipt).toContain('href="/recovery"');
      expect(receipt).not.toContain("delete-confirmation");
    }
    await expect(submit(request)).resolves.toMatchObject(reviewRequired);
    expect(createDataSnapshot).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenCalledOnce();
    expect(await db.select({ status: schema.dataSnapshots.status }).from(schema.dataSnapshots)
      .where(eq(schema.dataSnapshots.sourceOperationId, operationId))).toEqual([{ status: "verified" }]);
    expect(await db.select({ id: schema.healthActivities.id }).from(schema.healthActivities))
      .toEqual([{ id: secondId }]);
  });

  it("refuses an equal-count member replacement, including a preview read just before a new approval", async () => {
    const a = await approve();
    const { db } = database;
    // Simulate changed membership with the same operation, owner, summary and counts.
    await db.transaction(async (tx) => {
      await tx.update(schema.healthActivities).set({ archivedAt: null, archiveOperationId: null })
        .where(eq(schema.healthActivities.id, firstId));
      await tx.update(schema.healthActivities).set({ archivedAt: new Date(), archiveOperationId: operationId })
        .where(eq(schema.healthActivities.id, secondId));
      await tx.update(schema.archiveOperationRecords).set({ entityId: secondId })
        .where(eq(schema.archiveOperationRecords.operationId, operationId));
    });
    const b = await approve();
    expect(a.preview).toEqual({ ...b.preview, scopeDigest: expect.any(String) });
    expect(a.preview).not.toEqual(b.preview);
    for (const reviewKey of [a.reviewKey, permanentDeleteReviewKey(b.id, a.preview)]) {
      expect(await submit({ ...confirmation(), reviewKey })).toMatchObject(reviewRequired);
      await expectUntouched(secondId);
    }
  });
});
