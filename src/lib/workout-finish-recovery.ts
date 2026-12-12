import { z } from "zod";
import { incompleteSessionReasonSchema } from "@/lib/session-completion-semantics";
import { MAX_ACTIVE_WORKOUT_DURATION_SECONDS } from "@/lib/workout-duration-quality";
import { canonicalFinishCommand, WORKOUT_FINISH_NOTE_LIMIT } from "@/lib/workout-finish-command";

export function finishRecoveryStorageKey(ownerId: string, sessionId: string) {
  return `workout-tracker:finish-recovery:v2:${ownerId}:${sessionId}`;
}

export function legacyFinishRecoveryStorageKey(ownerId: string, sessionId: string) {
  return `workout-tracker:finish-recovery:v1:${ownerId}:${sessionId}`;
}

export function finishRecoveryKeys(ownerId: string, sessionId: string) {
  return [
    finishRecoveryStorageKey(ownerId, sessionId),
    legacyFinishRecoveryStorageKey(ownerId, sessionId),
  ];
}

const fields = {
  sessionId: z.string().uuid(),
  note: z.string().optional(),
  fatigue: z.number().int().min(1).max(5).optional(),
  durationDecision: z.discriminatedUnion("basis", [
    z.strictObject({ basis: z.literal("wall_clock_no_stale_signal") }),
    z.strictObject({ basis: z.literal("interruption_unknown") }),
    z.strictObject({
      basis: z.literal("owner_reported"),
      activeDurationSeconds: z.number().int().min(0).max(MAX_ACTIVE_WORKOUT_DURATION_SECONDS),
    }),
  ]),
};
const legacy = z.strictObject({ ...fields, version: z.literal(1).optional() });
const command = z.strictObject({
  ...fields,
  version: z.literal(2),
  completionReason: incompleteSessionReasonSchema.optional(),
});

export type FinishRecoveryCommand = z.infer<typeof command>;
type Device = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export type FinishRecovery =
  | { state: "empty"; raw: null }
  | { state: "unreadable"; raw: string | null }
  | {
      state: "retry" | "review" | "long_note";
      raw: string;
      command: FinishRecoveryCommand;
    };

export function readFinishRecovery(storage: Device, key: string, sessionId: string): FinishRecovery {
  let raw: string | null = null;
  try {
    raw = storage.getItem(key);
    if (raw == null) return { state: "empty", raw };
    // Only a definitive rejection can turn a pending request into a review.
    // Strip this device-only flag before passing the command to the server.
    const { timingReviewRequired, ...input } = JSON.parse(raw);
    const parsed = command.safeParse(input);
    if (!parsed.success || parsed.data.sessionId !== sessionId ||
        (timingReviewRequired !== undefined && timingReviewRequired !== true)) {
      return { state: "unreadable", raw };
    }
    const state = timingReviewRequired ? "review"
      : (parsed.data.note?.length ?? 0) > WORKOUT_FINISH_NOTE_LIMIT ? "long_note" : "retry";
    return { state, raw, command: parsed.data };
  } catch {
    return { state: "unreadable", raw };
  }
}

export function readLegacyFinishRecovery(raw: string | null, sessionId: string) {
  if (raw == null) return null;
  try {
    const parsed = legacy.safeParse(JSON.parse(raw));
    return parsed.success && parsed.data.sessionId === sessionId ? parsed.data : null;
  } catch {
    return null;
  }
}

// Call under the existing workout locks. A stale tab must never replace or
// delete another tab's request, even if both pages belong to the same workout.
export function writeFinishRecovery(
  storage: Device,
  key: string,
  expected: string | null,
  next: string | null,
) {
  try {
    if (storage.getItem(key) !== expected) return false;
    if (next === expected) return true;
    if (next == null) storage.removeItem(key);
    else storage.setItem(key, next);
    return storage.getItem(key) === next;
  } catch {
    return false;
  }
}

export async function matchesFinishReceipt(command: FinishRecoveryCommand, receipt: string) {
  if (!/^[0-9a-f]{64}$/.test(receipt)) return false;
  const bytes = new TextEncoder().encode(canonicalFinishCommand(command));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
  return hex === receipt;
}
