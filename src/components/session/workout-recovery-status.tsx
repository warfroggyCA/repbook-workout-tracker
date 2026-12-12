"use client";

import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ActiveWorkoutRecoveryItem } from "@/lib/active-workout-view-model";

export function WorkoutRecoveryStatus({
  items,
  onResolve,
  offline = false,
}: {
  items: ActiveWorkoutRecoveryItem[];
  offline?: boolean;
  onResolve?: (item: ActiveWorkoutRecoveryItem) => void;
}) {
  if (items.length === 0 && !offline) return null;
  return (
    <section
      role={items.length > 0 ? "alert" : "status"}
      tabIndex={-1}
      data-active-workout-focus-target="true"
      data-testid="workout-recovery-status"
      className="rounded-xl border border-destructive/35 bg-destructive/5 px-3 py-2"
    >
      {offline && (
        <p className="text-sm">
          You’re offline. Reconnect to save the copies on this device. Check any failed saves before finishing.
        </p>
      )}
      {items.map((item, index) => (
        <div
          key={"clientKey" in item ? `${item.kind}-${item.clientKey}` : item.kind}
          className="flex min-w-0 items-center gap-2 py-1"
        >
          <AlertTriangle aria-hidden="true" className="size-4 shrink-0 text-destructive" />
          <p className="min-w-0 flex-1 break-words text-sm font-semibold">{item.label}</p>
          {onResolve && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="min-h-11 bg-background"
              aria-label={`Review ${item.label}${items.length > 1 ? `, ${index + 1} of ${items.length}` : ""}`}
              onClick={() => onResolve(item)}
            >
              Review
            </Button>
          )}
        </div>
      ))}
    </section>
  );
}
