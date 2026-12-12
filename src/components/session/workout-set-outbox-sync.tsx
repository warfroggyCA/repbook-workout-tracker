"use client";

import { matchesDeviceSave, recoverDeviceSave } from "@/lib/device-save-recovery";
import { canReviewQuarantinedCopy } from "@/lib/outbox-quarantine";
import {
  deliverNextWorkoutCommand,
  nextQueuedWorkoutCommand,
  readWorkoutCommandQueue,
  wakeWorkoutCommandQueue,
  workoutCommandQueuePauseReason,
} from "@/lib/workout-command-queue";

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowLeft,
  CloudUpload,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { logSet, setSessionEquipmentSelection } from "@/app/actions/sessions";
import type { LogSetInput } from "@/lib/session-action-validation";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
} from "@/components/ui/drawer";
import {
  getWorkoutRestIntentReceipt,
  getWorkoutSetOutboxServerSnapshot,
  getWorkoutSetOutboxSnapshot,
  laterWorkoutSetRestIntentClientKeys,
  discardQuarantinedWorkoutSet,
  deferWorkoutSetForUpdateUnlocked,
  publishWorkoutSetOutboxEvent,
  recordWorkoutSetNeedsAttentionUnlocked,
  recordWorkoutRestIntentReceipt,
  recordWorkoutSetTransientFailureUnlocked,
  releaseWorkoutSetOrderBlockerOutboxEntry,
  removeWorkoutSetUnlocked,
  subscribeToWorkoutSetOutbox,
  WORKOUT_SET_OUTBOX_CHANGE_EVENT,
  withOutboxLock,
  workoutCommandDeliveryLockSupported,
  workoutRestIntentReceiptSupersedesEntry,
  type WorkoutRestIntentReceipt,
  type WorkoutSetOutboxEntry,
  type QuarantinedWorkoutSetOutboxEntry,
  bindWorkoutSetsToEquipmentSelectionUnlocked,
} from "@/lib/workout-set-outbox";
import {
  acknowledgeEquipmentSelectionUnlocked,
  deferEquipmentSelectionForUpdateUnlocked,
  discardQuarantinedEquipmentSelection,
  getEquipmentSelectionOutboxServerSnapshot,
  getEquipmentSelectionOutboxSnapshot,
  markEquipmentSelectionNeedsAttentionUnlocked,
  markEquipmentSelectionTransientFailureUnlocked,
  publishEquipmentSelectionOutboxEvent,
  subscribeToEquipmentSelectionOutbox,
  type EquipmentSelectionOutboxEntry,
  type QuarantinedEquipmentSelection,
} from "@/lib/equipment-selection-outbox";
import {
  acknowledgeRestTimerSource,
  clearRestTimerForSupersedingSourceClientKey,
  createRestTimer,
  writeRestTimer,
} from "@/lib/rest-timer";
import { formatRetainedContext, formatRetainedMeasurement, REVIEW_WORKOUT_SET_COPY } from "@/lib/workout-recovery";
import { WORKOUT_SET_OUTBOX_OFFSET_CLASS_NAME } from "@/lib/active-workout-layout";
import {
  DOCUMENT_ACTION_DEADLINE_MS,
  deploymentRecoveryRequired,
  isDocumentActionTimeout,
  reportDocumentActionTimeout,
  reportDeploymentMismatch,
  withDocumentActionDeadline,
} from "@/lib/deployment-recovery";

const activeOwners = new Set<string>();
const pendingOwnerWakes = new Map<string, boolean>();
const subscribeToStaticBrowserCapability = () => () => undefined;
const getUnsupportedServerCapability = () => false;

export const WORKOUT_DEVICE_STATUS_CLASS_NAME =
  `fixed right-3 z-30 flex max-w-[calc(100vw-1.5rem)] flex-wrap justify-end gap-2 ${WORKOUT_SET_OUTBOX_OFFSET_CLASS_NAME}`;

export const WORKOUT_DELIVERY_PAUSED_MESSAGE =
  "Automatic saving is paused because this browser cannot safely protect workout changes across tabs. Keep this device copy and try again in an updated browser.";

const TRANSIENT_SET_FAILURE =
  "We couldn't save this set yet. We'll keep trying when you're back online.";
const TIMED_OUT_SET_FAILURE =
  "Repbook did not confirm this set in time. It is safe on this device. Reload and retry safely.";
const TIMED_OUT_EQUIPMENT_FAILURE =
  "Repbook did not confirm this equipment choice in time. It is safe on this device. Reload and retry safely.";
const UPDATED_SET_FAILURE =
  "Repbook was updated. This set is safe on this device and will retry after you reload.";
const UPDATED_EQUIPMENT_FAILURE =
  "Repbook was updated. This equipment choice is safe on this device and will retry after you reload.";

/** Replays a retained explicit no-rest decision after an enqueue-time crash. */
export async function reconcileRetainedWorkoutRestIntents(ownerId: string) {
  if (!workoutCommandDeliveryLockSupported()) return;
  await withOutboxLock(async () => {
    const latestBySession = new Map<string, WorkoutSetOutboxEntry>();
    for (const entry of getWorkoutSetOutboxSnapshot().entries) {
      if (entry.ownerId !== ownerId || entry.restAfterSec === undefined) continue;
      latestBySession.set(entry.sessionId, entry);
    }
    for (const retained of latestBySession.values()) {
      const receipt = getWorkoutRestIntentReceipt(
        window.localStorage,
        retained,
      );
      if (!receipt.ok) continue;
      const latest = workoutRestIntentReceiptSupersedesEntry(
        receipt.receipt,
        retained,
      )
        ? receipt.receipt
        : retained;
      if (latest == null || (latest.restAfterSec != null && latest.restAfterSec > 0)) {
        continue;
      }
      await clearRestTimerForSupersedingSourceClientKey(
        window.localStorage,
        { ownerId: retained.ownerId, sessionId: retained.sessionId },
        latest.clientKey,
        [],
      );
    }
  });
}

