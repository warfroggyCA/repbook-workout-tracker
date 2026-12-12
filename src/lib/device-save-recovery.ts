import type { WorkoutCommand } from "@/lib/workout-command-queue";
import { captureDeviceSession, changedDeviceSession } from "@/lib/device-session";
import {
  discardWorkoutSetDeviceCopyUnlocked,
  getWorkoutSetOutboxSnapshot,
  publishWorkoutSetOutboxEvent,
  retryWorkoutSetUnlocked,
  withOutboxLock,
  withWorkoutCommandDeliveryLock,
} from "@/lib/workout-set-outbox";
import {
  getEquipmentSelectionOutboxSnapshot,
  removeEquipmentSelectionUnlocked,
  retryEquipmentSelectionUnlocked,
} from "@/lib/equipment-selection-outbox";
import {
  getOccurrenceMutationOutboxSnapshot,
  publishOccurrenceMutationOutboxEvent,
  removeOccurrenceMutationUnlocked,
  retryOccurrenceMutationUnlocked,
  withOccurrenceMutationOutboxLock,
} from "@/lib/occurrence-mutation-outbox";
import {
  getContextualNoteOutboxSnapshot,
  mutateContextualNoteOutboxInBrowserUnlocked,
  removeContextualNoteOutboxEntry,
  retryContextualNoteOutboxEntry,
  withContextualNoteOutboxLock,
} from "@/lib/contextual-note-outbox";
import {
  getLiveCoachOutboxSnapshot,
  removeLiveCoachMessageUnlocked,
  retryLiveCoachMessageUnlocked,
  withLiveCoachOutboxLock,
} from "@/lib/live-coach-outbox";

type RecoveryResult = { ok: true } | { ok: false; reason: string };
type RecoveryAction = "retry" | "discard";
const changed = {
  ok: false,
  reason: "This device copy changed or could not be checked. Review it again.",
} as const;

function snapshotFor(command: WorkoutCommand) {
  switch (command.kind) {
    case "set": return getWorkoutSetOutboxSnapshot();
    case "selection": return getEquipmentSelectionOutboxSnapshot();
    case "occurrence": return getOccurrenceMutationOutboxSnapshot();
    case "note": return getContextualNoteOutboxSnapshot(command.entry.ownerId);
    case "coach": return getLiveCoachOutboxSnapshot();
  }
}

// Compare the entire reviewed entry, including the owner and retry state. A
// duplicate key can appear in quarantine while its first copy still parses.
export function matchesDeviceSave(command: WorkoutCommand) {
  const snapshot = snapshotFor(command);
  const key = command.entry.clientKey.toLowerCase();
  if (snapshot.error) return false;
  if ("quarantined" in snapshot && snapshot.quarantined.some(({ raw }) =>
    raw != null && typeof raw === "object" && "clientKey" in raw &&
    typeof raw.clientKey === "string" && raw.clientKey.toLowerCase() === key
  )) return false;
  const candidates = snapshot.entries.filter((item) => item.clientKey.toLowerCase() === key);
  return candidates.length === 1 && JSON.stringify(candidates[0]) === JSON.stringify(command.entry);
}

// The caller holds the owner delivery lock and the corresponding storage
// lock. Reuse each store's dependency, timer, hash and notification rules.
export async function recoverDeviceSaveUnlocked(
  command: WorkoutCommand,
  action: RecoveryAction,
  stillCurrent: () => boolean,
): Promise<RecoveryResult> {
  if (!stillCurrent()) return changedDeviceSession;
  if (!matchesDeviceSave(command)) return changed;
  const { clientKey, ownerId } = command.entry;
  const retry = action === "retry";
  switch (command.kind) {
    case "set": {
      if (retry) return retryWorkoutSetUnlocked(clientKey);
      const result = await discardWorkoutSetDeviceCopyUnlocked(
        window.localStorage, command.entry, () => stillCurrent() && matchesDeviceSave(command),
      );
      if (result.ok) publishWorkoutSetOutboxEvent({
        type: "discarded", sessionId: command.entry.sessionId, clientKey,
      });
      return result;
    }
    case "selection":
      return retry ? retryEquipmentSelectionUnlocked(clientKey) : removeEquipmentSelectionUnlocked(clientKey);
    case "occurrence": {
      if (retry) return retryOccurrenceMutationUnlocked(clientKey);
      const result = removeOccurrenceMutationUnlocked(clientKey);
      if (result.ok) publishOccurrenceMutationOutboxEvent({
        type: "discarded", sessionId: command.entry.sessionId, clientKey,
      });
      return result;
    }
    case "note": {
      const apply = retry ? retryContextualNoteOutboxEntry : removeContextualNoteOutboxEntry;
      return mutateContextualNoteOutboxInBrowserUnlocked(ownerId, (storage) =>
        apply(storage, ownerId, clientKey, command.entry.payloadHash),
      );
    }
    case "coach":
      return retry ? retryLiveCoachMessageUnlocked(clientKey) : removeLiveCoachMessageUnlocked(clientKey);
  }
}

export async function recoverDeviceSave(
  command: WorkoutCommand,
  action: RecoveryAction,
): Promise<RecoveryResult> {
  const stillCurrent = captureDeviceSession();
  if (action !== "retry" && action !== "discard") return changed;
  if (command.entry.status === "syncing") {
    return { ok: false, reason: "This note is still waiting for confirmation. Check again shortly." };
  }
  const lock = command.kind === "note" ? withContextualNoteOutboxLock
    : command.kind === "coach" ? withLiveCoachOutboxLock
    : command.kind === "occurrence" ? withOccurrenceMutationOutboxLock
    : withOutboxLock;
  try {
    const result = await withWorkoutCommandDeliveryLock(command.entry.ownerId, () =>
      lock(() => recoverDeviceSaveUnlocked(command, action, stillCurrent)),
    );
    if (!result) return {
      ok: false,
      reason: "This browser cannot safely coordinate device saves across tabs.",
    };
    // Never return the stored entry to a caller or imply server confirmation.
    return result.ok ? { ok: true } : result;
  } catch {
    return changed;
  }
}
