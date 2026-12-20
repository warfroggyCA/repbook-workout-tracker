import { logWorkoutSet } from "./log-workout-set";
import { seedReviewedLoadComparison } from "./seed-reviewed-load-comparison";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { completedSets, sessionExercises, workoutSessions, equipmentItems, exercises, plateInventory, plateLoadedMachineProfiles, users, userProfiles, workoutTemplates } from "@/db/schema";
import { createSuggestedDayIntent, createSuggestedSlotIntent } from "@/lib/program-document";
import { activateProgramAtomically } from "@/services/program-activation";
import { startWorkoutSession } from "@/services/session-lifecycle";

async function main() {
  if (process.env.E2E_DEV_LOGIN !== "1" || !process.env.PGLITE_DIR || process.env.DATABASE_URL) {
    throw new Error("Workout rehearsal requires a disposable local database.");
  }
  const db = await getDb();
  const [owner] = await db.insert(users).values({
    email: "owner@example.com", name: "Workout rehearsal",
  }).returning({ id: users.id });
  await db.insert(userProfiles).values({
    userId: owner.id, ageRange: "30-39", experience: "intermediate", goals: ["strength"],
    sessionLengthMin: 45, weeklyFrequency: 3, unit: "lb", timezone: "America/Toronto",
    setupCompletedAt: new Date(),
  });
  await seedReviewedLoadComparison(db, owner.id, { exerciseName: "Training bar squat" });
  // Include enough matched pairs for the plan and the edited loads before
  // Start captures the machine setup. Keep the earlier comparison intact.
  await db.insert(plateInventory).values([
    { userId: owner.id, denomination: 45, unit: "lb", quantity: 2 },
    { userId: owner.id, denomination: 10, unit: "lb", quantity: 4 },
    { userId: owner.id, denomination: 5, unit: "lb", quantity: 2 },
  ]);
  const [machine] = await db.insert(equipmentItems).values({
    userId: owner.id, type: "machine", label: "Cable station", attrs: { cablePulley: true }, available: true,
  }).returning({ id: equipmentItems.id });
  await db.insert(plateLoadedMachineProfiles).values({
    userId: owner.id, equipmentItemId: machine.id, geometryCertainty: "known",
    startingResistance: null, startingResistanceUnit: "lb", loadingPointCount: 2,
    balancingRule: "identical_each_point", targetEntryMeaning: "added_plates",
  });
  await db.insert(equipmentItems).values([
    {
      userId: owner.id, type: "dumbbell", label: "Adjustable dumbbells", available: true,
      attrs: { minWeight: 5, maxWeight: 35, adjustable: true, pair: true, increments: [5, 10, 15, 20, 25, 30, 35] },
    },
  ]);
  const targets = ["Wide-Grip Lat Pulldown", "Dumbbell Curl", "Dumbbell Lateral Raise"];
  const library = await db.select({ id: exercises.id, name: exercises.name })
    .from(exercises).where(inArray(exercises.name, targets));
  const slots = targets.map((name, index) => {
    const exercise = library.find((row) => row.name === name);
    if (!exercise) throw new Error("Missing rehearsal exercise.");
    return {
      lineageId: randomUUID(), exerciseId: exercise.id, sets: 3, repMin: 8, repMax: 12,
      targetLoad: index === 0 ? 100 : null, targetLoadUnit: index === 0 ? "lb" as const : null,
      restSec: index === 0 ? 60 : 45, supersetKey: null, notes: null,
      warmupSets: index !== 2 ? [] : [{
        label: "Easy preparation", reps: 8, load: 5, loadUnit: "lb" as const,
        loadPercent: null, loadText: null, notes: null,
      }],
      intent: createSuggestedSlotIntent(3, index === 2 ? 3 : index),
    };
  });
  const activation = await activateProgramAtomically(db, {
    userId: owner.id, loadUnit: "lb", programName: "Strength practice", destination: "create_new_active",
    changeSummary: "Synthetic rehearsal", auditAction: "program.activate", auditSummary: "Synthetic rehearsal",
    structuredIntentReviewed: true,
    days: [{
      name: "Upper body", lineageId: randomUUID(), warmupItems: [], exercises: slots,
      intent: { ...createSuggestedDayIntent(slots), minimumUsefulDurationMinutes: 5 },
    }],
  });
  if (!activation.ok) throw new Error(activation.reason);
  const template = await db.query.workoutTemplates.findFirst({
    where: eq(workoutTemplates.programVersionId, activation.programVersionId),
  });
  if (!template) throw new Error("Missing activated template.");
  // One known per-implement entry and one older entry without a convention.
  const then = new Date(Date.now() - 7 * 86_400_000);
  const previous = await startWorkoutSession(db, owner.id, template.id, 45, { now: () => then });
  const prior = await db.select().from(sessionExercises)
    .where(eq(sessionExercises.sessionId, previous.sessionId)).orderBy(sessionExercises.orderIdx);
  const saved = await logWorkoutSet(db, owner.id, {
    sessionExerciseId: prior[1].id, setNo: 1, weight: 20, weightUnit: "lb", reps: 7, clientKey: randomUUID(),
  }, { now: () => new Date(then.getTime() + 60_000) });
  if (saved.outcome !== "saved") throw new Error("Could not seed the practice set.");
  await db.insert(completedSets).values({
    sessionExerciseId: prior[2].id, setNo: 1, weight: 10, weightUnit: "lb", reps: 8, metricType: "weight_reps",
  });
  await db.update(workoutSessions).set({ status: "completed", finishedAt: new Date(then.getTime() + 1_800_000) })
    .where(eq(workoutSessions.id, previous.sessionId));
  await startWorkoutSession(db, owner.id, template.id, 45, { includeWarmups: true });
  await (db as { $client?: { close?: () => Promise<void> } }).$client?.close?.();
}

main().catch((error) => { console.error(error); process.exit(1); });
