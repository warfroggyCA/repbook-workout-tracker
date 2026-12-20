"use client";

import { useId, useRef, useState, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { formatRestTime } from "@/lib/rest-time";
import { SESSION_TIME_BUDGET_MAX, SESSION_TIME_BUDGET_MIN } from "@/lib/session-time-budget";
import {
  rehearseWorkout,
  workoutRehearsalEquipment,
  WORKOUT_REHEARSAL_TIMING_NOTE,
  type WorkoutRehearsalInput,
  type WorkoutRehearsalPlan,
  type WorkoutRehearsalResult,
  type WorkoutRehearsalStep,
} from "@/lib/workout-rehearsal";

type PreviewInput = Omit<WorkoutRehearsalInput, "minutes" | "busyExerciseIds">;
type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  triggerRef: RefObject<HTMLButtonElement | null>;
  input: PreviewInput;
  stale: boolean;
  onRefresh?: () => void;
};

const headings = {
  fits: "Fits in the time left",
  shorter: "A shorter option",
  no_fit: "No option fits",
  remaining_only: "Remaining work only",
  blocked: "Preview unavailable",
  complete: "No work left",
  invalid: "Check the time available",
} satisfies Record<WorkoutRehearsalResult["status"], string>;

function workCount({ sets, warmups }: WorkoutRehearsalPlan) {
  return [
    `${sets} ${sets === 1 ? "set" : "sets"}`,
    warmups > 0 && `${warmups} ${warmups === 1 ? "warm-up" : "warm-ups"}`,
  ].filter(Boolean).join(" · ");
}

function timeRange({ minSeconds, maxSeconds }: WorkoutRehearsalPlan) {
  if (minSeconds == null || maxSeconds == null) return "Time unknown";
  if (minSeconds === maxSeconds) return formatRestTime(maxSeconds);
  if (minSeconds < 60) return `${formatRestTime(minSeconds)}–${formatRestTime(maxSeconds)}`;
  return `${Math.floor(minSeconds / 60)}–${Math.ceil(maxSeconds / 60)} min`;
}

function StepList({ steps }: { steps: readonly WorkoutRehearsalStep[] }) {
  return (
    <ol className="list-decimal space-y-1 pb-3 pl-6 marker:text-muted-foreground">
      {steps.map((step) => <li key={step.occurrenceId}>{step.label}</li>)}
    </ol>
  );
}

