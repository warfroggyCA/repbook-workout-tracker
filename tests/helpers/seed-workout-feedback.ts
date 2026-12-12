import { eq, sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import {
  cableMachineProfiles, cableStackSteps, equipmentItems, exercises, plateInventory,
  plateLoadedMachineProfiles, userProfiles, users, workoutTemplates,
} from "@/db/schema";
import { activateProgramAtomically } from "@/services/program-activation";
import { startWorkoutSession } from "@/services/session-lifecycle";

async function main() {
  if (process.env.E2E_DEV_LOGIN !== "1" || !process.env.PGLITE_DIR || process.env.DATABASE_URL) {
    throw new Error("Workout feedback fixtures require a disposable local database.");
  }
  const db = await getDb();
  const owner = await db.query.users.findFirst({ where: eq(users.email, "owner@example.com") });
  if (!owner) throw new Error("Missing synthetic fixture.");
  await seedPulleyWorkout(db, owner, false);

  const [second] = await db.insert(users).values({
    email: "second.e2e@example.com", name: "Equipment choice",
  }).returning({ id: users.id });
  await db.insert(userProfiles).values({
    userId: second.id, ageRange: "30-39", experience: "intermediate", goals: ["strength"],
    sessionLengthMin: 45, weeklyFrequency: 3, unit: "lb", timezone: "America/Toronto",
    setupCompletedAt: new Date(),
  });
  await seedPulleyWorkout(db, second, true);
  await (db as { $client?: { close?: () => Promise<void> } }).$client?.close?.();
}

async function seedPulleyWorkout(db: Db, owner: { id: string }, withChoice: boolean) {
  const [machine] = await db.insert(equipmentItems).values({
    userId: owner.id, type: "machine", label: "Shared plate pulley", attrs: { cablePulley: true }, available: true,
  }).returning();
  await db.insert(plateLoadedMachineProfiles).values({
    userId: owner.id, equipmentItemId: machine.id, geometryCertainty: "known",
    startingResistance: null, startingResistanceUnit: "lb", loadingPointCount: 2,
    balancingRule: "identical_each_point", targetEntryMeaning: "added_plates",
  });
  // Existing generic cable stations must not make automatic selection ambiguous.
  await db.execute(sql`UPDATE equipment_items SET available = false WHERE user_id = ${owner.id} AND type = 'cable'`);
  if (withChoice) {
    await db.insert(plateInventory).values({ userId: owner.id, denomination: 10, unit: "lb", quantity: 10 });
    const [tower] = await db.insert(equipmentItems).values({
      userId: owner.id, type: "cable", label: "Dual stack", attrs: {}, available: true,
    }).returning({ id: equipmentItems.id });
    const [profile] = await db.insert(cableMachineProfiles).values({
      userId: owner.id, equipmentItemId: tower.id, geometryCertainty: "known", stackCount: 2,
      topology: "independent_per_stack", displayedUnit: "lb", ratioStatus: "unknown",
    }).returning({ id: cableMachineProfiles.id });
    await db.insert(cableStackSteps).values([1, 2].flatMap((stackIndex) =>
      [25, 50, 75, 100].map((displayedLoad, stepIndex) => ({
        userId: owner.id, cableProfileId: profile.id, stackIndex, stepIndex, displayedLoad,
      })),
    ));
  }
  const targets = withChoice ? ["Wide-Grip Lat Pulldown"] : ["Wide-Grip Lat Pulldown", "Cable Leg Curl"];
  const movements = await Promise.all(targets.map((name) => db.query.exercises.findFirst({ where: eq(exercises.name, name) })));
  if (movements.some((item) => !item)) throw new Error("Missing cable exercise.");
  const activation = await activateProgramAtomically(db, {
    userId: owner.id, loadUnit: "lb", programName: "Shared pulley workout",
    changeSummary: "Synthetic workflow fixture", auditAction: "program.activate", auditSummary: "Synthetic workflow fixture",
    days: [{ name: "Pulley practice", exercises: movements.map((item, index) => ({
      exerciseId: item!.id, sets: 3, repMin: 8, repMax: 12, targetLoad: index === 0 ? 100 : 50, targetLoadUnit: "lb",
      restSec: 90, supersetKey: null, notes: null,
      setNotes: ["Keep each repetition smooth.", "Pause briefly at the top."],
      warmupSets: withChoice ? [] : [{ label: "Easy preparation", reps: 8, load: 20, loadUnit: "lb", loadPercent: null, loadText: null, notes: null }],
    })) }],
  });
  if (!activation.ok) throw new Error(activation.reason);
  const template = await db.query.workoutTemplates.findFirst({ where: eq(workoutTemplates.programVersionId, activation.programVersionId) });
  if (!template) throw new Error("Missing activated template.");
  await startWorkoutSession(db, owner.id, template.id, 45, { includeWarmups: true });
}
main().catch((error) => { console.error(error); process.exit(1); });
