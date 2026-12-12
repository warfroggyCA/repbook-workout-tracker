"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { getContextualNoteOutboxSnapshot } from "@/lib/contextual-note-outbox";
import { getLiveCoachOutboxSnapshot } from "@/lib/live-coach-outbox";
import { matchesDeviceSave, recoverDeviceSave } from "@/lib/device-save-recovery";
import { deviceSaveDetails, deviceSaveState } from "@/lib/device-save-status";
import { subscribeToWorkoutSetOutboxStatus } from "@/lib/workout-set-outbox";
import {
  readWorkoutCommandQueue, subscribeToWorkoutCommandQueue,
  workoutCommandQueuePauseReason, type WorkoutCommand,
} from "@/lib/workout-command-queue";

function inspectQueue(ownerId: string) {
  const notes = getContextualNoteOutboxSnapshot(ownerId);
  const coach = getLiveCoachOutboxSnapshot();
  const warning = workoutCommandQueuePauseReason(ownerId) ??
    (notes.error || coach.error || notes.quarantined.length || coach.quarantined.length
      ? "Some device copies could not be checked. Keep this browser’s data and review the save warnings."
      : null);
  return { ownerId, items: readWorkoutCommandQueue(ownerId), warning, online: navigator.onLine };
}

function localTime(iso: string) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "Time unknown" : date.toLocaleString(undefined, {
    dateStyle: "medium", timeStyle: "short",
  });
}

