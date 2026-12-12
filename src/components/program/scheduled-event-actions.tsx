"use client";

import { useRef, useState, useTransition } from "react";
import { CalendarClock, Check, SkipForward } from "lucide-react";
import {
  adjustScheduledEventAction,
  completeScheduledEventAction,
} from "@/app/actions/program-schedules";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function ScheduledEventActions({
  eventId,
  revision,
  eventKind,
  scheduleKind,
  currentLocalDate,
  allowComplete,
}: {
  eventId: string;
  revision: number;
  eventKind: "resistance" | "cardio" | "recovery" | "rest";
  scheduleKind: "fixed_7_day" | "rolling";
  currentLocalDate: string;
  allowComplete: boolean;
}) {
  const requestIds = useRef<Record<string, string>>({});
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [date, setDate] = useState(currentLocalDate);
  const [shift, setShift] = useState("1");
  const shiftDays = Number(shift);
  const validShift = /^\d+$/.test(shift) && shiftDays >= 1 && shiftDays <= 3650;
  const submitting = useRef(false);

  function requestId(key: string) {
    requestIds.current[key] ??= crypto.randomUUID();
    return requestIds.current[key];
  }

  function finish(key: string, task: () => Promise<{ ok: boolean; reason?: string }>) {
    if (submitting.current || pending) return;
    submitting.current = true;
    setError(null);
    startTransition(async () => {
      try {
        const result = await task();
        if (!result.ok) {
          setError(result.reason ?? "The schedule did not change.");
          return;
        }
        delete requestIds.current[key];
        // The server action revalidates this route in the same response.
      } catch {
        setError("Could not confirm the change. Check your connection and try again.");
      } finally {
        submitting.current = false;
      }
    });
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {allowComplete && eventKind !== "resistance" && (
          <Button size="touch" disabled={pending} onClick={() => finish("complete", () => completeScheduledEventAction({ eventId, expectedRevision: revision, requestId: requestId("complete") }))}>
            <Check /> {pending ? "Saving…" : "Mark complete"}
          </Button>
        )}
        <Button size="touch" variant="outline" disabled={pending} onClick={() => {
          if (!window.confirm("Skip this scheduled event? It will remain recorded as skipped.")) return;
          finish("skip", () => adjustScheduledEventAction({ eventId, expectedRevision: revision, requestId: requestId("skip"), adjustment: { kind: "skip" } }));
        }}>
          <SkipForward /> Skip
        </Button>
      </div>
      <div className="grid gap-2 rounded-xl border p-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
        <label className="text-xs font-medium">Move only this event<Input className="mt-1 min-h-11" type="date" value={date} onChange={(event) => setDate(event.target.value)} /></label>
        <Button size="touch" variant="outline" disabled={pending || !date || date === currentLocalDate} onClick={() => finish(`date:${date}`, () => adjustScheduledEventAction({ eventId, expectedRevision: revision, requestId: requestId(`date:${date}`), adjustment: { kind: "manual_reschedule", toLocalDate: date } }))}>
          <CalendarClock /> Reschedule
        </Button>
      </div>
      {scheduleKind === "rolling" && (
        <div className="grid gap-2 rounded-xl border p-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
          <label className="text-xs font-medium">Shift this and later rotation days<Input className="mt-1 min-h-11" type="number" inputMode="numeric" min={1} max={3650} value={shift} aria-invalid={!validShift} onChange={(event) => setShift(event.target.value)} /></label>
          <Button size="touch" variant="outline" disabled={pending || !validShift} onClick={() => {
            if (!validShift || !window.confirm(`Shift this and later events by ${shiftDays} day${shiftDays === 1 ? "" : "s"}?`)) return;
            finish(`shift:${shiftDays}`, () => adjustScheduledEventAction({ eventId, expectedRevision: revision, requestId: requestId(`shift:${shiftDays}`), adjustment: { kind: "shift_rolling", days: shiftDays } }));
          }}>
            Shift rotation
          </Button>
          {!validShift && <p role="status" className="text-sm">Enter 1 to 3,650 whole days.</p>}
        </div>
      )}
      {error && <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
    </div>
  );
}
