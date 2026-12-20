import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { PgliteDatabase } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import {
  exerciseFamilies,
  exercises,
  exerciseEquipmentRequirements,
  aiParsingEvents,
  importEvents,
  programVersions,
  userProfiles,
  users,
  workoutSessions,
  workoutTemplates,
} from "@/db/schema";
import {
  CANONICAL_ROUTINE_PARSER_VERSION,
  parseCanonicalRoutineText,
} from "@/ai/tasks/routine-parse/deterministic";
import { AIUnavailableError } from "@/ai/provider";
import { resolveRoutinePublication } from "@/components/import/routine-import-requests";
import type { RepSpec } from "@/ai/tasks/routine-parse/schema";
import {
  createSuggestedDayIntent,
  createSuggestedSlotIntent,
} from "@/lib/program-document";
import { buildRoutineImportStagePayload } from "@/services/routine-import";
import { activateProgramAtomically } from "@/services/program-activation";

const mocked = vi.hoisted(() => ({
  db: null as unknown,
  generate: vi.fn(),
  user: null as unknown,
  createSafetySnapshot: vi.fn(async () => ({
    ok: true as const,
    snapshotId: "10000000-0000-4000-8000-000000000099",
  })),
}));

vi.mock("@/services/ai-control", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/services/ai-control")>(),
  runControlledStructuredGeneration: mocked.generate,
}));
vi.mock("@/db", () => ({ getDb: async () => mocked.db }));
vi.mock("@/lib/user", () => ({ getCurrentUser: async () => mocked.user }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/services/snapshots", () => ({
  createAutomaticSafetySnapshot: mocked.createSafetySnapshot,
}));

import {
  checkImportPublication,
  confirmImport,
  discardImport,
  parseRoutineText,
  type ConfirmImportInput,
} from "@/app/actions/import";

