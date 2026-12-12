"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { writeFinishRecovery } from "@/lib/workout-finish-recovery";
import { withOutboxLock } from "@/lib/workout-set-outbox";
import { captureDeviceSession } from "@/lib/device-session";

export function FinishCopyRemoval({ storageKey, raw, onRemoved }: {
  storageKey: string;
  raw: string;
  onRemoved: () => void;
}) {
  const [status, setStatus] = useState<"ready" | "removing" | "failed">("ready");
  async function remove() {
    const stillCurrent = captureDeviceSession();
    setStatus("removing");
    try {
      const removed = await withOutboxLock(() =>
        stillCurrent() && writeFinishRecovery(window.localStorage, storageKey, raw, null));
      if (removed) {
        onRemoved();
        return;
      }
    } catch {
      // An inaccessible store is not evidence of successful removal.
    }
    setStatus("failed");
  }
  return (
    <details>
      <summary className="min-h-11 cursor-pointer py-3">Remove finish copy from this device</summary>
      <p className="mb-2">
        This permanently deletes these finish details from this device.
        Your saved workout and sets stay unchanged.
      </p>
      {status === "failed" ? (
        <p role="alert">The copy changed or could not be removed. Reload to check it.</p>
      ) : (
        <Button variant="destructive" size="touch" type="button"
          disabled={status === "removing"} onClick={() => void remove()}>
          {status === "removing" ? "Removing…" : "Permanently delete finish copy"}
        </Button>
      )}
    </details>
  );
}