export function DeviceSaves({ ownerId }: { ownerId: string }) {
  const [snapshot, setSnapshot] = useState<ReturnType<typeof inspectQueue> | null>(null);
  const [review, setReview] = useState<WorkoutCommand | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [problem, setProblem] = useState("");
  const [sending, setSending] = useState<string | null>(null);
  const actionPending = useRef(false);
  const origin = useRef<HTMLButtonElement | null>(null);
  const heading = useRef<HTMLHeadingElement | null>(null);
  const cancel = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const refresh = () => setSnapshot(inspectQueue(ownerId));
    const unsubscribe = subscribeToWorkoutCommandQueue(ownerId, refresh);
    // Disappearing from storage can also mean discard or another tab's edit.
    // Announce success only on a matching server acknowledgement.
    let pending: WorkoutCommand | undefined;
    const stopStatus = subscribeToWorkoutSetOutboxStatus((event) => {
      if (event?.type === "saving") {
        const match = readWorkoutCommandQueue(ownerId).find((item) =>
          item.kind === "set" && item.entry.clientKey === event.clientKey &&
          item.entry.sessionId === event.sessionId);
        if (match && matchesDeviceSave(match)) {
          pending = match;
          setSending(event.clientKey);
        }
        return;
      }
      if (!event || pending?.kind !== "set" || event.clientKey !== pending.entry.clientKey ||
          event.sessionId !== pending.entry.sessionId) return;
      const original = pending.entry;
      pending = undefined;
      setSending(null);
      if (event.type === "saved" && event.entry?.ownerId === ownerId &&
          JSON.stringify(event.entry) === JSON.stringify(original) &&
          (!original.occurrenceId || original.occurrenceId === event.occurrenceId) &&
          Number.isSafeInteger(event.occurrenceRevision) && event.occurrenceRevision > 0 &&
          typeof event.setId === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(event.setId)) {
        setNotice("Repbook confirmed " + original.exerciseName + " · Set " + original.setNo + ".");
      }
    });
    const frame = requestAnimationFrame(refresh);
    window.addEventListener("online", refresh);
    window.addEventListener("offline", refresh);
    window.addEventListener("pageshow", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      cancelAnimationFrame(frame);
      unsubscribe();
      stopStatus();
      window.removeEventListener("online", refresh);
      window.removeEventListener("offline", refresh);
      window.removeEventListener("pageshow", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [ownerId]);

  const view = snapshot?.ownerId === ownerId ? snapshot : null;
  const selected = review?.entry.ownerId === ownerId ? review : null;
  const details = selected && deviceSaveDetails(selected);
  const changed = selected && !view?.items.some((item) => item.kind === selected.kind &&
    item.entry.clientKey === selected.entry.clientKey && JSON.stringify(item) === JSON.stringify(selected));
  const isSending = (item: WorkoutCommand) =>
    deviceSaveState(item, item.kind === "set" && item.entry.clientKey === sending) === "Sending";
  const ambiguous = selected && "ambiguous" in selected && selected.ambiguous;
  const question = selected?.kind === "coach" && selected.entry.messageKind === "question";

  async function apply(action: "retry" | "discard") {
    if (!selected || ambiguous || actionPending.current || isSending(selected)) return;
    if (changed || !matchesDeviceSave(selected)) {
      setProblem("This copy changed. Close this review and check the current list.");
      return;
    }
    actionPending.current = true;
    setBusy(true);
    setProblem("");
    try {
      const outcome = await recoverDeviceSave(selected, action);
      if (!outcome.ok) {
        setProblem(outcome.reason);
        return;
      }
      setNotice(action === "discard" ? "Device copy discarded. Any saved record is unchanged."
        : "Retry requested. Check the original record for confirmation.");
      setReview(null);
    } catch {
      setProblem("Repbook couldn’t confirm that change. Check the current list before trying again.");
    } finally {
      actionPending.current = false;
      setBusy(false);
      setSnapshot(inspectQueue(ownerId));
    }
  }

  return (
    <section id="device-saves" aria-labelledby="device-saves-heading"
      className="ui-surface min-w-0 space-y-2 p-4 text-sm [overflow-wrap:anywhere]">
      <h2 ref={heading} tabIndex={-1} id="device-saves-heading" className="ui-section-title">
        Unfinished saves on this device
      </h2>
      <p className="text-muted-foreground">
        Sets, workout changes, equipment, notes and Coach messages in this browser.
        Drafts stay with the screen where you started them.
      </p>
      <div role="status" className="space-y-1">
        {notice && <p>{notice}</p>}
        {!view ? <p>Checking this device…</p> : (
          <>
            {!view.online && <p>Offline. Keep this browser’s data until you reconnect.</p>}
            {view.warning && <p className="font-medium">{view.warning}</p>}
            {!view.warning && view.items.length === 0 && <p>No unfinished saves found here.</p>}
          </>
        )}
      </div>
      {view && view.items.length > 0 && (
        <ul className="divide-y border-t">
          {view.items.map((item, index) => (
            <li key={item.kind + item.entry.clientKey + index}
              className="flex flex-wrap items-center justify-between gap-2 py-3">
              <div className="min-w-0 flex-1 basis-40">
                <div className="font-semibold">{deviceSaveDetails(item).title}</div>
                <div className="mt-1 text-muted-foreground">
                  {deviceSaveState(item, isSending(item))} · {localTime(item.entry.createdAtISO)}
                </div>
              </div>
              <Button type="button" size="touch" variant="outline"
                aria-label={"Review " + deviceSaveDetails(item).title}
                onClick={(event) => {
                  origin.current = event.currentTarget;
                  setNotice("");
                  setProblem("");
                  setConfirmDiscard(false);
                  setReview(item);
                }}>
                Review
              </Button>
            </li>
          ))}
        </ul>
      )}
      <Dialog open={!!selected} onOpenChange={(open) => { if (!open && !busy) setReview(null); }}>
        <DialogContent initialFocus={cancel} finalFocus={() => origin.current?.isConnected ? origin.current : heading.current}
          className="max-h-[90dvh] overflow-y-auto [overflow-wrap:anywhere]" showCloseButton={false}>
          {selected && details && (
            <>
              <DialogTitle>{confirmDiscard ? "Discard this device copy?" : details.title}</DialogTitle>
              <DialogDescription>
                {confirmDiscard ? details.title + " · " : ""}{localTime(selected.entry.createdAtISO)}
              </DialogDescription>
              {details.detail && <p className="whitespace-pre-wrap text-sm">{details.detail}</p>}
              {details.first && <p className="text-sm">{details.first}</p>}
              {ambiguous && <p role="alert">Two copies share the same reference. Keep both and check the save warning before trying again.</p>}
              {selected.entry.status === "syncing" && (
                <p>Waiting for confirmation. Reconnect and keep this copy until Repbook checks it.</p>
              )}
              {problem && <p role="alert">{problem}</p>}
              {changed ? <p role="status">This copy changed. Close this review and check the current list.</p>
                : confirmDiscard ? (
                  <p>This removes the copy from this browser. Unsaved work will be lost. It won’t undo a change already received by Repbook.</p>
                ) : (
                  <>
                    {question && <p>Retrying sends this question to Coach and can request an AI answer.</p>}
                    {details.href && (
                      <Button render={<Link href={details.href} prefetch={false} />} nativeButton={false}
                        variant="outline" size="touch">
                        {details.href === "/program" ? "Open Program" : "Open workout"}
                      </Button>
                    )}
                  </>
                )}
              <div className="flex flex-wrap gap-2">
                <Button ref={cancel} type="button" size="touch" variant="outline" disabled={busy}
                  onClick={() => confirmDiscard && !changed ? setConfirmDiscard(false) : setReview(null)}>
                  {confirmDiscard && !changed ? "Keep copy" : "Close"}
                </Button>
                {!changed && !ambiguous && selected.entry.status !== "syncing" && !isSending(selected) && (
                  confirmDiscard ? (
                    <Button type="button" size="touch" variant="destructive" disabled={busy}
                      onClick={() => void apply("discard")}>Discard copy</Button>
                  ) : (
                    <>
                      {selected.entry.status === "needs_attention" && !details.first && (
                        <Button type="button" size="touch" disabled={busy} onClick={() => void apply("retry")}>
                          {question ? "Retry question" : "Retry"}
                        </Button>
                      )}
                      <Button type="button" size="touch" variant="ghost" disabled={busy}
                        onClick={() => {
                          setConfirmDiscard(true);
                          cancel.current?.focus();
                        }}>Discard…</Button>
                    </>
                  )
                )}
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