function formatRetainedWorkout(entry: WorkoutSetOutboxEntry) {
  return entry.workoutName ?? `Workout ${entry.sessionId.slice(0, 8)}`;
}

function serverSetCommand(entry: WorkoutSetOutboxEntry): LogSetInput {
  const common = {
    sessionExerciseId: entry.sessionExerciseId,
    occurrenceId: entry.occurrenceId,
    expectedOccurrenceRevision: entry.expectedOccurrenceRevision,
    performedExerciseId: entry.performedExerciseId,
    performedSemanticsVersion: entry.performedSemanticsVersion,
    performedLoadType: entry.performedLoadType,
    performedLoadSemantics: entry.performedLoadSemantics,
    setNo: entry.setNo,
    rpe: entry.rpe,
    rir: entry.rir,
    techniqueIssue: entry.techniqueIssue,
    limitationCause: entry.limitationCause,
    pain: entry.pain,
    note: entry.note,
    clientKey: entry.clientKey,
    equipmentSnapshotId: entry.equipmentSnapshotId,
    loadEntryMeaning: entry.loadEntryMeaning,
    observedCompletedAtISO: entry.observedCompletedAtISO,
  };
  switch (entry.metricType) {
    case "weight_reps":
    case "reps":
    case "assisted_reps":
    case "duration":
    case "weight_duration_per_side":
    case "distance_duration":
      return {
        ...common,
        metricType: entry.metricType,
        weight: entry.weight,
        weightUnit: entry.weightUnit,
        reps: entry.reps,
        distanceKm: entry.distanceKm,
        durationSeconds: entry.durationSeconds,
      } as LogSetInput;
  }
}

