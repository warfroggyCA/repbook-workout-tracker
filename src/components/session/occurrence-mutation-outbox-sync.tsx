"use client";

import { matchesDeviceSave, recoverDeviceSave } from "@/lib/device-save-recovery";
import { toast } from "sonner";
import { deliverNextWorkoutCommand, wakeWorkoutCommandQueue } from "@/lib/workout-command-queue";

import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AlertTriangle, CloudUpload, RotateCcw, Trash2 } from "lucide-react";
import { mutateOccurrence } from "@/app/actions/sessions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import {
  reviewUnreadableOccurrenceMutationOutbox,
  deferOccurrenceMutationForUpdateUnlocked,
  getOccurrenceMutationOutboxServerSnapshot,
  getOccurrenceMutationOutboxSnapshot,
  markOccurrenceMutationNeedsAttentionUnlocked,
  markOccurrenceMutationTransientFailureUnlocked,
  publishOccurrenceMutationOutboxEvent,
  removeOccurrenceMutationUnlocked,
  subscribeToOccurrenceMutationOutbox,
  withOccurrenceMutationOutboxLock,
  type OccurrenceMutationOutboxEntry,
} from "@/lib/occurrence-mutation-outbox";
import {
  DOCUMENT_ACTION_DEADLINE_MS,
  deploymentRecoveryRequired,
  isDocumentActionTimeout,
  reportDocumentActionTimeout,
  reportDeploymentMismatch,
  withDocumentActionDeadline,
} from "@/lib/deployment-recovery";
import { OCCURRENCE_OUTBOX_OFFSET_CLASS_NAME } from "@/lib/active-workout-layout";

const activeOwners = new Set<string>();
const pendingOwnerWakes = new Set<string>();
const TRANSIENT_FAILURE =
  "We couldn't save this yet. We'll keep trying when you're back online.";
const TIMED_OUT_FAILURE =
  "Repbook did not confirm this workout change in time. It is safe on this device. Reload and retry safely.";
const UPDATED_APP_FAILURE =
  "Repbook was updated. This workout change is safe on this device and will retry after you reload.";

function operationLabel(operation: OccurrenceMutationOutboxEntry["operation"]) {
  if (operation === "complete") return "Mark done";
  if (operation === "skip") return "Skip";
  if (operation === "restore") return "Restore";
  return "Update note";
}