describe("reviewed Program import confirmation", () => {
  let client: PGlite;
  let db: PgliteDatabase<typeof schema>;
  let userId: string;
  let exerciseId: string;

  beforeEach(async () => {
    delete process.env.PROGRAM_TEXT_IMPORT_ENABLED;
    client = new PGlite();
    db = drizzle(client, { schema });
    mocked.db = db;
    await migrate(db, { migrationsFolder: "./src/db/migrations" });
    [{ id: userId }] = await db
      .insert(users)
      .values({ email: `routine-confirm-${crypto.randomUUID()}@example.com` })
      .returning({ id: users.id });
    await db.insert(userProfiles).values({ userId, unit: "lb" });
    mocked.user = { id: userId, profile: { unit: "lb" } };
    mocked.generate.mockReset().mockRejectedValue(new AIUnavailableError());
    mocked.createSafetySnapshot.mockClear();
    mocked.createSafetySnapshot.mockResolvedValue({
      ok: true,
      snapshotId: "10000000-0000-4000-8000-000000000099",
    });
    [{ id: exerciseId }] = await db
      .insert(exercises)
      .values({
        name: "Barbell Bench Press",
        movementPattern: "horizontal_push",
        primaryMuscles: ["chest"],
        loadType: "barbell",
      })
      .returning({ id: exercises.id });
  }, 30_000);

  afterEach(async () => {
    vi.unstubAllEnvs();
    delete process.env.PROGRAM_TEXT_IMPORT_ENABLED;
    await client.close();
  });

  async function stageReview(
    baseProgramVersionId: string | null = null,
    aiEventIds: { routineParse: string | null; exerciseMap: string | null } = {
      routineParse: null,
      exerciseMap: null,
    },
    reps: RepSpec | null = null,
    parserVersion = CANONICAL_ROUTINE_PARSER_VERSION,
    rawPayload = "synthetic private paste",
    duplicateExercise = false,
  ) {
    const envelope = parseCanonicalRoutineText(`Program: Reviewed import
Day 1 — Strength
Warm-up: Easy bike | load=5 minutes
Bench Press 3x8 @ 60 kg, rest 2 min
${duplicateExercise ? "Bench Press 3x8 @ 60 kg, rest 2 min\n" : ""}\
Ramp-up: Empty bar | reps=10`)!;
    if (reps) envelope.data.days[0]!.exercises[0]!.reps = reps;
    const stage = buildRoutineImportStagePayload({
      schemaVersion: "routine-import-stage/1",
      envelope,
      mappings: [{
        rawName: "Bench Press",
        exerciseId,
        exerciseName: "Barbell Bench Press",
        matchType: "alias",
        candidates: [{ id: exerciseId, name: "Barbell Bench Press" }],
      }],
      parserVersion,
      aiEventIds,
      baseProgramVersionId,
    });
    const [event] = await db
      .insert(importEvents)
      .values({
        userId,
        source: "paste",
        rawPayload,
        parsedPayload: stage,
        status: "parsed",
      })
      .returning({ id: importEvents.id });
    const day = envelope.data.days[0]!;
    const row = day.exercises[0]!;
    const slotIntent = {
      ...createSuggestedSlotIntent(3, 0),
      idealDose: { unit: "sets" as const, value: 3 },
      substitutionPolicy: "no_substitution" as const,
      omissionPolicy: "never" as const,
      calibrationEligible: false,
    };
    const dayIntent = {
      ...createSuggestedDayIntent(day.exercises.map((exercise) => ({
        lineageId: exercise.lineageId,
        sets: 3,
        restSec: 120,
      }))),
      orderingPolicy: "preserve" as const,
      pairingPolicy: "preserve" as const,
    };
    const input: ConfirmImportInput = {
      schemaVersion: "program-input-review/1",
      importEventId: event.id,
      stageDigest: stage.stageDigest,
      baseProgramVersionId,
      equipmentFitReviewed: true,
      programName: "Reviewed import",
      days: [{
        lineageId: day.lineageId,
        name: day.name,
        warmupItems: day.warmupItems,
        intent: dayIntent,
        exercises: day.exercises.map((exercise) => ({
          lineageId: exercise.lineageId,
          exerciseId,
          sets: 3,
          repMin: 8,
          repMax: 8,
          load: 60,
          loadUnit: "kg" as const,
          restSec: 120,
          supersetKey: null,
          notes: null,
          intent: slotIntent,
        })),
      }],
    };
    return { input, eventId: event.id, day, row };
  }

  it("fails closed before staging or publication when Program text import is disabled", async () => {
    process.env.PROGRAM_TEXT_IMPORT_ENABLED = "false";
    await expect(
      parseRoutineText({
        text: "Program: Disabled import\nDay 1 — Strength\nBench Press 3x8",
        clientImportId: crypto.randomUUID(),
      }),
    ).resolves.toEqual({
      ok: false,
      reason:
        "Routine text imports are temporarily unavailable. Your existing Programs and workouts are unchanged.",
    });
    expect(await db.query.importEvents.findMany()).toHaveLength(0);

    const staged = await stageReview();
    await expect(confirmImport(staged.input)).resolves.toEqual({
      ok: false,
      reason:
        "Routine text imports are temporarily unavailable. Your staged review is preserved and no Program was changed.",
    });
    expect(await db.query.programVersions.findMany()).toHaveLength(0);
    expect(mocked.createSafetySnapshot).not.toHaveBeenCalled();
    await expect(
      db.query.importEvents.findFirst({
        where: eq(importEvents.id, staged.eventId),
      }),
    ).resolves.toMatchObject({ status: "parsed" });
  });

  it("returns an exact prior publication when the switch is disabled before retry", async () => {
    const staged = await stageReview();
    const published = await confirmImport(staged.input);
    expect(published.ok).toBe(true);

    process.env.PROGRAM_TEXT_IMPORT_ENABLED = "false";
    await expect(confirmImport(staged.input)).resolves.toEqual(published);
    expect(await db.query.programVersions.findMany()).toHaveLength(1);
    expect(mocked.createSafetySnapshot).toHaveBeenCalledTimes(1);
  });

  it("checks a lost acknowledgment without publishing twice or disclosing other receipts", async () => {
    const staged = await stageReview();
    const reviewed = {
      ...staged.input,
      destination: "create_new_active" as const,
      programName: "  Synthetic review  ",
    };
    await expect(checkImportPublication(reviewed)).resolves.toEqual({ ok: false });
    expect(mocked.createSafetySnapshot).not.toHaveBeenCalled();
    const lostAcknowledgment = vi.fn(async (input: ConfirmImportInput) => {
      const result = await confirmImport(input);
      if (!result.ok) return result;
      throw new Error("Response lost after commit");
    });
    const result = await resolveRoutinePublication(
      reviewed, "publish", lostAcknowledgment, checkImportPublication,
    );
    expect(result.ok).toBe(true);
    expect(lostAcknowledgment).toHaveBeenCalledTimes(1);
    await expect(confirmImport(reviewed)).resolves.toEqual(result);
    process.env.PROGRAM_TEXT_IMPORT_ENABLED = "false";
    await expect(checkImportPublication({
      ...reviewed, programName: reviewed.programName.trim(),
    })).resolves.toEqual(result);
    for (const altered of [
      { programName: "Another review" },
      { destination: "replace_active" as const },
      { stageDigest: "a".repeat(64) },
      { days: [] },
    ]) {
      await expect(checkImportPublication({ ...reviewed, ...altered })).resolves.toEqual({ ok: false });
    }
    mocked.user = { id: crypto.randomUUID(), profile: { unit: "lb" } };
    await expect(checkImportPublication(reviewed)).resolves.toEqual({ ok: false });
    mocked.user = { id: userId, profile: { unit: "lb" } };
    await db.update(importEvents).set({ resultProgramVersionId: crypto.randomUUID() })
      .where(eq(importEvents.id, staged.eventId));
    await expect(checkImportPublication(reviewed)).resolves.toEqual({ ok: false });
    expect(await db.query.programs.findMany()).toHaveLength(1);
    expect(await db.query.programVersions.findMany()).toHaveLength(1);
    expect(mocked.createSafetySnapshot).toHaveBeenCalledTimes(1);
    expect(mocked.generate).not.toHaveBeenCalled();
  }, 30_000);

  it("never confirms or discards another import source through routine actions", async () => {
    const staged = await stageReview();
    await db.update(importEvents).set({ source: "csv" }).where(eq(importEvents.id, staged.eventId));
    await expect(confirmImport(staged.input)).resolves.toMatchObject({ ok: false });
    await expect(discardImport(staged.eventId)).resolves.toEqual({ ok: false });
    expect(await db.query.importEvents.findFirst()).toMatchObject({ status: "parsed" });
    expect(mocked.createSafetySnapshot).not.toHaveBeenCalled();
  });

  it("can publish the reviewed routines as a separate named Program", async () => {
    const existing = await activateProgramAtomically(db, {
      userId,
      loadUnit: "lb",
      programName: "Hevy",
      days: [{
        name: "Hevy A",
        exercises: [{
          exerciseId,
          sets: 3,
          repMin: 8,
          repMax: 8,
          targetLoad: 60,
          targetLoadUnit: "lb",
          restSec: 120,
          supersetKey: null,
          notes: null,
        }],
      }],
      changeSummary: "Create existing Program",
      auditAction: "program.activate",
      auditSummary: "Create existing Program",
      expectedCurrentProgramVersionId: null,
    });
    if (!existing.ok) throw new Error(existing.reason);
    const staged = await stageReview(existing.programVersionId);
    const [activeSession] = await db.insert(workoutSessions).values({
      userId,
      templateName: "Hevy A",
      timezone: "UTC",
      localDate: "2026-08-14",
      startedAt: new Date("2026-08-14T12:00:00.000Z"),
    }).returning({ id: workoutSessions.id });
    await expect(confirmImport({
      ...staged.input,
      destination: "create_new_active",
      programName: "Transformation",
    })).resolves.toEqual({
      ok: false,
      reason: "Finish or discard the active workout before adding a new active Program.",
    });
    await db.update(workoutSessions).set({
      status: "abandoned",
      finishedAt: new Date("2026-08-14T12:30:00.000Z"),
    }).where(eq(workoutSessions.id, activeSession.id));
    const published = await confirmImport({
      ...staged.input,
      destination: "create_new_active",
      programName: "Transformation",
    });
    expect(published.ok).toBe(true);

    const saved = await db.query.programs.findMany();
    expect(saved).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: existing.programId,
        name: "Hevy",
        status: "inactive",
        currentVersionId: existing.programVersionId,
      }),
      expect.objectContaining({
        name: "Transformation",
        status: "active",
      }),
    ]));
    expect(saved).toHaveLength(2);
    expect(await db.query.importEvents.findFirst({
      where: eq(importEvents.id, staged.eventId),
    })).toMatchObject({
      status: "confirmed",
      confirmedPayload: expect.objectContaining({
        destination: "create_new_active",
      }),
    });
  });

  it("requires an explicit AI choice for both free text and ambiguous exercise matching", async () => {
    vi.stubEnv("OPENAI_API_KEY", "synthetic-test-key");
    const freeForm = { text: "Please plan one day of presses", clientImportId: crypto.randomUUID() };
    await expect(parseRoutineText(freeForm)).resolves.toMatchObject({
      ok: false, reason: expect.stringContaining("Nothing was sent to AI"),
    });
    await expect(parseRoutineText({
      ...freeForm, allowAI: "true" as unknown as true,
    })).resolves.toMatchObject({ ok: false });
    expect(await db.query.importEvents.findMany()).toHaveLength(0);
    const text = "Program: Synthetic example\nDay 1 — Press\nBarbell Incline Press 3x8, rest 90 sec";
    const manual = await parseRoutineText({ text, clientImportId: crypto.randomUUID() });
    expect(manual).toMatchObject({ ok: true, mappings: [{ matchType: "none", exerciseId: null }] });
    expect(mocked.generate).not.toHaveBeenCalled();

    // With consent a failed provider match still permits a manual pick.
    const assisted = await parseRoutineText({ text, clientImportId: crypto.randomUUID(), allowAI: true });
    expect(assisted).toMatchObject({ ok: true, mappings: [{ matchType: "none", exerciseId: null }] });
    expect(mocked.generate).toHaveBeenCalledTimes(1);
    expect(mocked.generate).toHaveBeenCalledWith(db, userId, expect.objectContaining({
      task: "exercise_map",
      input: JSON.stringify([{
        rawName: "Barbell Incline Press",
        candidates: [{ exerciseId, name: "Barbell Bench Press" }],
      }]),
    }));
    expect(await db.query.aiParsingEvents.findMany()).toHaveLength(0);
    expect(await db.query.programs.findMany()).toHaveLength(0);
  });

  it("lets the owner retry manually after a disconnected provider and redacts a failed attempt", async () => {
    const request = {
      text: "Synthetic routine in free text", clientImportId: crypto.randomUUID(), allowAI: true as const,
    };
    await expect(parseRoutineText(request)).resolves.toMatchObject({
      ok: false, reason: expect.stringContaining("AI import is unavailable"),
    });
    expect(mocked.generate).not.toHaveBeenCalled();
    expect(await db.query.importEvents.findMany()).toHaveLength(0);
    vi.stubEnv("OPENAI_API_KEY", "synthetic-test-key");
    await expect(parseRoutineText(request)).resolves.toMatchObject({
      ok: false, discarded: true, reason: expect.stringContaining("example format without AI"),
    });
    expect(mocked.generate).toHaveBeenCalledWith(db, userId, expect.objectContaining({
      task: "routine_parse", input: request.text,
    }));
    expect(await db.query.importEvents.findFirst()).toMatchObject({
      id: request.clientImportId, status: "discarded", rawPayload: "", parsedPayload: null,
    });
    await expect(parseRoutineText({
      clientImportId: crypto.randomUUID(),
      text: "Program: Manual\nDay 1 — Strength\nBarbell Bench Press 3x8, rest 90 sec",
    })).resolves.toMatchObject({ ok: true });
    expect(mocked.generate).toHaveBeenCalledTimes(1);
    expect(await db.query.programVersions.findMany()).toHaveLength(0);
  });

  it("rejects malformed and oversized paste input without durable staging", async () => {
    await expect(parseRoutineText({
      text: "x".repeat(20_001),
      clientImportId: crypto.randomUUID(),
    })).resolves.toEqual({
      ok: false,
      reason: "Routine text must be 20,000 characters or fewer.",
    });
    const malformed = await parseRoutineText({
      text: "Program: Malformed\nDay 1 — Test\nThis prescription cannot be placed",
      clientImportId: crypto.randomUUID(),
    });
    expect(malformed).toMatchObject({ ok: false });
    expect(await db.query.importEvents.findMany()).toHaveLength(0);
  });

  it("rejects detached canonical exercise notes before an available AI fallback", async () => {
    const previousOpenAIKey = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = "synthetic-test-key";
    try {
      await expect(
        parseRoutineText({
          allowAI: true,
          text: `Program: Detached notes
Day 1 — Strength
Main workout:
Barbell Bench Press 3x8, rest 2 min
Use a 3x5 card to track the session.
Exercise notes: This must not be attached by an AI fallback.`,
          clientImportId: crypto.randomUUID(),
        }),
      ).resolves.toEqual({
        ok: false,
        reason:
          "An Exercise notes line is blank, duplicated, too long, or separated from its exercise. Fix that line and parse again. Your current Program was not changed.",
      });
    } finally {
      if (previousOpenAIKey === undefined) {
        delete process.env.OPENAI_API_KEY;
      } else {
        process.env.OPENAI_API_KEY = previousOpenAIKey;
      }
    }

    expect(await db.query.importEvents.findMany()).toHaveLength(0);
    expect(await db.query.aiParsingEvents.findMany()).toHaveLength(0);
  });

  it("rejects an empty canonical exercise notes heading before an available AI fallback", async () => {
    const previousOpenAIKey = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = "synthetic-test-key";
    try {
      await expect(
        parseRoutineText({
          allowAI: true,
          text: `Program: Empty notes
Day 1 — Strength
Main workout:
Barbell Bench Press 3x8, rest 2 min
Exercise notes:   `,
          clientImportId: crypto.randomUUID(),
        }),
      ).resolves.toEqual({
        ok: false,
        reason:
          "An Exercise notes line is blank, duplicated, too long, or separated from its exercise. Fix that line and parse again. Your current Program was not changed.",
      });
    } finally {
      if (previousOpenAIKey === undefined) {
        delete process.env.OPENAI_API_KEY;
      } else {
        process.env.OPENAI_API_KEY = previousOpenAIKey;
      }
    }

    expect(await db.query.importEvents.findMany()).toHaveLength(0);
    expect(await db.query.aiParsingEvents.findMany()).toHaveLength(0);
  });

  it("stages a deterministic paste once and resumes the same review on retry", async () => {
    const clientImportId = crypto.randomUUID();
    const text = `Program: Retry-safe import
Day 1 — Strength
Warm-up: Easy bike | load=5 minutes
Barbell Bench Press 3x8 @ 60 kg, rest 2 min
Ramp-up: Empty bar | reps=10
Exercise notes: Keep the synthetic working sets controlled.`;

    const first = await parseRoutineText({ text, clientImportId });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.envelope.data.days[0]?.exercises[0]?.notes).toBe(
      "Keep the synthetic working sets controlled.",
    );
    const retry = await parseRoutineText({ text, clientImportId });
    expect(retry).toEqual(first);
    expect(await db.query.importEvents.findMany()).toHaveLength(1);
    expect(await db.query.aiParsingEvents.findMany()).toHaveLength(0);

    await expect(parseRoutineText({
      text: text.replace("Retry-safe import", "Changed retry"),
      clientImportId,
    })).resolves.toEqual({
      ok: false,
      reason:
        "Repbook could not read the routine. Paste it again to retry. Your current plan is unchanged.",
    });
    expect(await db.query.importEvents.findMany()).toHaveLength(1);
  }, 30_000);

  it("stages a deterministic review when an exercise needs a compatible catalog choice", async () => {
    const previousAnthropicKey = process.env.ANTHROPIC_API_KEY;
    const previousOpenAIKey = process.env.OPENAI_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.OPENAI_API_KEY;
    try {
      const result = await parseRoutineText({
        text: `Program: Synthetic candidate review
Day 1 — Press
Barbell Incline Press 3x8, rest 90 sec`,
        clientImportId: crypto.randomUUID(),
      });

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.mappings).toEqual([
        {
          rawName: "Barbell Incline Press",
          exerciseId: null,
          exerciseName: null,
          matchType: "none",
          candidates: [{ id: exerciseId, name: "Barbell Bench Press" }],
        },
      ]);
      expect(await db.query.importEvents.findFirst()).toMatchObject({
        status: "parsed",
      });
    } finally {
      if (previousAnthropicKey === undefined) {
        delete process.env.ANTHROPIC_API_KEY;
      } else {
        process.env.ANTHROPIC_API_KEY = previousAnthropicKey;
      }
      if (previousOpenAIKey === undefined) {
        delete process.env.OPENAI_API_KEY;
      } else {
        process.env.OPENAI_API_KEY = previousOpenAIKey;
      }
    }
  }, 30_000);

  it("keeps an unqualified material family variant unselected for owner review", async () => {
    const [family] = await db.insert(exerciseFamilies).values({
      key: `lat-pulldown-${crypto.randomUUID()}`,
      name: "Lat Pulldown",
      movementPattern: "vertical_pull",
      primaryMuscles: ["back", "biceps"],
    }).returning({ id: exerciseFamilies.id });
    const [cable, plateLoaded] = await db.insert(exercises).values([
      {
        familyId: family.id,
        name: "Lat Pulldown",
        movementPattern: "vertical_pull" as const,
        primaryMuscles: ["back", "biceps"],
        loadType: "external",
        loadSemantics: "machine_stack" as const,
        variantKey: "cable_lat_bar",
        variantAttributes: { machine: "cable", attachment: "lat_bar" },
      },
      {
        familyId: family.id,
        name: "Plate-Loaded Lat Pulldown",
        movementPattern: "vertical_pull" as const,
        primaryMuscles: ["back", "biceps"],
        loadType: "external",
        loadSemantics: "machine_stack" as const,
        variantKey: "plate_loaded_machine",
        variantAttributes: { machine: "plate_loaded" },
      },
    ]).returning({ id: exercises.id });
    await db.insert(exerciseEquipmentRequirements).values([
      { exerciseId: cable.id, equipmentType: "cable" },
      { exerciseId: plateLoaded.id, equipmentType: "machine" },
    ]);

    const previousAnthropicKey = process.env.ANTHROPIC_API_KEY;
    const previousOpenAIKey = process.env.OPENAI_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.OPENAI_API_KEY;
    try {
      const result = await parseRoutineText({
        text: `Program: Pulldown choice
Day 1 — Pull
Lat Pulldown 3x8, rest 90 sec`,
        clientImportId: crypto.randomUUID(),
      });

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.mappings).toEqual([{
        rawName: "Lat Pulldown",
        exerciseId: null,
        exerciseName: null,
        matchType: "none",
        candidates: [
          {
            id: cable.id,
            name: "Lat Pulldown",
            why: "Equipment: cable station",
          },
          {
            id: plateLoaded.id,
            name: "Plate-Loaded Lat Pulldown",
            why: "Equipment: machine",
          },
        ],
      }]);
      expect(await db.query.aiParsingEvents.findMany()).toHaveLength(0);
    } finally {
      if (previousAnthropicKey === undefined) {
        delete process.env.ANTHROPIC_API_KEY;
      } else {
        process.env.ANTHROPIC_API_KEY = previousAnthropicKey;
      }
      if (previousOpenAIKey === undefined) {
        delete process.env.OPENAI_API_KEY;
      } else {
        process.env.OPENAI_API_KEY = previousOpenAIKey;
      }
    }
  }, 30_000);

  it("binds reviewed RIR to work sets and preserves notes and preparation", async () => {
    const staged = await stageReview();
    const row = staged.input.days[0]!.exercises[0]!;
    row.notes = "Keep a steady tempo.";
    for (const invalid of [["2"], ["3-1", null, "0"], ["11", "2", null]]) {
      row.rirTargets = invalid;
      expect((await confirmImport(staged.input)).ok).toBe(false);
    }
    expect(await db.query.programVersions.findMany()).toHaveLength(0);
    row.rirTargets = ["2 - 3", null, "0"];
    const result = await confirmImport(staged.input);
    expect(result.ok).toBe(true);
    expect(await db.query.workoutTemplateExercises.findFirst()).toMatchObject({
      notes: row.notes,
      setNotes: ["RIR 2–3", null, "RIR 0"],
      warmupSets: [],
      restSec: row.restSec,
    });
    expect(await db.query.workoutTemplates.findFirst()).toMatchObject({
      warmupItems: staged.day.warmupItems,
    });
    expect(await confirmImport(staged.input)).toEqual(result);
    row.rirTargets = ["1", null, "0"];
    expect((await confirmImport(staged.input)).ok).toBe(false);
  });

  it("publishes schema-3 warm-ups and exact reviewed intent once under retry", async () => {
    const staged = await stageReview();
    const first = await confirmImport(staged.input);
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const version = await db.query.programVersions.findFirst({
      where: eq(programVersions.id, first.programVersionId),
    });
    expect(version).toMatchObject({ documentSchemaVersion: 3, versionNo: 1 });
    expect(await db.query.workoutTemplates.findFirst({
      where: eq(workoutTemplates.programVersionId, first.programVersionId),
    })).toMatchObject({
      lineageId: staged.day.lineageId,
      warmupItems: staged.day.warmupItems,
      intent: staged.input.days[0]!.intent,
    });
    expect(await db.query.workoutTemplateExercises.findFirst()).toMatchObject({
      lineageId: staged.row.lineageId,
      warmupSets: [],
      intent: staged.input.days[0]!.exercises[0]!.intent,
    });
    expect(await db.query.exercisePrescriptions.findFirst()).toMatchObject({
      targetLoad: 60,
      targetLoadUnit: "kg",
    });
    expect(await db.query.importEvents.findFirst({
      where: eq(importEvents.id, staged.eventId),
    })).toMatchObject({
      status: "confirmed",
      rawPayload: "",
      parsedPayload: null,
      confirmedPayload: expect.objectContaining({ equipmentFitReviewed: true }),
      resultProgramVersionId: first.programVersionId,
    });

    await expect(confirmImport(staged.input)).resolves.toEqual(first);
    await expect(confirmImport({
      ...staged.input,
      programName: "Different replay",
    })).resolves.toEqual({
      ok: false,
      reason: "This import was already published with different reviewed choices.",
    });
    expect(await db.query.programVersions.findMany()).toHaveLength(1);
  }, 30_000);

  it("rejects a staged review created by an older canonical parser", async () => {
    const staged = await stageReview(
      null,
      { routineParse: null, exerciseMap: null },
      null,
      "canonical-routine-text/3",
    );

    await expect(confirmImport(staged.input)).resolves.toEqual({
      ok: false,
      reason:
        "This review was created by an older Program parser. Nothing was published; discard it and parse the routine again.",
    });
    expect(await db.query.programVersions.findMany()).toHaveLength(0);
    expect(mocked.createSafetySnapshot).not.toHaveBeenCalled();
    await expect(
      db.query.importEvents.findFirst({
        where: eq(importEvents.id, staged.eventId),
      }),
    ).resolves.toMatchObject({ status: "parsed" });
  });

  it("rejects a prior AI stage with detached canonical exercise notes", async () => {
    const staged = await stageReview(
      null,
      { routineParse: null, exerciseMap: null },
      null,
      "ai-structured-output/1",
      `Program: Prior AI review
Day 1 — Strength
Main workout:
Barbell Bench Press 3x8, rest 2 min
Use a 3x5 card to track the session.
Exercise notes: This prior AI stage must not publish.`,
    );

    await expect(confirmImport(staged.input)).resolves.toEqual({
      ok: false,
      reason:
        "This review contains an Exercise notes line that cannot be attached safely. Nothing was published; discard it, fix that line, and parse the routine again.",
    });
    expect(await db.query.programVersions.findMany()).toHaveLength(0);
    expect(mocked.createSafetySnapshot).not.toHaveBeenCalled();
    await expect(
      db.query.importEvents.findFirst({
        where: eq(importEvents.id, staged.eventId),
      }),
    ).resolves.toMatchObject({ status: "parsed" });
  });

  it("rejects a prior AI stage with an empty canonical exercise notes heading", async () => {
    const staged = await stageReview(
      null,
      { routineParse: null, exerciseMap: null },
      null,
      "ai-structured-output/1",
      `Program: Prior empty-notes AI review
Day 1 — Strength
Main workout:
Barbell Bench Press 3x8, rest 2 min
Exercise notes:   `,
    );

    await expect(confirmImport(staged.input)).resolves.toEqual({
      ok: false,
      reason:
        "This review contains an Exercise notes line that cannot be attached safely. Nothing was published; discard it, fix that line, and parse the routine again.",
    });
    expect(await db.query.programVersions.findMany()).toHaveLength(0);
    expect(mocked.createSafetySnapshot).not.toHaveBeenCalled();
    await expect(
      db.query.importEvents.findFirst({
        where: eq(importEvents.id, staged.eventId),
      }),
    ).resolves.toMatchObject({ status: "parsed" });
  });

  it("requires a durable exact-equipment-fit attestation", async () => {
    const staged = await stageReview();
    const result = await confirmImport({
      ...staged.input,
      equipmentFitReviewed: false,
    } as unknown as ConfirmImportInput);

    expect(result).toMatchObject({ ok: false });
    expect(await db.query.programVersions.findMany()).toHaveLength(0);
    expect(await db.query.importEvents.findFirst({
      where: eq(importEvents.id, staged.eventId),
    })).toMatchObject({ status: "parsed" });
  }, 30_000);

  it("rejects forged staged identities and one-member pairing groups", async () => {
    const forged = await stageReview();
    await expect(confirmImport({
      ...forged.input,
      days: [{
        ...forged.input.days[0]!,
        lineageId: crypto.randomUUID(),
      }],
    })).resolves.toEqual({
      ok: false,
      reason:
        "This review no longer matches the staged days and exercises. Nothing was published; discard it and parse again.",
    });
    const singleton = await stageReview();
    const result = await confirmImport({
      ...singleton.input,
      days: [{
        ...singleton.input.days[0]!,
        exercises: [{
          ...singleton.input.days[0]!.exercises[0]!,
          supersetKey: "A",
        }],
      }],
    });
    expect(result.ok).toBe(false);
    expect(await db.query.programVersions.findMany()).toHaveLength(0);
  }, 30_000);

  it("rejects duplicate stable exercise mappings within one imported day", async () => {
    const staged = await stageReview(
      null,
      { routineParse: null, exerciseMap: null },
      null,
      CANONICAL_ROUTINE_PARSER_VERSION,
      "synthetic duplicate private paste",
      true,
    );

    await expect(confirmImport(staged.input)).resolves.toEqual({
      ok: false,
      reason:
        "The day “Day 1 — Strength” maps more than one slot to the same exercise. Nothing was published; remove the duplicate or map an intended variant separately.",
    });
    expect(await db.query.programVersions.findMany()).toHaveLength(0);
  }, 30_000);

  it("refuses a staged per-set rep sequence the Program cannot preserve", async () => {
    const staged = await stageReview(
      null,
      { routineParse: null, exerciseMap: null },
      { kind: "perSet", perSet: [8, 8, 6] },
    );

    await expect(confirmImport(staged.input)).resolves.toEqual({
      ok: false,
      reason:
        "This staged paste contains different rep targets for individual sets, which this importer cannot publish exactly. Nothing was published; discard it and rewrite each affected exercise as one exact target or range.",
    });
    expect(await db.query.programVersions.findMany()).toHaveLength(0);
  }, 30_000);

  it("leases confirmation so overlapping duplicates cannot create a false pre-import snapshot", async () => {
    const staged = await stageReview();
    let releaseSnapshot!: () => void;
    const snapshotGate = new Promise<void>((resolve) => {
      releaseSnapshot = resolve;
    });
    mocked.createSafetySnapshot.mockImplementationOnce(async () => {
      await snapshotGate;
      return {
        ok: true,
        snapshotId: "10000000-0000-4000-8000-000000000099",
      };
    });

    const winningRequest = confirmImport(staged.input);
    await vi.waitFor(() => {
      expect(mocked.createSafetySnapshot).toHaveBeenCalledTimes(1);
    });
    const overlappingRequest = await confirmImport(staged.input);
    expect(overlappingRequest).toEqual({
      ok: false,
      uncertain: true,
      reason: "An import was just started for this account. Wait briefly and try again.",
    });
    expect(mocked.createSafetySnapshot).toHaveBeenCalledTimes(1);

    await expect(checkImportPublication(staged.input)).resolves.toEqual({ ok: false });
    releaseSnapshot();
    const published = await winningRequest;
    await expect(checkImportPublication(staged.input)).resolves.toEqual(published);
    expect(published.ok).toBe(true);
    await expect(confirmImport(staged.input)).resolves.toEqual(published);
    expect(mocked.createSafetySnapshot).toHaveBeenCalledTimes(1);
    expect(await db.query.programVersions.findMany()).toHaveLength(1);
  }, 30_000);

  it("rejects stale review and makes discard retry idempotent", async () => {
    const activate = (programName: string, expected: string | null) =>
      activateProgramAtomically(db, {
        userId,
        loadUnit: "lb",
        programName,
        days: [{
          name: "Current day",
          exercises: [{
            exerciseId,
            sets: 3,
            repMin: 8,
            repMax: 8,
            targetLoad: 60,
            restSec: 120,
            supersetKey: null,
            notes: null,
          }],
        }],
        changeSummary: "Synthetic stale-review setup",
        auditAction: "program.activate",
        auditSummary: "Synthetic stale-review setup",
        expectedCurrentProgramVersionId: expected,
      });

    const current = await activate("Current", null);
    if (!current.ok) throw new Error(current.reason);
    const staged = await stageReview(current.programVersionId);
    const changed = await activate("Changed", current.programVersionId);
    if (!changed.ok) throw new Error(changed.reason);

    await expect(confirmImport(staged.input)).resolves.toEqual({
      ok: false,
      reason:
        "Your active Program changed after this review began. Nothing was published; discard this review and parse again against the current Program.",
    });
    expect(await db.query.programVersions.findMany()).toHaveLength(2);
    expect(await discardImport(staged.eventId)).toEqual({ ok: true });
    expect(await discardImport(staged.eventId)).toEqual({ ok: true });
    expect(await db.query.importEvents.findFirst({
      where: eq(importEvents.id, staged.eventId),
    })).toMatchObject({
      status: "discarded",
      rawPayload: "",
      parsedPayload: null,
    });
  }, 30_000);

  it("redacts linked unconfirmed AI records when a staged review is discarded", async () => {
    const aiRows = await db
      .insert(aiParsingEvents)
      .values([
        {
          userId,
          scope: "import" as const,
          task: "routine_parse",
          rawInput: "sensitive routine paste",
          rawOutput: "provider output",
          parsedJson: { sensitive: true },
          ambiguities: [{ issue: "private ambiguity" }],
          retentionExpiresAt: new Date(Date.now() + 60_000),
        },
        {
          userId,
          scope: "import" as const,
          task: "exercise_map",
          rawInput: "sensitive exercise map",
          rawOutput: "provider map output",
          parsedJson: { sensitive: true },
          ambiguities: [{ issue: "private mapping ambiguity" }],
          retentionExpiresAt: new Date(Date.now() + 60_000),
        },
      ])
      .returning({ id: aiParsingEvents.id });
    const staged = await stageReview(null, {
      routineParse: aiRows[0]!.id,
      exerciseMap: aiRows[1]!.id,
    });

    await expect(discardImport(staged.eventId)).resolves.toEqual({ ok: true });
    const redacted = await db.query.aiParsingEvents.findMany();
    expect(redacted).toHaveLength(2);
    for (const event of redacted) {
      expect(event).toMatchObject({
        rawInput: "",
        rawOutput: null,
        parsedJson: null,
        ambiguities: [],
        rawRedactedAt: expect.any(Date),
        retentionExpiresAt: null,
        confirmed: false,
      });
    }
    await expect(discardImport(staged.eventId)).resolves.toEqual({ ok: true });
  }, 30_000);

  it("refuses a retained exercise whose catalog requirements do not fit inventory", async () => {
    await db.insert(exerciseEquipmentRequirements).values({
      exerciseId,
      equipmentType: "cable",
    });
    const staged = await stageReview();
    const result = await confirmImport(staged.input);
    expect(result).toMatchObject({ ok: false });
    if (result.ok) return;
    expect(result.reason).toMatch(/cable|equipment|available/iu);
    expect(await db.query.programVersions.findMany()).toHaveLength(0);
    expect(await db.query.importEvents.findFirst({
      where: eq(importEvents.id, staged.eventId),
    })).toMatchObject({ status: "parsed" });
  }, 30_000);
});