export async function syncNextEntry(
  ownerId: string,
  drainReady = false,
  drainDepth = 0,
  actionDeadlineMs = DOCUMENT_ACTION_DEADLINE_MS,
) {
  if (deploymentRecoveryRequired()) return;
  if (!workoutCommandDeliveryLockSupported()) return;
  if (activeOwners.has(ownerId)) {
    pendingOwnerWakes.set(
      ownerId,
      (pendingOwnerWakes.get(ownerId) ?? false) || drainReady,
    );
    return;
  }
  activeOwners.add(ownerId);
  let attempted = false;
  let queuedDrainReady: boolean | undefined;
  try {
    await deliverNextWorkoutCommand(ownerId, command => command.kind === "set" || command.kind === "selection", async (queued, canDispatch) => {
      const command = await withOutboxLock(() => {
        // Recheck the same cross-queue barriers after waiting for the write
        // lock. A blocked set in another session must not starve this one.
        if (!canDispatch() || workoutCommandQueuePauseReason(ownerId)) return null;
        const selected = nextQueuedWorkoutCommand(ownerId, readWorkoutCommandQueue(ownerId));
        if (
          !selected || (selected.kind !== "set" && selected.kind !== "selection") ||
          selected.kind !== queued.kind || selected.entry.clientKey !== queued.entry.clientKey ||
          !matchesDeviceSave(queued) ||
          (typeof navigator !== "undefined" && !navigator.onLine)
        ) {
          return null;
        }
        attempted = true;
        if (selected.kind === "selection") {
          publishEquipmentSelectionOutboxEvent({
            type: "saving",
            clientKey: selected.entry.clientKey,
            sessionExerciseId: selected.entry.sessionExerciseId,
            retrying:
              selected.entry.attemptCount > 0 ||
              selected.entry.lastAttemptAtISO != null,
          });
        } else {
          publishWorkoutSetOutboxEvent({
            type: "saving",
            clientKey: selected.entry.clientKey,
            sessionId: selected.entry.sessionId,
            retrying:
              selected.entry.attemptCount > 0 ||
              selected.entry.lastAttemptAtISO != null,
          });
        }
        return selected;
      });
      if (!command || !canDispatch()) return;

      if (command.kind === "selection") {
        const entry = command.entry;
        try {
          const result = await withDocumentActionDeadline(
            setSessionEquipmentSelection(
              entry.operation === "select"
                ? {
                    operation: "select",
                    sessionExerciseId: entry.sessionExerciseId,
                    equipmentItemId: entry.equipmentItemId!,
                    attachmentItemId: entry.attachmentItemId,
                    ...(entry.expectedCableRevision && { expectedCableRevision: entry.expectedCableRevision }),
                    expectedCurrentSnapshotId:
                      entry.expectedCurrentSnapshotId,
                    clientKey: entry.clientKey,
                    provenance: entry.provenance!,
                  }
                : {
                    operation: "clear",
                    sessionExerciseId: entry.sessionExerciseId,
                    expectedCurrentSnapshotId:
                      entry.expectedCurrentSnapshotId,
                    clientKey: entry.clientKey,
                  },
            ),
            actionDeadlineMs,
          );
          await withOutboxLock(() => {
            if (!matchesDeviceSave(command)) return;
            if (
              result.outcome === "applied" ||
              result.outcome === "no_change" ||
              result.outcome === "replayed"
            ) {
              // A replay may report a newer selection (including a clear).
              // Its revisions cannot authorize sets queued for the old setup.
              const currentSnapshotId = result.currentSnapshotId === undefined
                ? result.snapshotId
                : result.currentSnapshotId;
              const boundStates = currentSnapshotId === result.snapshotId ? result.occurrenceStates : [];
              const bound = bindWorkoutSetsToEquipmentSelectionUnlocked(
                entry,
                result.snapshotId,
                boundStates,
              );
              if (!bound.ok) {
                markEquipmentSelectionNeedsAttentionUnlocked(
                  entry.clientKey,
                  bound.reason,
                );
                publishEquipmentSelectionOutboxEvent({
                  type: "failed",
                  clientKey: entry.clientKey,
                  sessionExerciseId: entry.sessionExerciseId,
                });
                return;
              }
              const acknowledged = acknowledgeEquipmentSelectionUnlocked(
                entry.clientKey,
                result.snapshotId,
                boundStates,
              );
              if (!acknowledged.ok) {
                markEquipmentSelectionNeedsAttentionUnlocked(
                  entry.clientKey,
                  acknowledged.reason,
                );
                return;
              }
              publishEquipmentSelectionOutboxEvent({
                type: "saved",
                clientKey: entry.clientKey,
                sessionExerciseId: entry.sessionExerciseId,
                snapshotId: currentSnapshotId,
                occurrenceStates: result.occurrenceStates,
              });
              return;
            }
            const reason = result.outcome === "stale"
              ? "Check your unsaved sets, then refresh and choose the equipment again."
              : result.outcome === "not_active"
                ? "This workout is no longer active."
                : result.outcome === "conflict"
                  ? "This equipment command identity belongs to different values."
                  : "That exact equipment setup is no longer available.";
            markEquipmentSelectionNeedsAttentionUnlocked(
              entry.clientKey,
              reason,
            );
            publishEquipmentSelectionOutboxEvent({
              type: "failed",
              clientKey: entry.clientKey,
              sessionExerciseId: entry.sessionExerciseId,
            });
          });
        } catch (error) {
          const timedOut = isDocumentActionTimeout(error);
          if (timedOut) reportDocumentActionTimeout();
          const deploymentMismatch = !timedOut && reportDeploymentMismatch(error);
          await withOutboxLock(() => {
            if (!matchesDeviceSave(command)) return;
            if (deploymentMismatch) {
              deferEquipmentSelectionForUpdateUnlocked(entry.clientKey, UPDATED_EQUIPMENT_FAILURE);
            } else {
              markEquipmentSelectionTransientFailureUnlocked(
                entry.clientKey,
                timedOut
                  ? TIMED_OUT_EQUIPMENT_FAILURE
                  : "The server could not be reached. This equipment choice will retry automatically.",
              );
            }
            publishEquipmentSelectionOutboxEvent({
              type: "failed",
              clientKey: entry.clientKey,
              sessionExerciseId: entry.sessionExerciseId,
            });
          });
        }
        return;
      }
      const entry = command.entry;
      try {
        const result = await withDocumentActionDeadline(
          logSet(serverSetCommand(entry)),
          actionDeadlineMs,
        );
        if (result.outcome !== "saved") {
          await withOutboxLock(() => {
            if (!matchesDeviceSave(command)) return;
            const orderBlocker = result.outcome === "set_order_conflict"
              ? result.blocker
              : null;
            const reason =
              result.outcome === "workout_not_active"
                ? "This workout has ended. Check this set before removing it."
                : result.outcome === "retry_identity_conflict"
                  ? "This set was already saved with different details."
                  : result.outcome === "set_number_conflict"
                    ? "A different set is already saved in this spot."
                    : result.outcome === "set_order_conflict"
                      ? `Resolve ${result.blocker.label} first. Your later attempt is still saved on this device.`
                    : result.outcome === "stale_occurrence"
                      ? "This set has changed. Refresh the workout and check your unsaved copy."
                    : result.outcome === "equipment_selection_required"
                      ? "Choose the equipment you're using before saving this set."
                    : result.outcome === "equipment_selection_conflict"
                      ? "The equipment changed while this set was waiting. Check the set and try again."
                    : result.outcome === "invalid_observed_completion"
                      ? "This set's time falls outside the workout. Check it and try again."
                    : result.outcome === "performed_evidence_conflict"
                      ? result.reason === "exercise_changed"
                        ? "The performed exercise changed while this set was waiting. Refresh and review it before trying again."
                        : result.reason === "metric_changed"
                          ? "How this exercise is measured changed while the set was waiting. Refresh and review it before trying again."
                          : "The performed exercise meaning changed while this set was waiting. Refresh and review it before trying again."
                    : result.outcome === "unsupported_set_shape"
                      ? result.reason === "unsupported_metric"
                        ? "This observation belongs in the independent activity flow, not a workout set."
                        : result.reason === "metric_semantics_conflict"
                          ? "Repbook cannot represent every applicable value for this exercise yet. Nothing partial was saved."
                          : result.reason === "assisted_reps_requires_numeric_assistance"
                            ? "Enter the amount of assistance, or add it as a note instead."
                            : result.reason === "reps_cannot_include_load"
                              ? "This version tracks reps only. Remove the weight or choose the weighted version."
                              : result.reason === "duration_requires_time"
                                ? "Enter the performed duration for this set."
                                : result.reason === "distance_duration_requires_distance"
                                  ? "Enter the performed distance for this set."
                                  : result.reason === "measurement_shape_conflict"
                                    ? "These performed values contradict the exercise measurement. Review the set and try again."
                                    : "Enter a weight for this set, or choose the bodyweight version."
                      : result.outcome === "not_found"
                        ? "We couldn't find this exercise in the workout."
                        : "We couldn't save these set details. Check them and try again.";
            recordWorkoutSetNeedsAttentionUnlocked(
              entry.clientKey,
              reason,
              orderBlocker,
              result.outcome === "stale_occurrence"
                ? "stale_occurrence"
                : null,
            );
            publishWorkoutSetOutboxEvent({
              type: "failed",
              clientKey: entry.clientKey,
              sessionId: entry.sessionId,
              blocker: orderBlocker,
            });
          });
          return;
        }
        await withOutboxLock(async () => {
          if (!matchesDeviceSave(command)) return;
          let restPersisted = true;
          const retainedEntries = getWorkoutSetOutboxSnapshot().entries;
          let restIntentReceipt: WorkoutRestIntentReceipt | null = null;
          if (entry.restAfterSec !== undefined) {
            const recordedRestIntent = recordWorkoutRestIntentReceipt(
              window.localStorage,
              entry,
            );
            if (!recordedRestIntent.ok) {
              recordWorkoutSetTransientFailureUnlocked(
                entry.clientKey,
                "The set was saved, but this device could not retain its rest decision. It will retry safely.",
              );
              publishWorkoutSetOutboxEvent({
                type: "failed",
                clientKey: entry.clientKey,
                sessionId: entry.sessionId,
              });
              return;
            }
            restIntentReceipt = recordedRestIntent.receipt;
          }
          const acknowledgedLaterClientKey =
            restIntentReceipt != null &&
              workoutRestIntentReceiptSupersedesEntry(
                restIntentReceipt,
                entry,
              )
              ? restIntentReceipt.clientKey
              : null;
          const laterRestIntentClientKeys = [
            ...laterWorkoutSetRestIntentClientKeys(retainedEntries, entry),
            ...(acknowledgedLaterClientKey != null
              ? [acknowledgedLaterClientKey]
              : []),
          ];
          if (entry.restAfterSec !== undefined) {
            if (entry.restAfterSec != null && entry.restAfterSec > 0) {
              if (laterRestIntentClientKeys.length > 0) {
                // A retained later rest intent is the durable ordering proof.
                // Clear a delayed optimistic generation from this command, but
                // preserve any timer proven to belong to a later command.
                const cleared =
                  await clearRestTimerForSupersedingSourceClientKey(
                    window.localStorage,
                    { ownerId: entry.ownerId, sessionId: entry.sessionId },
                    entry.clientKey,
                    laterRestIntentClientKeys,
                  );
                restPersisted = cleared !== "storage_error";
              } else {
                const acknowledged = await acknowledgeRestTimerSource(
                  window.localStorage,
                  { ownerId: entry.ownerId, sessionId: entry.sessionId },
                  {
                    clientKey: entry.clientKey,
                    sessionExerciseId: entry.sessionExerciseId,
                    occurrenceId: result.occurrenceId,
                    completedSetId: result.setId,
                  },
                );
                if (
                  acknowledged.status === "updated" ||
                  acknowledged.status === "unchanged" ||
                  acknowledged.status === "stale" ||
                  (acknowledged.status === "unrelated" &&
                    laterRestIntentClientKeys.includes(
                      acknowledged.timer.sourceClientKey ?? acknowledged.timer.generationId,
                    ))
                ) {
                  // Only a timer proven by the durable command order to belong
                  // to a later set may supersede this acknowledgement.
                  restPersisted = true;
                } else {
                  const nextRest = createRestTimer({
                    ownerId: entry.ownerId,
                    sessionId: entry.sessionId,
                    now: Date.parse(entry.createdAtISO),
                    seconds: entry.restAfterSec,
                    sourceSessionExerciseId: entry.sessionExerciseId,
                    sourceOccurrenceId: result.occurrenceId,
                    sourceClientKey: entry.clientKey,
                    sourceCompletedSetId: result.setId,
                  });
                  restPersisted = nextRest != null &&
                    await writeRestTimer(window.localStorage, nextRest);
                }
              }
            } else {
              const cleared = await clearRestTimerForSupersedingSourceClientKey(
                window.localStorage,
                { ownerId: entry.ownerId, sessionId: entry.sessionId },
                entry.clientKey,
                laterRestIntentClientKeys,
              );
              restPersisted = cleared !== "storage_error";
            }
          }
          if (!restPersisted) {
            recordWorkoutSetTransientFailureUnlocked(
              entry.clientKey,
              "The set was saved, but this device could not retain its rest timer. It will retry safely.",
            );
            publishWorkoutSetOutboxEvent({
              type: "failed",
              clientKey: entry.clientKey,
              sessionId: entry.sessionId,
            });
            return;
          }
          if (!matchesDeviceSave(command)) return;
          const removed = removeWorkoutSetUnlocked(entry.clientKey);
          if (!removed.ok) {
            recordWorkoutSetNeedsAttentionUnlocked(
              entry.clientKey,
              removed.reason,
            );
            return;
          }
          for (const blockedEntry of getWorkoutSetOutboxSnapshot().entries) {
            if (
              blockedEntry.ownerId !== ownerId || blockedEntry.sessionId !== entry.sessionId ||
              blockedEntry.orderBlocker?.occurrenceId !== result.occurrenceId
            ) {
              continue;
            }
            releaseWorkoutSetOrderBlockerOutboxEntry(
              window.localStorage,
              blockedEntry.clientKey,
              result.occurrenceId,
            );
          }
          publishWorkoutSetOutboxEvent({
            type: "saved",
            clientKey: entry.clientKey,
            sessionId: entry.sessionId,
            setId: result.setId,
            occurrenceId: result.occurrenceId,
            occurrenceRevision: result.occurrenceRevision,
            entry,
          });
        });
      } catch (error) {
        const timedOut = isDocumentActionTimeout(error);
        if (timedOut) reportDocumentActionTimeout();
        const deploymentMismatch = !timedOut && reportDeploymentMismatch(error);
        await withOutboxLock(() => {
          if (!matchesDeviceSave(command)) return;
          if (deploymentMismatch) {
            deferWorkoutSetForUpdateUnlocked(entry.clientKey, UPDATED_SET_FAILURE);
          } else {
            recordWorkoutSetTransientFailureUnlocked(
              entry.clientKey,
              timedOut ? TIMED_OUT_SET_FAILURE : TRANSIENT_SET_FAILURE,
            );
          }
          publishWorkoutSetOutboxEvent({
            type: "failed",
            clientKey: entry.clientKey,
            sessionId: entry.sessionId,
          });
        });
      }
    });
  } finally {
    queuedDrainReady = pendingOwnerWakes.get(ownerId);
    pendingOwnerWakes.delete(ownerId);
    activeOwners.delete(ownerId);
    if (attempted) {
      window.dispatchEvent(new Event(WORKOUT_SET_OUTBOX_CHANGE_EVENT));
    }
  }
  if (
    (queuedDrainReady !== undefined || (attempted && drainReady)) &&
    drainDepth < 100
  ) {
    await syncNextEntry(
      ownerId,
      drainReady || queuedDrainReady === true,
      drainDepth + 1,
      actionDeadlineMs,
    );
  }
}