export async function syncNextOccurrenceMutation(
  ownerId: string,
  drainDepth = 0,
  actionDeadlineMs = DOCUMENT_ACTION_DEADLINE_MS,
) {
  if (deploymentRecoveryRequired()) return;
  if (activeOwners.has(ownerId)) {
    pendingOwnerWakes.add(ownerId);
    return;
  }
  activeOwners.add(ownerId);
  let queuedWake = false;
  try {
    await deliverNextWorkoutCommand(ownerId, command => command.kind === "occurrence", async (command, canDispatch) => {
      const entry = await withOccurrenceMutationOutboxLock(() =>
        canDispatch() && command.kind === "occurrence" && matchesDeviceSave(command) ? command.entry : null
      );
      if (!entry || entry.clientKey !== command.entry.clientKey || !canDispatch()) {
        return;
      }
      publishOccurrenceMutationOutboxEvent({
        type: "saving",
        clientKey: entry.clientKey,
        sessionId: entry.sessionId,
        retrying: entry.attemptCount > 0 || entry.lastAttemptAtISO != null,
      });
      try {
        const result = await withDocumentActionDeadline(
          mutateOccurrence({
            occurrenceId: entry.occurrenceId,
            clientKey: entry.clientKey,
            expectedRevision: entry.expectedRevision,
            operation: entry.operation,
            reason: entry.reason,
            ...(entry.reasonCode == null
              ? {}
              : { reasonCode: entry.reasonCode }),
            note: entry.note,
          }),
          actionDeadlineMs,
        );
        await withOccurrenceMutationOutboxLock(() => {
          if (!matchesDeviceSave(command)) return;
          if (result.outcome === "saved" || result.outcome === "replayed") {
            const removed = removeOccurrenceMutationUnlocked(entry.clientKey);
            if (!removed.ok) {
              markOccurrenceMutationNeedsAttentionUnlocked(
                entry.clientKey,
                removed.reason,
              );
              return;
            }
            publishOccurrenceMutationOutboxEvent({
              type: "saved",
              clientKey: entry.clientKey,
              sessionId: entry.sessionId,
              occurrence: result.occurrence,
            });
            return;
          }
          const reason =
            result.outcome === "workout_not_active"
              ? "This workout has ended. Check this change before removing it."
              : result.outcome === "not_found"
                ? "We couldn't find this workout item."
                : result.outcome === "equipment_reason_unverified"
                  ? "Repbook could not verify that equipment was unavailable or incompatible. Review this skip before retrying."
                  : result.outcome === "equipment_source_conflict"
                    ? "Your available equipment changed before this skip was saved. Review the current setup before retrying."
                : "This item changed somewhere else before your update was saved.";
          markOccurrenceMutationNeedsAttentionUnlocked(entry.clientKey, reason);
          publishOccurrenceMutationOutboxEvent({
            type: "failed",
            clientKey: entry.clientKey,
            sessionId: entry.sessionId,
          });
        });
      } catch (error) {
        const timedOut = isDocumentActionTimeout(error);
        if (timedOut) reportDocumentActionTimeout();
        const deploymentMismatch = !timedOut && reportDeploymentMismatch(error);
        const failed = await withOccurrenceMutationOutboxLock(() => {
          if (!matchesDeviceSave(command)) return false;
          if (deploymentMismatch) {
            deferOccurrenceMutationForUpdateUnlocked(entry.clientKey, UPDATED_APP_FAILURE);
          } else {
            markOccurrenceMutationTransientFailureUnlocked(
              entry.clientKey,
              timedOut ? TIMED_OUT_FAILURE : TRANSIENT_FAILURE,
            );
          }
          return true;
        });
        if (!failed) return;
        publishOccurrenceMutationOutboxEvent({
          type: "failed",
          clientKey: entry.clientKey,
          sessionId: entry.sessionId,
        });
      }
    });
  } finally {
    queuedWake = pendingOwnerWakes.delete(ownerId);
    activeOwners.delete(ownerId);
  }
  if (queuedWake && drainDepth < 100) {
    await syncNextOccurrenceMutation(
      ownerId,
      drainDepth + 1,
      actionDeadlineMs,
    );
  }
}

export function OccurrenceMutationOutboxSync({ ownerId }: { ownerId: string }) {
  const snapshot = useSyncExternalStore(
    subscribeToOccurrenceMutationOutbox,
    getOccurrenceMutationOutboxSnapshot,
    getOccurrenceMutationOutboxServerSnapshot,
  );
  const entries = useMemo(
    () => snapshot.entries.filter((entry) => entry.ownerId === ownerId),
    [ownerId, snapshot.entries],
  );
  const wake = wakeWorkoutCommandQueue;

  return (
    <OccurrenceMutationOutboxTray
      key={ownerId}
      ownerId={ownerId}
      entries={entries}
      storageError={snapshot.error}
      onWake={wake}
    />
  );
}

