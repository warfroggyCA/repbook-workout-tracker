import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import { saveInventoryWithVersions, setupRoutineReviewDigest } from "@/services/setup-persistence";
import { activateSetupProgram, saveCoachingPrefs, saveProfileStep } from "@/app/actions/setup";

const mocks = vi.hoisted(() => ({
  user: vi.fn(), db: vi.fn(), protect: vi.fn(),
}));
vi.mock("@/lib/user", () => ({ getCurrentUser: mocks.user }));
vi.mock("@/db", () => ({ getDb: mocks.db }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/services/snapshots", () => ({ createAutomaticSafetySnapshot: mocks.protect }));

function database(client: PGlite) {
  return drizzle(client, { schema });
}

describe("first-time activation through the authenticated action", () => {
  let client: PGlite;
  let db: ReturnType<typeof database>;
  let profile: typeof schema.userProfiles.$inferSelect;
  let digest: string;
  beforeEach(async () => {
    vi.clearAllMocks();
    client = new PGlite();
    db = database(client);
    await migrate(db, { migrationsFolder: "./src/db/migrations" });
    const [owner] = await db.insert(schema.users).values({ email: "activation@example.com" }).returning();
    const [exercise] = await db.insert(schema.exercises).values({
      name: "Synthetic squat", movementPattern: "squat", loadType: "barbell",
      primaryMuscles: ["quadriceps"],
    }).returning();
    const routineDraft = { days: [{ name: "Day A", exercises: [{
      exerciseId: exercise.id, name: exercise.name, sets: 3, repMin: 5, repMax: 8,
      targetLoad: 92.5, targetLoadUnit: "lb" as const, restSec: 120,
      supersetGroup: null, notes: null, warmup: null, setNotes: [],
    }] }] };
    [profile] = await db.insert(schema.userProfiles).values({
      userId: owner.id, unit: "kg", setupState: { completedSteps: ["routine"], routineDraft },
    }).returning();
    digest = setupRoutineReviewDigest(owner.id, routineDraft);
    mocks.user.mockResolvedValue({ ...owner, profile });
    mocks.db.mockResolvedValue(db);
    mocks.protect.mockResolvedValue({ ok: true });
  }, 30_000);
  afterEach(async () => { await client.close(); });

  it("activates in the reviewed unit and fences stale onboarding tabs", async () => {
    expect(await activateSetupProgram(digest)).toEqual({ ok: true });
    expect(await db.query.exercisePrescriptions.findMany()).toEqual([
      expect.objectContaining({ targetLoad: 92.5, targetLoadUnit: "lb" }),
    ]);
    const before = await db.query.userProfiles.findFirst();
    expect(before?.setupCompletedAt).toBeTruthy();
    expect(await saveProfileStep({
      ageRange: "40-49", experience: "intermediate", goals: ["strength"],
      sessionLengthMin: 35, weeklyFrequency: 3, unit: "lb",
    })).toMatchObject({ ok: false });
    expect(await saveCoachingPrefs(profile.coachingPrefs)).toMatchObject({ ok: false });
    expect(await saveInventoryWithVersions(db, profile.userId, [])).toMatchObject({ ok: false });
    expect(await db.query.userProfiles.findFirst()).toEqual(before);
  });

  it("rejects a different review before taking a snapshot and rechecks after protection", async () => {
    const changed = { days: [{ ...profile.setupState.routineDraft!.days[0], name: "Revised day" }] };
    for (const stale of [
      "", setupRoutineReviewDigest(profile.userId, changed),
      setupRoutineReviewDigest(crypto.randomUUID(), profile.setupState.routineDraft),
    ]) {
      expect(await activateSetupProgram(stale)).toMatchObject({ ok: false });
    }
    expect(mocks.protect).not.toHaveBeenCalled();
    mocks.protect.mockImplementationOnce(async () => {
      await db.update(schema.userProfiles)
        .set({ setupState: { completedSteps: ["routine"], routineDraft: changed } })
        .where(eq(schema.userProfiles.id, profile.id));
      return { ok: true };
    });
    expect(await activateSetupProgram(digest)).toMatchObject({ ok: false });
    expect(mocks.protect).toHaveBeenCalledOnce();
    expect(await db.query.programs.findMany()).toEqual([]);
    expect(await saveCoachingPrefs(profile.coachingPrefs)).toMatchObject({ ok: true });
    expect((await db.query.userProfiles.findFirst())?.setupState).toEqual({
      completedSteps: ["routine", "coaching"], routineDraft: changed,
    });
  });
});
