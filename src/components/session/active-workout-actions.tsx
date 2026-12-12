"use client";

import { useState, useSyncExternalStore, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  deploymentRecoveryRequired,
  isDocumentActionTimeout,
  reportDeploymentMismatch,
  reportDocumentActionTimeout,
  withDocumentActionDeadline,
} from "@/lib/deployment-recovery";
import { abandonSession } from "@/app/actions/sessions";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  getWorkoutSetOutboxServerSnapshot,
  getWorkoutSetOutboxSnapshot,
  subscribeToWorkoutSetOutbox,
  withOutboxLock,
  withWorkoutCommandDeliveryLock,
} from "@/lib/workout-set-outbox";
import {
  getOccurrenceMutationOutboxServerSnapshot,
  getOccurrenceMutationOutboxSnapshot,
  subscribeToOccurrenceMutationOutbox,
  withOccurrenceMutationOutboxLock,
} from "@/lib/occurrence-mutation-outbox";
import { sessionScopedDeviceCopies } from "@/lib/session-runner";
import { captureDeviceSession } from "@/lib/device-session";
import { finishRecoveryKeys } from "@/lib/workout-finish-recovery";
import {
  activeWorkoutDiscardDialogOpenState,
  discardSessionCopiesAndAbandon,
} from "@/lib/active-workout-discard";