export function OccurrenceMutationOutboxTray({
  ownerId,
  entries,
  storageError,
  onWake,
}: {
  ownerId: string;
  entries: OccurrenceMutationOutboxEntry[];
  storageError: string | null;
  onWake: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState<(typeof entries)[number] | null>(null);
  const [review, setReview] = useState<ReturnType<typeof reviewUnreadableOccurrenceMutationOutbox>>(null);
  const [discardFailed, setDiscardFailed] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const pendingDiscard = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => pendingDiscard.current?.abort(), [ownerId]);
  const attentionCount = entries.filter(
    (entry) => entry.status === "needs_attention",
  ).length;
  if (entries.length === 0 && !storageError) return null;

  async function discard(entry: OccurrenceMutationOutboxEntry) {
    const removed = await recoverDeviceSave({ kind: "occurrence", entry }, "discard");
    if (!removed.ok) toast.error(removed.reason);
    setConfirmRemove(null);
  }

  return (
    <>
      <Button
        type="button"
        variant={attentionCount > 0 || storageError ? "destructive" : "secondary"}
        className={`fixed left-3 z-30 min-h-11 max-w-[calc(100vw-1.5rem)] shadow-lg ${OCCURRENCE_OUTBOX_OFFSET_CLASS_NAME}`}
        onClick={() => setOpen(true)}
        aria-label="Open unsaved workout changes"
        id="review-workout-change-copies"
      >
        {attentionCount > 0 || storageError ? (
          <AlertTriangle className="size-4" />
        ) : (
          <CloudUpload className="size-4" />
        )}
        {storageError || attentionCount > 0
          ? "Workout changes need attention"
          : `${entries.length} change${entries.length === 1 ? "" : "s"} on this device`}
      </Button>
      <Drawer open={open} onOpenChange={(next) => {
        if (!next) pendingDiscard.current?.abort();
        setOpen(next);
        setReview(null);
        setDiscardFailed(false);
      }} showSwipeHandle>
        <DrawerContent className="[--drawer-content-max-height:calc(100dvh-2rem)]">
          <DrawerHeader>
            <DrawerTitle>Workout-item device copies</DrawerTitle>
            <DrawerDescription>
              If you lose your connection, these changes stay here and try
              again. Retry save or discard each identified copy before
              finishing its workout.
            </DrawerDescription>
          </DrawerHeader>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6">
            {storageError && (
              <div role="alert" className="rounded-xl border border-destructive/40 p-3 text-sm">
                <p>{storageError}</p>
                {discardFailed && (
                  <p className="mt-2">Nothing was discarded. The copies changed or Repbook couldn’t confirm they all belong to you. Keep this browser’s data.</p>
                )}
                {review ? (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <p className="basis-full font-medium">
                      {review.count === 1 ? "Discard this workout change?" : `Discard all ${review.count} workout changes in this queue?`}{" "}
                      You’ll lose any unsaved changes. This can’t be undone.
                    </p>
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      className="min-h-11"
                      disabled={discarding}
                      onClick={async () => {
                        if (pendingDiscard.current) return;
                        const controller = new AbortController();
                        pendingDiscard.current = controller;
                        setDiscarding(true);
                        const removed = await review.discard(controller.signal);
                        pendingDiscard.current = null;
                        setDiscarding(false);
                        if (controller.signal.aborted) return;
                        setReview(null);
                        setDiscardFailed(!removed);
                        onWake();
                      }}
                    >
                      <Trash2 className="size-4" /> Discard unreadable device queue
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="min-h-11"
                      disabled={discarding}
                      onClick={() => setReview(null)}
                    >
                      Keep it
                    </Button>
                  </div>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="mt-3 min-h-11"
                    disabled={discarding}
                    onClick={() => {
                      const next = reviewUnreadableOccurrenceMutationOutbox(ownerId);
                      setReview(next);
                      setDiscardFailed(!next);
                    }}
                  >
                    Review unreadable device queue
                  </Button>
                )}
              </div>
            )}
            <ol className="mt-3 flex flex-col gap-3">
              {entries.map((entry) => (
                <li key={entry.clientKey} className="rounded-xl border p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-medium">{entry.label}</p>
                    <Badge variant={entry.status === "needs_attention" ? "destructive" : "secondary"}>
                      {entry.status === "needs_attention" ? "Needs attention" : "Saving"}
                    </Badge>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {operationLabel(entry.operation)}
                  </p>
                  {entry.lastError && (
                    <p role="alert" className="mt-2 text-sm text-destructive">
                      {entry.lastError}
                    </p>
                  )}
                  <div className="mt-3 flex flex-wrap gap-2">
                    {entry.status === "needs_attention" && (
                      <Button
                        type="button"
                        size="sm"
                        className="min-h-11"
                        variant="outline"
                        onClick={async () => {
                          const result = await recoverDeviceSave({ kind: "occurrence", entry }, "retry");
                          if (!result.ok) toast.error(result.reason);
                          else onWake();
                        }}
                      >
                        <RotateCcw className="size-4" /> Retry save
                      </Button>
                    )}
                    {confirmRemove === entry ? (
                      <>
                        <Button type="button" size="sm" className="min-h-11" variant="destructive" onClick={() => void discard(entry)}>
                          Discard device copy
                        </Button>
                        <Button type="button" size="sm" className="min-h-11" variant="ghost" onClick={() => setConfirmRemove(null)}>
                          Keep it
                        </Button>
                      </>
                    ) : (
                      <Button type="button" size="sm" className="min-h-11" variant="ghost" onClick={() => setConfirmRemove(entry)}>
                        <Trash2 className="size-4" /> Review device copy
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </DrawerContent>
      </Drawer>
    </>
  );
}