export function WorkoutSetOutboxSync({ ownerId }: { ownerId: string }) {
  const snapshot = useSyncExternalStore(
    subscribeToWorkoutSetOutbox,
    getWorkoutSetOutboxSnapshot,
    getWorkoutSetOutboxServerSnapshot
  );
  const entries = useMemo(
    () => snapshot.entries.filter((entry) => entry.ownerId === ownerId),
    [ownerId, snapshot.entries]
  );
  const equipmentSnapshot = useSyncExternalStore(
    subscribeToEquipmentSelectionOutbox,
    getEquipmentSelectionOutboxSnapshot,
    getEquipmentSelectionOutboxServerSnapshot,
  );
  const equipmentEntries = useMemo(
    () => equipmentSnapshot.entries.filter((entry) => entry.ownerId === ownerId),
    [equipmentSnapshot.entries, ownerId],
  );
  const wake = wakeWorkoutCommandQueue;
  const deliverySupported = useSyncExternalStore(
    subscribeToStaticBrowserCapability,
    workoutCommandDeliveryLockSupported,
    getUnsupportedServerCapability,
  );

  useEffect(() => {
    void reconcileRetainedWorkoutRestIntents(ownerId);
  }, [entries, ownerId]);

  const quarantinedSets = snapshot.quarantined.filter(
    ({ raw }) => canReviewQuarantinedCopy(raw, ownerId),
  );
  const quarantinedEquipment = equipmentSnapshot.quarantined.filter(
    ({ raw }) => canReviewQuarantinedCopy(raw, ownerId),
  );
  const hasWorkoutStatus =
    entries.length > 0 || quarantinedSets.length > 0 || Boolean(snapshot.error);
  const hasEquipmentStatus =
    equipmentEntries.length > 0 ||
    quarantinedEquipment.length > 0 ||
    Boolean(equipmentSnapshot.error);

  if (!hasWorkoutStatus && !hasEquipmentStatus) return null;

  return (
    <div
      role="region"
      aria-label="Device save status"
      className={WORKOUT_DEVICE_STATUS_CLASS_NAME}
    >
      <WorkoutSetOutboxTray
        ownerId={ownerId}
        entries={entries}
        quarantined={quarantinedSets}
        storageError={snapshot.error}
        deliverySupported={deliverySupported}
        onWake={wake}
      />
      <EquipmentSelectionOutboxTray
        ownerId={ownerId}
        entries={equipmentEntries}
        quarantined={quarantinedEquipment}
        storageError={equipmentSnapshot.error}
        deliverySupported={deliverySupported}
        onWake={wake}
      />
    </div>
  );
}