export function ActiveWorkoutDiscard({
  ownerId,
  sessionId,
  sessionName,
  triggerLabel = "Discard this workout",
  onBeforeDiscard,
  onDiscardingChange,
}: {
  ownerId: string;
  sessionId: string;
  sessionName: string;
  triggerLabel?: string;
  onBeforeDiscard?: () => void | Promise<void>;
  onDiscardingChange?: (discarding: boolean) => void;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [discardError, setDiscardError] = useState<string | null>(null);
  const [check, setCheck] = useState<{
    ownerId: string;
    sessionId: string;
    reason: string;
  } | null>(null);
  const checkReason = check?.ownerId === ownerId && check.sessionId === sessionId
    ? check.reason
    : null;
  const [pending, startTransition] = useTransition();
  const outbox = useSyncExternalStore(
    subscribeToWorkoutSetOutbox,
    getWorkoutSetOutboxSnapshot,
    getWorkoutSetOutboxServerSnapshot
  );
  const occurrenceOutbox = useSyncExternalStore(
    subscribeToOccurrenceMutationOutbox,
    getOccurrenceMutationOutboxSnapshot,
    getOccurrenceMutationOutboxServerSnapshot,
  );
  const scopedCopies = sessionScopedDeviceCopies({
    ownerId,
    sessionId,
    setCopies: outbox.entries,
    occurrenceCopies: occurrenceOutbox.entries,
  });
  const [reviewed, setReviewed] = useState<(
    typeof scopedCopies & { finishCopies: (string | null)[] }
  ) | null>(null);
  const retainedEntries = scopedCopies.setCopies;
  const retainedSets = retainedEntries.length;
  const quarantinedCopies = outbox.quarantined.length;
  const retainedOccurrenceEntries = scopedCopies.occurrenceCopies;
  const retainedOccurrenceChanges = retainedOccurrenceEntries.length;
  const otherIdentifiedCopies =
    outbox.entries.length - retainedEntries.length +
    occurrenceOutbox.entries.length - retainedOccurrenceEntries.length;
  const unreadableOccurrenceChanges = occurrenceOutbox.error != null;
  const scopedDeviceCopiesRemain =
    retainedSets > 0 ||
    retainedOccurrenceChanges > 0;
  const unscopableCopiesRemain =
    otherIdentifiedCopies > 0 ||
    quarantinedCopies > 0 ||
    outbox.error != null ||
    unreadableOccurrenceChanges;

  // Exit must always be reachable. When unsent set copies remain, the user can
  // explicitly discard them and abandon instead of being trapped. This is a
  // deliberate, confirmed removal of device-only copies — nothing is dropped
  // silently, and the server marks any pending occurrences as abandoned rather
  // than performed.
  function confirmDiscard() {
    if (pending || !reviewed || checkReason) return;
    // Pause guidance before the transition can end the workout. A confirmed
    // discard stays paused through navigation, even if local cleanup failed.
    onDiscardingChange?.(true);
    startTransition(discardCopiesAndAbandon);
  }

  async function discardCopiesAndAbandon() {
    if (!reviewed) return;
    const stillCurrent = captureDeviceSession();
    setDiscardError(null);
    let result: Awaited<ReturnType<typeof discardSessionCopiesAndAbandon>>;
    try {
      const discard = () => withOutboxLock(() =>
        withOccurrenceMutationOutboxLock(() =>
          discardSessionCopiesAndAbandon({
            storage: window.localStorage,
            ownerId,
            sessionId,
            reviewed,
            stillCurrent,
            abandon: async () => {
              if (deploymentRecoveryRequired()) return { ok: false };
              try {
                return await withDocumentActionDeadline(abandonSession(sessionId));
              } catch (error) {
                if (isDocumentActionTimeout(error)) reportDocumentActionTimeout();
                else reportDeploymentMismatch(error);
                return { ok: false };
              }
            },
          }),
        ),
      );
      result = reviewed.setCopies.length || reviewed.occurrenceCopies.length
        ? (await withWorkoutCommandDeliveryLock(ownerId, discard)) ?? {
            ok: false,
            reason: "This browser cannot safely coordinate device saves across tabs.",
          }
        : await discard();
    } catch {
      result = {
        ok: false,
        reason:
          "Repbook could not safely open the device copies. Nothing was discarded.",
      };
    }
    if (!stillCurrent()) return;
    if (!result.ok) {
      if ("checkWorkout" in result) {
        // The original confirmation cannot authorize another attempt. Leave
        // any unsent work alone and let a fresh page resolve this session.
        setReviewed(null);
        setCheck({ ownerId, sessionId, reason: result.reason });
        return;
      }
      if (!result.ended) {
        onDiscardingChange?.(false);
        setDiscardError(result.reason);
        return;
      }
      // The server closed the workout. Do not offer to resume or silently
      // discard a changed device copy after a partial cleanup.
      toast.error(result.reason, { duration: Infinity, closeButton: true });
    }
    try {
      await onBeforeDiscard?.();
    } catch {
      // Navigation follows the authoritative server result; a stale local
      // rest timer must not keep the user inside a workout that has ended.
    }
    if (!stillCurrent()) return;
    router.replace("/today");
    router.refresh();
  }

  if (checkReason) {
    return (
      <Dialog
        open={open}
        onOpenChange={(next) => {
          onDiscardingChange?.(next);
          setOpen(next);
        }}
      >
        <DialogTrigger render={<Button type="button" variant="outline" className="min-h-11 w-full" />}>
          Check workout status
        </DialogTrigger>
        <DialogContent showCloseButton={false} className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Check {sessionName}</DialogTitle>
            <DialogDescription role="alert">{checkReason}</DialogDescription>
          </DialogHeader>
          <p className="text-sm">
            Open this workout in a new tab. If it ended, you’ll see it in History.
            The new tab won’t include edits you haven’t logged.
          </p>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" className="min-h-11" />}>
              Close
            </DialogClose>
            <a
              href={`/session/${sessionId}`}
              target="_blank"
              rel="noopener noreferrer"
              className={buttonVariants({ className: "min-h-11" })}
            >
              Check workout
            </a>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(requestedOpen) => {
        if (!pending) {
          setDiscardError(null);
          try {
            setReviewed(requestedOpen ? {
              ...scopedCopies,
              finishCopies: finishRecoveryKeys(ownerId, sessionId).map((key) => window.localStorage.getItem(key)),
            } : null);
          } catch {
            setReviewed(null);
            setDiscardError("Repbook couldn’t check your finish details. Close this dialog and try again.");
          }
        }
        setOpen((currentOpen) =>
          activeWorkoutDiscardDialogOpenState({
            currentOpen,
            requestedOpen,
            pending,
          }),
        );
      }}
    >
      <DialogTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            className="h-auto min-h-11 w-full whitespace-normal py-2 text-destructive hover:bg-destructive/10 hover:text-destructive"
          />
        }
      >
        <Trash2 className="size-4" /> {triggerLabel}
      </DialogTrigger>
      <DialogContent
        showCloseButton={!pending}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto [&_button]:min-h-11 [&_button]:min-w-11"
      >
        <DialogHeader>
          <DialogTitle>Discard {sessionName}?</DialogTitle>
          <DialogDescription>
            This ends the workout. Saved sets stay in History, but you cannot resume it. Any unsaved sets or workout changes identified for this workout will be permanently deleted from this device.
          </DialogDescription>
        </DialogHeader>
        {reviewed?.finishCopies.some((copy) => copy != null) && (
          <p role="alert" className="ui-state p-3 text-sm" data-ui-state="attention">
            This device has finish details for this workout. Resume to check them first.
            Discarding ends the workout without saving those details. The copy stays on this device.
          </p>
        )}
        {scopedDeviceCopiesRemain && (
          <p
            role="alert"
            className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-900 dark:text-amber-200"
          >
            {retainedSets > 0 &&
              `${retainedSets} logged set ${retainedSets === 1 ? "copy is" : "copies are"} still waiting to sync. `}
            {retainedOccurrenceChanges > 0 &&
              `${retainedOccurrenceChanges} warm-up or workout-item ${retainedOccurrenceChanges === 1 ? "change is" : "changes are"} still waiting to sync. `}
            If you can, resume the workout to retry syncing them first.
            Otherwise you can discard only this workout&apos;s identified device
            copies and abandon anyway. They will be permanently removed and
            will not appear in history.
          </p>
        )}
        {unscopableCopiesRemain && (
          <p
            role="note"
            className="rounded-lg border border-sky-500/40 bg-sky-500/10 p-3 text-sm text-sky-950 dark:text-sky-100"
          >
            {quarantinedCopies > 0 &&
              `${quarantinedCopies} unreadable set ${quarantinedCopies === 1 ? "copy may" : "copies may"} belong to this or another workout. `}
            {otherIdentifiedCopies > 0 &&
              `${otherIdentifiedCopies} identified device ${otherIdentifiedCopies === 1 ? "copy belongs" : "copies belong"} to another workout or account. `}
            {outbox.error != null &&
              "The saved-set queue could not be read. "}
            {unreadableOccurrenceChanges &&
              "The workout-item queue could not be read. "}
            Repbook will keep these copies on this device. Abandoning this
            workout will not delete them; review them separately under the
            device-copy trays.
          </p>
        )}
        {discardError && (
          <p
            role="alert"
            className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
          >
            {discardError}
          </p>
        )}
        <DialogFooter>
          <DialogClose
            render={
              <Button type="button" variant="outline" disabled={pending} />
            }
          >
            Keep workout
          </DialogClose>
          {scopedDeviceCopiesRemain ? (
            <Button
              type="button"
              variant="destructive"
              className="h-auto min-h-11 whitespace-normal py-2 text-balance"
              disabled={pending || !reviewed}
              onClick={confirmDiscard}
            >
              {pending ? "Discarding…" : "Discard current device copies & abandon"}
            </Button>
          ) : (
            <Button
              type="button"
              variant="destructive"
              className="h-auto min-h-11 whitespace-normal py-2 text-balance"
              disabled={pending || !reviewed}
              onClick={confirmDiscard}
            >
              {pending ? "Discarding…" : "Confirm discard"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