function Estimate({ plan }: { plan: WorkoutRehearsalPlan }) {
  return (
    <details className="border-t">
      <summary className="min-h-11 cursor-pointer content-center font-medium text-primary">
        How time is estimated
      </summary>
      <dl className="space-y-1 pb-2 tabular-nums">
        {[
          ["Rest in progress", plan.activeRestSeconds == null ? "Unknown" : formatRestTime(plan.activeRestSeconds)],
          ["Planned rest", formatRestTime(plan.plannedRestSeconds)],
          ["Changing exercises", formatRestTime(plan.transitionSeconds)],
        ].map(([label, value]) => (
          <div key={label} className="flex flex-wrap justify-between gap-x-2">
            <dt>{label}</dt>
            <dd className="font-semibold">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="pb-2 leading-relaxed text-muted-foreground">{WORKOUT_REHEARSAL_TIMING_NOTE}</p>
    </details>
  );
}

function PreviewResult({ result, intents }: {
  result: WorkoutRehearsalResult;
  intents: PreviewInput["intents"];
}) {
  const { status, remaining, diagnostics, option, omitted, throughBudget } = result;
  const plan = option ?? remaining;
  const hasSteps = remaining.steps.length > 0;
  const fits = status === "fits" || status === "shorter";
  const lastInTime = throughBudget?.steps.at(-1);
  const protectedSets = option?.steps.filter(({ kind, sessionExerciseId }) => {
    if (kind !== "working_set" || !sessionExerciseId) return false;
    const intent = intents[sessionExerciseId];
    return intent?.anchor || intent?.priority === "must";
  }).length ?? 0;
  return (
    <section data-testid="rehearsal-result" data-status={status} className="min-w-0">
      <div className="ui-surface mb-1 space-y-1.5 p-3"
        data-ui-surface={fits ? "selected" : diagnostics.length ? "attention" : "inset"}>
        <div role="status" aria-atomic="true" className="space-y-1">
          <h3 className="text-base font-semibold">{headings[status]}</h3>
          {hasSteps && (
            <p className="flex flex-wrap items-baseline justify-between gap-x-2">
              <span>{option ? "Keep" : "Remaining"} · {workCount(plan)}</span>
              <strong className="text-base tabular-nums">{timeRange(plan)}</strong>
            </p>
          )}
          {option && (
            <p className="text-muted-foreground">
              Before shortening · {workCount(remaining)} · {timeRange(remaining)}
            </p>
          )}
          {protectedSets > 0 && (
            <p>{protectedSets} high-priority {protectedSets === 1 ? "set stays" : "sets stay"} in the workout.</p>
          )}
          {lastInTime && (
            <p>Time covers up to <strong>{lastInTime.label}</strong> in the current order.</p>
          )}
          {diagnostics.length > 0 && (
            <ul data-testid="rehearsal-diagnostics" className="space-y-1">
              {diagnostics.map(({ code, message, sessionExerciseId }) => (
                <li key={code + sessionExerciseId} data-code={code}>{message}</li>
              ))}
            </ul>
          )}
        </div>
      </div>
      {hasSteps && (
        <>
          <details>
            <summary className="min-h-11 cursor-pointer content-center font-semibold text-primary">
              {option ? "What stays" : "Remaining order"} · {workCount(plan)}
            </summary>
            <StepList steps={plan.steps} />
          </details>
          {option && omitted.length > 0 && (
            <div className="border-t">
              <h4 className="py-2 font-semibold">
                Left out · {omitted.length} {omitted.length === 1 ? "set" : "sets"}
              </h4>
              <StepList steps={omitted} />
            </div>
          )}
          {plan.minSeconds != null && plan.maxSeconds != null && <Estimate plan={plan} />}
        </>
      )}
    </section>
  );
}

// Keep the user's uncommitted text separate from the number passed to the estimator.
// Native number inputs accept exponent notation and can drop incomplete values.
export function previewWorkoutChoices(input: PreviewInput, minutesText: string, busy: readonly string[]) {
  const equipment = workoutRehearsalEquipment(input);
  const minutes = /^\d{1,3}$/.test(minutesText) ? Number(minutesText) : 0;
  const valid = minutes >= SESSION_TIME_BUDGET_MIN && minutes <= SESSION_TIME_BUDGET_MAX;
  const result = valid ? rehearseWorkout({
    ...input,
    minutes,
    busyExerciseIds: equipment.filter((item) => busy.includes(item.id))
      .flatMap((item) => item.sessionExerciseIds),
  }) : null;
  return { equipment, minutes, result };
}

function PreviewControls({ input, stale, onRefresh }: Pick<Props, "input" | "stale" | "onRefresh">) {
  const minutesId = useId();
  const errorId = useId();
  const [minutesText, setMinutesText] = useState("15");
  const [busy, setBusy] = useState<string[]>([]);
  if (stale) return (
    <div role="alert" data-testid="rehearsal-result" data-status="stale"
      className="ui-surface space-y-2 p-3" data-ui-surface="attention">
      <h3 className="font-semibold">Workout changed</h3>
      {onRefresh ? (
        <Button type="button" size="touch" onClick={onRefresh}>Update preview</Button>
      ) : <p>Return to the workout to check the latest details.</p>}
    </div>
  );
  const { equipment, minutes, result } = previewWorkoutChoices(input, minutesText, busy);
  const valid = result !== null;

  return (
    <>
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label htmlFor={minutesId} className="font-semibold">Minutes left</label>
          <Input
            id={minutesId} type="text" inputMode="numeric" autoComplete="off"
            className="h-11 w-20 text-center text-base font-semibold tabular-nums"
            value={minutesText} onChange={(event) => setMinutesText(event.target.value)}
            aria-invalid={!valid} aria-describedby={valid ? undefined : errorId}
          />
        </div>
        <div className="grid grid-cols-4 gap-1.5">
          {[5, 15, 30, 45].map((value) => (
            <Button
              key={value} type="button" size="touch" className="min-w-0 px-1 tabular-nums"
              aria-label={`${value} minutes`} aria-pressed={minutes === value}
              variant={minutes === value ? "default" : "outline"}
              onClick={() => setMinutesText(String(value))}
            >
              {value}
            </Button>
          ))}
        </div>
        {!valid && (
          <p id={errorId} role="alert" data-testid="rehearsal-result" data-status="invalid">
            Enter a whole number from {SESSION_TIME_BUDGET_MIN} to {SESSION_TIME_BUDGET_MAX}.
          </p>
        )}
      </div>
      {equipment.length > 0 && (
        <details className="min-w-0 border-t">
          <summary className="min-h-11 cursor-pointer content-center font-medium text-primary">
            Busy equipment{busy.length ? ` · ${busy.length} selected` : ""}
          </summary>
          <fieldset className="mb-2 min-w-0 divide-y">
            <legend className="sr-only">Busy equipment</legend>
            {equipment.map((item) => (
              <label key={item.id} className="flex min-h-11 cursor-pointer items-center gap-3 py-2">
                <input
                  type="checkbox" checked={busy.includes(item.id)}
                  className="size-5 shrink-0 accent-primary"
                  onChange={(event) => {
                    const checked = event.target.checked;
                    setBusy((previous) => checked
                      ? [...previous, item.id] : previous.filter((id) => id !== item.id));
                  }}
                />
                <span className="min-w-0">
                  {item.label}
                  {item.scope === "exercise" && (
                    <span className="block text-muted-foreground">This exercise only</span>
                  )}
                </span>
              </label>
            ))}
          </fieldset>
        </details>
      )}
      {result && <PreviewResult result={result} intents={input.intents} />}
    </>
  );
}

export function WorkoutRehearsal({ open, onOpenChange, triggerRef, input, stale, onRefresh }: Props) {
  const popup = useRef<HTMLDivElement>(null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        ref={popup} tabIndex={-1} initialFocus={popup} finalFocus={triggerRef}
        showCloseButton={false}
        className="max-h-[calc(100dvh-1.5rem)] min-w-0 grid-rows-[minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-lg"
      >
        <div className="min-h-0 min-w-0 space-y-3 overflow-y-auto overscroll-contain p-4 [overflow-wrap:anywhere]">
          <DialogHeader>
            <DialogTitle className="text-lg font-semibold leading-tight">Preview a shorter workout</DialogTitle>
            <DialogDescription>
              Your workout stays the same. Any rest timer keeps running.
            </DialogDescription>
          </DialogHeader>
          <PreviewControls input={input} stale={stale} onRefresh={onRefresh} />
        </div>
        <div className="border-t p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <DialogClose render={<Button type="button" size="touch" className="w-full" />}>
            Return to workout
          </DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  );
}
