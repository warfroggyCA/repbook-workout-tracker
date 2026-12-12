import { finishRecoveryKeys } from "@/lib/workout-finish-recovery";
import {
  OCCURRENCE_MUTATION_OUTBOX_STORAGE_KEY,
  readOccurrenceMutationOutbox,
  removeOccurrenceMutationOutboxEntryForSession,
  type OccurrenceMutationOutboxEntry,
} from "@/lib/occurrence-mutation-outbox";
import {
  readWorkoutSetOutbox,
  removeWorkoutSetOutboxEntryForSession,
  WORKOUT_REST_INTENT_RECEIPTS_STORAGE_KEY,
  WORKOUT_SET_OUTBOX_STORAGE_KEY,
  type WorkoutSetOutboxEntry,
} from "@/lib/workout-set-outbox";

export type ActiveWorkoutDiscardStorage = Pick<
  Storage,
  "getItem" | "setItem" | "removeItem"
>;

type DiscardResult =
  | { ok: true }
  | { ok: false; reason: string; checkWorkout: true }
  | { ok: false; reason: string; ended?: true };

function writeRaw(
  storage: ActiveWorkoutDiscardStorage,
  key: string,
  raw: string | null,
) {
  if (raw == null) storage.removeItem(key);
  else storage.setItem(key, raw);
}

export function activeWorkoutDiscardDialogOpenState(input: {
  currentOpen: boolean;
  requestedOpen: boolean;
  pending: boolean;
}) {
  if (input.pending && !input.requestedOpen) return input.currentOpen;
  return input.requestedOpen;
}

export async function discardSessionCopiesAndAbandon(input: {
  storage: ActiveWorkoutDiscardStorage;
  ownerId: string;
  sessionId: string;
  reviewed: {
    setCopies: WorkoutSetOutboxEntry[];
    occurrenceCopies: OccurrenceMutationOutboxEntry[];
    finishCopies: (string | null)[];
  };
  abandon: () => Promise<{ ok: boolean; code?: string }>;
  stillCurrent?: () => boolean;
}): Promise<DiscardResult> {
  // The caller holds both queue locks. Run the existing scoped deletion
  // rules on a private copy, so interruption cannot erase the only record.
  const { storage, ownerId, sessionId } = input;
  // A Finish from another tab may have an unknown outcome. Compare both
  // versions under the workout locks. Abandon never removes these copies.
  const finishKeys = finishRecoveryKeys(ownerId, sessionId);
  const keys = [
    ...finishKeys,
    WORKOUT_SET_OUTBOX_STORAGE_KEY,
    WORKOUT_REST_INTENT_RECEIPTS_STORAGE_KEY,
    OCCURRENCE_MUTATION_OUTBOX_STORAGE_KEY,
  ];
  const before = new Map<string, string | null>();
  const after = new Map<string, string | null>();
  const planned: ActiveWorkoutDiscardStorage = {
    getItem: (key) => after.get(key) ?? null,
    setItem: (key, value) => { after.set(key, value); },
    removeItem: (key) => { after.set(key, null); },
  };
  const unchanged = () => keys.every((key) => storage.getItem(key) === before.get(key));
  const scoped = (item: { ownerId: string; sessionId: string }) =>
    item.ownerId === ownerId && item.sessionId === sessionId;
  const blocked = {
    ok: false,
    reason: "Repbook could not safely check the device copies. Nothing was discarded.",
  } as const;
  const changes: string[] = [];
  try {
    for (const key of keys) {
      const raw = storage.getItem(key);
      before.set(key, raw);
      after.set(key, raw);
    }
    const sets = readWorkoutSetOutbox(planned);
    const setCopies = sets.entries.filter(scoped);
    const occurrenceCopies = readOccurrenceMutationOutbox(planned).entries.filter(scoped);
    if (
      input.reviewed.finishCopies.length !== finishKeys.length ||
      finishKeys.some((key, index) => before.get(key) !== input.reviewed.finishCopies[index]) ||
      JSON.stringify(input.reviewed.setCopies) !== JSON.stringify(setCopies) ||
      JSON.stringify(input.reviewed.occurrenceCopies) !== JSON.stringify(occurrenceCopies)
    ) {
      return { ok: false, reason: "The device copies changed. Close this dialog and review them again." };
    }
    for (const entry of setCopies) {
      if (sets.quarantined.some(({ raw }) =>
        raw != null && typeof raw === "object" && "clientKey" in raw && raw.clientKey === entry.clientKey
      )) return blocked;
      if (!removeWorkoutSetOutboxEntryForSession(planned, ownerId, sessionId, entry.clientKey).ok) {
        return blocked;
      }
    }
    for (const entry of occurrenceCopies) {
      if (!removeOccurrenceMutationOutboxEntryForSession(planned, ownerId, sessionId, entry.clientKey).ok) {
        return blocked;
      }
    }

    // Detect denied writes before ending the workout. Rewriting the identical
    // bytes does not remove copies or emit a localStorage change event.
    for (const key of keys) {
      const raw = before.get(key);
      if (raw === after.get(key)) continue;
      if (raw == null || storage.getItem(key) !== raw) return blocked;
      storage.setItem(key, raw);
      changes.push(key);
    }
    if (!unchanged() || input.stillCurrent?.() === false) return blocked;
  } catch {
    return blocked;
  }

  const unconfirmed = {
    ok: false,
    checkWorkout: true,
    reason: "Repbook couldn’t confirm whether the workout ended. Your device copies were kept.",
  } as const;
  try {
    const result = await input.abandon();
    if (result.ok === false && result.code === "abandon_rejected") {
      return {
        ok: false,
        checkWorkout: true,
        reason: "This workout was completed elsewhere. Your device copies were kept.",
      };
    }
    if (result.ok !== true) return unconfirmed;
  } catch {
    // A lost response is ambiguous. Never write an old snapshot over a
    // concurrent update or a newer attempt from another tab.
    return unconfirmed;
  }

  if (!changes.length) return { ok: true };
  const incomplete = {
    ok: false,
    ended: true,
    reason: "The workout ended. Some copies may still be on this device. Review them before you remove anything.",
  } as const;
  const written: string[] = [];
  try {
    if (!unchanged() || input.stillCurrent?.() === false) return incomplete;
    for (const key of changes) {
      if (storage.getItem(key) !== before.get(key)) throw new Error("Device copies changed");
      writeRaw(storage, key, after.get(key) ?? null);
      written.push(key);
      if (storage.getItem(key) !== after.get(key)) throw new Error("Device cleanup failed");
    }
    return { ok: true };
  } catch {
    // Restore only our own writes. A concurrent edit must always win.
    for (const key of written.reverse()) {
      try {
        if (storage.getItem(key) === after.get(key)) {
          writeRaw(storage, key, before.get(key) ?? null);
        }
      } catch {
        // Try the other keys even if one has become inaccessible.
      }
    }
    return incomplete;
  }
}