export function EquipmentSelectionOutboxTray({
  ownerId,
  entries,
  quarantined,
  storageError,
  deliverySupported = true,
  onWake,
}: {
  ownerId: string;
  entries: EquipmentSelectionOutboxEntry[];
  quarantined: QuarantinedEquipmentSelection[];
  storageError: string | null;
  deliverySupported?: boolean;
  onWake: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState<(typeof entries)[number] | null>(null);
  const [confirmQuarantine, setConfirmQuarantine] =
    useState<QuarantinedEquipmentSelection | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const attentionCount = entries.filter(
    (entry) => entry.status === "needs_attention",
  ).length + quarantined.length;
  if (entries.length === 0 && quarantined.length === 0 && !storageError) return null;

  async function discard(entry: EquipmentSelectionOutboxEntry) {
    setActionError(null);
    const removed = await recoverDeviceSave({ kind: "selection", entry }, "discard");
    if (!removed.ok) {
      setActionError(removed.reason);
      return;
    }
    setConfirmRemove(null);
    onWake();
  }

  async function discardQuarantine(entry: QuarantinedEquipmentSelection) {
    setActionError(null);
    const removed = await discardQuarantinedEquipmentSelection(
      entry.quarantineKey,
      entry.raw,
      ownerId,
    );
    if (!removed.ok) {
      setActionError(removed.reason);
      return;
    }
    setConfirmQuarantine(null);
    onWake();
  }

  return (
    <Drawer
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          setConfirmRemove(null);
          setConfirmQuarantine(null);
          setActionError(null);
        }
      }}
      showSwipeHandle
    >
      <DrawerTrigger
        render={
          <Button
            type="button"
            size="touch"
            variant={
              attentionCount > 0 || storageError ? "destructive" : "secondary"
            }
            className="max-w-full shadow-sm"
            aria-label="Open equipment changes"
          />
        }
      >
        {attentionCount > 0 || storageError ? (
          <AlertTriangle className="size-4" />
        ) : (
          <CloudUpload className="size-4" />
        )}
        {storageError
          ? "Equipment changes need attention"
          : attentionCount > 0
            ? "Equipment changes need attention"
            : !deliverySupported && entries.length > 0
              ? "Equipment saving paused"
          : `${entries.length} setup${entries.length === 1 ? "" : "s"} saving`}
      </DrawerTrigger>
      <DrawerContent className="[--drawer-content-max-height:calc(100dvh-2rem)]">
          <DrawerHeader>
            <DrawerTitle>Equipment changes</DrawerTitle>
            <DrawerDescription>
              Equipment choices stay here while they save. If a set uses a
              choice, deal with that set first so its details stay accurate.
            </DrawerDescription>
          </DrawerHeader>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6">
            {(storageError || actionError) && (
              <p role="alert" className="rounded-xl border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
                {storageError ?? actionError}
              </p>
            )}
            {!deliverySupported && entries.length > 0 && (
              <p role="status" className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-950 dark:text-amber-100">
                {WORKOUT_DELIVERY_PAUSED_MESSAGE}
              </p>
            )}
            {quarantined.length > 0 && (
              <section className="mt-3" aria-labelledby="unreadable-equipment-setups">
                <h3 id="unreadable-equipment-setups" className="text-sm font-medium">
                  Choices we couldn&apos;t read
                </h3>
                <p className="mt-1 text-xs text-muted-foreground">
                  Their details stay hidden. You can&apos;t discard one while a
                  set or later choice still uses it.
                </p>
                <ol className="mt-3 flex flex-col gap-3">
                  {quarantined.map((entry, index) => (
                    <li key={entry.quarantineKey} className="rounded-xl border border-destructive/30 p-3">
                      <Badge variant="destructive">Can&apos;t read choice {index + 1}</Badge>
                      <p className="mt-2 text-sm">{entry.reason}</p>
                      <div className="mt-3 flex flex-wrap gap-2">
                        {confirmQuarantine === entry ? (
                          <>
                            <Button type="button" size="sm" variant="destructive" onClick={() => void discardQuarantine(entry)}>
                              Discard saved choice
                            </Button>
                            <Button type="button" size="sm" variant="ghost" onClick={() => setConfirmQuarantine(null)}>
                              Keep it
                            </Button>
                          </>
                        ) : (
                          <Button type="button" size="sm" variant="ghost" onClick={() => setConfirmQuarantine(entry)}>
                            <Trash2 className="size-3.5" /> Discard
                          </Button>
                        )}
                      </div>
                    </li>
                  ))}
                </ol>
              </section>
            )}
            <ol className="mt-3 flex flex-col gap-3" aria-label="Unsaved equipment setups">
              {entries.map((entry, index) => (
                <li key={entry.clientKey} className="rounded-xl border p-3">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <Badge variant={entry.status === "needs_attention" ? "destructive" : "secondary"}>
                      {entry.status === "needs_attention"
                        ? "Save failed"
                        : !deliverySupported
                          ? "Saving paused"
                        : index === 0 ? "Saving" : "Waiting its turn"}
                    </Badge>
                    <span>{entry.equipmentLabel ?? "Equipment setup"}</span>
                  </div>
                  {entry.lastError && (
                    <p className="mt-2 text-xs text-amber-800 dark:text-amber-300">{entry.lastError}</p>
                  )}
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button type="button" size="sm" variant="outline" disabled={!deliverySupported} onClick={async () => {
                      const result = await recoverDeviceSave({ kind: "selection", entry }, "retry");
                      if (!result.ok) setActionError(result.reason);
                      else onWake();
                    }}>
                      <RotateCcw className="size-3.5" /> Try now
                    </Button>
                    {confirmRemove === entry ? (
                      <>
                        <Button type="button" size="sm" variant="destructive" onClick={() => void discard(entry)}>
                          Discard choice
                        </Button>
                        <Button type="button" size="sm" variant="ghost" onClick={() => setConfirmRemove(null)}>
                          Keep it
                        </Button>
                      </>
                    ) : (
                      <Button type="button" size="sm" variant="ghost" onClick={() => setConfirmRemove(entry)}>
                        <Trash2 className="size-3.5" /> Remove
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ol>
          </div>
      </DrawerContent>
    </Drawer>
  );
}

export function WorkoutSetOutboxTray({
  ownerId,
  entries,
  quarantined,
  storageError,
  deliverySupported = true,
  onWake,
}: {
  ownerId: string;
  entries: WorkoutSetOutboxEntry[];
  quarantined: QuarantinedWorkoutSetOutboxEntry[];
  storageError: string | null;
  deliverySupported?: boolean;
  onWake: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState<(typeof entries)[number] | null>(null);
  const [confirmQuarantine, setConfirmQuarantine] =
    useState<QuarantinedWorkoutSetOutboxEntry | null>(null);
  const [quarantineError, setQuarantineError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const confirmQuarantineButtonRef = useRef<HTMLButtonElement>(null);
  const quarantineDiscardButtonRefs = useRef(
    new Map<string, HTMLButtonElement>()
  );
  const restoreQuarantineFocusKeyRef = useRef<string | null>(null);
  const attentionCount = entries.filter(
    (entry) => entry.status === "needs_attention"
  ).length + quarantined.length;
  const hasAttemptedQueuedSet = entries.some(
    (entry) => entry.status === "queued" && entry.attemptCount > 0,
  );

  useEffect(() => {
    if (confirmQuarantine) {
      confirmQuarantineButtonRef.current?.focus();
      return;
    }
    const restoreKey = restoreQuarantineFocusKeyRef.current;
    if (restoreKey) {
      quarantineDiscardButtonRefs.current.get(restoreKey)?.focus();
      restoreQuarantineFocusKeyRef.current = null;
    }
  }, [confirmQuarantine]);

  if (entries.length === 0 && quarantined.length === 0 && !storageError) return null;

  async function discard(entry: WorkoutSetOutboxEntry) {
    setActionError(null);
    const removed = await recoverDeviceSave({ kind: "set", entry }, "discard");
    if (!removed.ok) {
      setActionError(removed.reason);
      return;
    }
    setConfirmRemove(null);
  }

  async function discardQuarantine(entry: QuarantinedWorkoutSetOutboxEntry) {
    setQuarantineError(null);
    const removed = await discardQuarantinedWorkoutSet(
      entry.quarantineKey,
      entry.raw,
      ownerId,
    );
    if (!removed.ok) {
      setQuarantineError(removed.reason);
      return;
    }
    setConfirmQuarantine(null);
    onWake();
  }

  function keepQuarantine(entry: QuarantinedWorkoutSetOutboxEntry) {
    restoreQuarantineFocusKeyRef.current = entry.quarantineKey;
    setConfirmQuarantine(null);
  }

  function handleOpenChange(nextOpen: boolean) {
    setOpen(nextOpen);
    if (!nextOpen) {
      restoreQuarantineFocusKeyRef.current = null;
      setConfirmQuarantine(null);
      setQuarantineError(null);
      setActionError(null);
    }
  }

  return (
    <Drawer open={open} onOpenChange={handleOpenChange} showSwipeHandle>
      <DrawerTrigger
        render={
          <Button
            type="button"
            size="touch"
            variant={
              attentionCount > 0 || storageError ? "destructive" : "secondary"
            }
            className="max-w-full shadow-sm"
            aria-label="Open sets waiting to save"
            id="review-workout-set-copies"
          />
        }
      >
        {attentionCount > 0 || storageError ? (
          <AlertTriangle className="size-4" />
        ) : (
          <CloudUpload className="size-4" />
        )}
        {storageError
          ? "Sets need attention"
          : attentionCount > 0
            ? "Sets need attention"
            : !deliverySupported && entries.length > 0
              ? "Saving paused"
          : hasAttemptedQueuedSet
            ? `${entries.length} set${entries.length === 1 ? "" : "s"} waiting to retry`
            : `${entries.length} set${entries.length === 1 ? "" : "s"} saving`}
      </DrawerTrigger>
      <DrawerContent className="[--drawer-content-max-height:calc(100dvh-2rem)]">
          <DrawerHeader>
            <DrawerTitle>Sets waiting to save</DrawerTitle>
            <DrawerDescription>
              Sets stay here and save in order for each exercise. Save or
              discard each one before finishing your workout.
            </DrawerDescription>
          </DrawerHeader>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6">
            {storageError && (
              <p role="alert" className="rounded-xl border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
                {storageError}
              </p>
            )}
            {quarantineError && (
              <p role="alert" className="mt-3 rounded-xl border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
                {quarantineError}
              </p>
            )}
            {actionError && (
              <p role="alert" className="mt-3 rounded-xl border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
                {actionError}
              </p>
            )}
            {!deliverySupported && entries.length > 0 && (
              <p role="status" className="mt-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-950 dark:text-amber-100">
                {WORKOUT_DELIVERY_PAUSED_MESSAGE}
              </p>
            )}
            {quarantined.length > 0 && (
              <section className="mt-3" aria-labelledby="unreadable-workout-sets">
                <h3 id="unreadable-workout-sets" className="text-sm font-medium">
                  Sets we couldn&apos;t read
                </h3>
                <p className="mt-1 text-xs text-muted-foreground">
                  We can&apos;t save these automatically, so their details stay
                  hidden. You can keep or discard them.
                </p>
                <ol className="mt-3 flex flex-col gap-3">
                  {quarantined.map((entry, index) => (
                    <li key={entry.quarantineKey} className="rounded-xl border border-destructive/30 p-3">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        <Badge variant="destructive">Can&apos;t read</Badge>
                        <span>Saved copy {index + 1}</span>
                      </div>
                      <p className="mt-2 text-sm">{entry.reason}</p>
                      <div className="mt-3 flex flex-wrap gap-2">
                        {confirmQuarantine === entry ? (
                          <>
                            <p role="alert" className="basis-full text-sm font-medium">
                              Discard this saved copy?
                            </p>
                            <Button
                              ref={confirmQuarantineButtonRef}
                              type="button"
                              size="sm"
                              variant="destructive"
                              onClick={() =>
                                void discardQuarantine(confirmQuarantine)
                              }
                            >
                              Discard saved copy
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              onClick={() => keepQuarantine(entry)}
                            >
                              Keep it
                            </Button>
                          </>
                        ) : (
                          <Button
                            ref={(node) => {
                              if (node) {
                                quarantineDiscardButtonRefs.current.set(
                                  entry.quarantineKey,
                                  node
                                );
                              } else {
                                quarantineDiscardButtonRefs.current.delete(
                                  entry.quarantineKey
                                );
                              }
                            }}
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => {
                              setQuarantineError(null);
                              setConfirmQuarantine(entry);
                            }}
                          >
                            <Trash2 className="size-3.5" /> Discard
                          </Button>
                        )}
                      </div>
                    </li>
                  ))}
                </ol>
              </section>
            )}
            <ol className="flex flex-col gap-3" aria-label="Unsaved workout sets">
              {entries.map((entry, index) => (
                <li key={entry.clientKey} className="rounded-xl border p-3">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <Badge
                      variant={
                        entry.status === "needs_attention"
                          ? "destructive"
                          : "secondary"
                      }
                    >
                      {entry.status === "needs_attention"
                        ? "Save failed"
                        : !deliverySupported
                          ? "Saving paused"
                        : index === 0
                          ? entry.attemptCount > 0
                            ? "Waiting to retry"
                            : "Saving"
                          : "Waiting its turn"}
                    </Badge>
                    <span>
                      {formatRetainedWorkout(entry)} · {entry.exerciseName} · set{" "}
                      {entry.setNo}
                    </span>
                  </div>
                  <p className="mt-2 text-sm">
                    {formatRetainedMeasurement(entry)}
                    {formatRetainedContext(entry)}
                  </p>
                  {entry.lastError && (
                    <p className="mt-2 text-xs text-amber-800 dark:text-amber-300">
                      {entry.lastError}
                    </p>
                  )}
                  {entry.orderBlocker && (
                    <p className="mt-2 text-sm font-medium">
                      Required first: {entry.orderBlocker.label}. Retry unlocks
                      after that {entry.orderBlocker.kind === "day_warmup"
                        ? "warm-up"
                        : entry.orderBlocker.kind === "exercise_warmup"
                          ? "preparation set"
                        : "set"} is completed or skipped.
                    </p>
                  )}
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Link
                      href={entry.orderBlocker
                        ? entry.orderBlocker.kind === "day_warmup" ||
                            entry.orderBlocker.kind === "exercise_warmup"
                          ? `/session/${entry.sessionId}#warmup-occurrence-${entry.orderBlocker.occurrenceId}`
                          : `/session/${entry.sessionId}#${entry.orderBlocker.isAddedSet ? "added-set-entry" : "set-entry"}-${entry.orderBlocker.sessionExerciseId}-${entry.orderBlocker.occurrenceId}`
                        : `/session/${entry.sessionId}#retained-set-${entry.clientKey}`}
                      onClick={(event) => {
                        const drawer = event.currentTarget.closest('[role="dialog"]');
                        const sameWorkout = window.location.pathname === `/session/${entry.sessionId}`;
                        if (sameWorkout) {
                          event.preventDefault();
                          window.history.replaceState(
                            window.history.state,
                            "",
                            event.currentTarget.getAttribute("href") ??
                              window.location.href,
                          );
                        }
                        handleOpenChange(false);
                        if (sameWorkout) {
                          let remainingFrames = 120;
                          const revealAfterDrawerCloses = () => {
                            if (drawer?.isConnected && remainingFrames > 0) {
                              remainingFrames -= 1;
                              window.requestAnimationFrame(revealAfterDrawerCloses);
                              return;
                            }
                            if (window.location.pathname !== `/session/${entry.sessionId}`) return;
                            window.dispatchEvent(entry.orderBlocker
                              ? new Event("hashchange")
                              : new CustomEvent(REVIEW_WORKOUT_SET_COPY, { detail: entry.clientKey }));
                          };
                          window.requestAnimationFrame(revealAfterDrawerCloses);
                        }
                      }}
                      aria-label={entry.orderBlocker
                        ? `Go to required ${entry.orderBlocker.label}`
                        : `Return to ${entry.exerciseName} set ${entry.setNo}`}
                      className={buttonVariants({
                        size: "touch",
                        variant: "outline",
                      })}
                    >
                      <ArrowLeft className="size-3.5" /> {entry.orderBlocker
                        ? entry.orderBlocker.kind === "day_warmup"
                          ? "Go to warm-up"
                          : entry.orderBlocker.kind === "exercise_warmup"
                            ? "Go to preparation set"
                          : "Go to required set"
                        : "Return to exercise"}
                    </Link>
                    {!entry.orderBlocker &&
                      entry.reviewRequired !== "stale_occurrence" && (
                      <Button
                        type="button"
                        size="touch"
                        variant="outline"
                        disabled={!deliverySupported}
                        onClick={async () => {
                          const result = await recoverDeviceSave({ kind: "set", entry }, "retry");
                          if (!result.ok) setActionError(result.reason);
                          else onWake();
                        }}
                      >
                        <RotateCcw className="size-3.5" /> Retry save
                      </Button>
                    )}
                    {confirmRemove === entry ? (
                      <Button
                        type="button"
                        size="touch"
                        variant="destructive"
                        onClick={() => void discard(entry)}
                      >
                        Discard device copy
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        size="touch"
                        variant="ghost"
                        onClick={() => setConfirmRemove(entry)}
                      >
                        <Trash2 className="size-3.5" /> Discard device copy
                      </Button>
                    )}
                  </div>
                  {confirmRemove === entry && (
                    <p className="mt-2 text-xs text-destructive">
                      If your connection dropped, try again first. Discarding
                      removes this unsaved copy from this device. If it had
                      already saved, it may show up after you refresh.
                    </p>
                  )}
                </li>
              ))}
            </ol>
          </div>
      </DrawerContent>
    </Drawer>
  );
}
