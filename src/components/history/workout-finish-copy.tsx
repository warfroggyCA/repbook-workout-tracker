"use client";

import { useEffect, useState } from "react";
import {
  finishRecoveryStorageKey,
  matchesFinishReceipt,
  readFinishRecovery,
  writeFinishRecovery,
  type FinishRecoveryCommand,
} from "@/lib/workout-finish-recovery";
import { INCOMPLETE_SESSION_REASON_LABELS } from "@/lib/session-completion-semantics";
import { FinishCopyRemoval } from "@/components/session/finish-copy-removal";
import { withOutboxLock } from "@/lib/workout-set-outbox";

export function WorkoutFinishCopy({ ownerId, sessionId, receipt }: {
  ownerId: string;
  sessionId: string;
  receipt: string | null;
}) {
  const [copy, setCopy] = useState<FinishRecoveryCommand | null>(null);
  const [raw, setRaw] = useState<string | null>(null);
  const [warning, setWarning] = useState(false);
  useEffect(() => {
    let cancelled = false;
    const key = finishRecoveryStorageKey(ownerId, sessionId);
    async function reconcile() {
      const saved = readFinishRecovery(window.localStorage, key, sessionId);
      if (saved.state === "empty" || (saved.state === "unreadable" && saved.raw == null)) return;
      if (saved.state === "retry" && receipt && await matchesFinishReceipt(saved.command, receipt)) {
        if (cancelled) return;
        const removed = await withOutboxLock(() => !cancelled &&
          writeFinishRecovery(window.localStorage, key, saved.raw, null));
        if (removed || cancelled || window.localStorage.getItem(key) == null) return;
      }
      if (cancelled) return;
      if ("command" in saved) setCopy(saved.command);
      setRaw(saved.raw);
      setWarning(true);
    }
    void reconcile().catch(() => { if (!cancelled) setWarning(true); });
    return () => { cancelled = true; };
  }, [ownerId, sessionId, receipt]);

  if (!warning) return null;
  return (
    <aside className="space-y-2 rounded-xl border bg-muted/30 p-3 text-sm" role="status">
      <p className="font-medium">Check your finish details</p>
      <p>This workout is saved. Repbook could not confirm that the copy on this device matches it. The saved workout has not changed.</p>
      {copy && (
        <details>
          <summary className="min-h-11 cursor-pointer py-3">Review device copy</summary>
          {copy.note && <p className="whitespace-pre-wrap break-words">{copy.note}</p>}
          {copy.fatigue != null && <p>Fatigue · {copy.fatigue} of 5</p>}
          {copy.completionReason && <p>{INCOMPLETE_SESSION_REASON_LABELS[copy.completionReason]}</p>}
          <p>Active time · {copy.durationDecision.basis === "owner_reported"
            ? `${copy.durationDecision.activeDurationSeconds} seconds`
            : copy.durationDecision.basis === "interruption_unknown" ? "Unknown" : "Elapsed time"}</p>
        </details>
      )}
      {raw != null && (
        <FinishCopyRemoval
          storageKey={finishRecoveryStorageKey(ownerId, sessionId)}
          raw={raw}
          onRemoved={() => setWarning(false)}
        />
      )}
    </aside>
  );
}
