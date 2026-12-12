import { z } from "zod";

const MAX_INITIAL_SETS = 10;
const DRAFT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const DRAFT_KEY_PREFIX = "workout-tracker:add-exercise:v1";

export const addWorkoutExerciseInputSchema = z.object({
  sessionId: z.string().uuid(),
  exerciseId: z.string().uuid(),
  mutationId: z.string().uuid(),
  expectedSessionRevision: z.number().int().min(0),
  initialSetCount: z.number().int().min(1).max(MAX_INITIAL_SETS),
  insertion: z.literal("end"),
});

export type AddWorkoutExerciseInput = z.infer<
  typeof addWorkoutExerciseInputSchema
>;

const storedDraftSchema = z.object({
  version: z.literal(1),
  ownerId: z.string().uuid(),
  savedAt: z.number().int().nonnegative(),
  input: addWorkoutExerciseInputSchema,
});

export type StoredAddWorkoutExerciseDraft = z.infer<typeof storedDraftSchema>;

function draftKey(ownerId: string, sessionId: string) {
  return `${DRAFT_KEY_PREFIX}:${ownerId}:${sessionId}`;
}

export function readAddWorkoutExerciseDraft(
  storage: Pick<Storage, "getItem" | "removeItem">,
  ownerId: string,
  sessionId: string,
  now = Date.now(),
): StoredAddWorkoutExerciseDraft | null {
  const key = draftKey(ownerId, sessionId);
  const raw = storage.getItem(key);
  if (!raw) return null;
  try {
    const parsed = storedDraftSchema.parse(JSON.parse(raw));
    if (
      parsed.ownerId !== ownerId ||
      parsed.input.sessionId !== sessionId ||
      now - parsed.savedAt > DRAFT_MAX_AGE_MS
    ) {
      storage.removeItem(key);
      return null;
    }
    return parsed;
  } catch {
    storage.removeItem(key);
    return null;
  }
}

function draftMatches(raw: string | null, ownerId: string, expected: AddWorkoutExerciseInput | null) {
  if (raw == null || !expected) return raw == null && expected == null;
  const parsed = storedDraftSchema.safeParse(JSON.parse(raw));
  return parsed.success && parsed.data.ownerId === ownerId &&
    JSON.stringify(parsed.data.input) === JSON.stringify(addWorkoutExerciseInputSchema.parse(expected));
}

export function writeAddWorkoutExerciseDraft(
  storage: Pick<Storage, "getItem" | "setItem">,
  ownerId: string,
  input: AddWorkoutExerciseInput,
  now = Date.now(),
  expected: AddWorkoutExerciseInput | null = null,
) {
  const parsed = addWorkoutExerciseInputSchema.parse(input);
  if (!draftMatches(storage.getItem(draftKey(ownerId, parsed.sessionId)), ownerId, expected)) {
    return false;
  }
  storage.setItem(
    draftKey(ownerId, parsed.sessionId),
    JSON.stringify({
      version: 1,
      ownerId,
      savedAt: now,
      input: parsed,
    } satisfies StoredAddWorkoutExerciseDraft),
  );
  return true;
}

/** A delayed confirmation must not clear another review or a later edit. */
export function clearAddWorkoutExerciseDraft(
  storage: Pick<Storage, "getItem" | "removeItem">,
  ownerId: string,
  submitted: AddWorkoutExerciseInput,
) {
  const key = draftKey(ownerId, submitted.sessionId);
  const raw = storage.getItem(key);
  if (raw == null) return true;
  if (!draftMatches(raw, ownerId, submitted)) return false;
  storage.removeItem(key);
  return true;
}
