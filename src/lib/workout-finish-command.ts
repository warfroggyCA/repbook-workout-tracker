import type { IncompleteSessionReason } from "@/lib/session-completion-semantics";
import type { WorkoutCompletionDurationDecision } from "@/lib/workout-duration-quality";

export const WORKOUT_FINISH_NOTE_LIMIT = 2_000;

// Version 1 is the exact byte sequence already hashed by the completion
// writer. Changing the property order would invalidate historical receipts.
export function canonicalFinishCommand(input: {
  sessionId: string;
  note?: string | null;
  fatigue?: number | null;
  durationDecision?: WorkoutCompletionDurationDecision | null;
  completionReason?: IncompleteSessionReason | null;
}) {
  return JSON.stringify({
    operation: "complete_session",
    commandSemanticsVersion: 1,
    sessionId: input.sessionId,
    note: input.note?.trim() || null,
    fatigue: input.fatigue ?? null,
    durationDecision: input.durationDecision == null
      ? null
      : {
          basis: input.durationDecision.basis,
          activeDurationSeconds: input.durationDecision.basis === "owner_reported"
            ? input.durationDecision.activeDurationSeconds
            : null,
        },
    completionReason: input.completionReason ?? null,
  });
}
