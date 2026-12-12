"use client";

import { useRef, useState, useTransition } from "react";
import { CalendarDays } from "lucide-react";
import { toast } from "sonner";
import { publishProgramScheduleAction } from "@/app/actions/program-schedules";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter,
  DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  programScheduleCompletionDate, resolveProgramScheduleDay,
  type ProgramScheduleDocument, type ScheduledProgramEventIntentSnapshot,
} from "@/lib/program-schedule";
import { addLocalDays, localDateDifference, localDateToUtcDate } from "@/lib/workout-calendar";
import {
  changeRotation, reviewRepeatedSchedule, reviewSimpleDraft, slotLabel,
  visibleDayCount, WEEKDAYS, type RoutineOption, type SimpleScheduleDraft, type SlotDraft,
} from "./program-schedule-draft";

const phaseDate = new Intl.DateTimeFormat("en-US", {
  month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
});
const rotationDate = new Intl.DateTimeFormat("en-US", {
  weekday: "short", month: "short", day: "numeric", timeZone: "UTC",
});

function ScheduleRange({ start, end }: { start: string; end: string }) {
  return (
    <>
      <time dateTime={start}>{phaseDate.format(localDateToUtcDate(start))}</time>
      {" to "}
      <time dateTime={end}>{phaseDate.format(localDateToUtcDate(end))}</time>
    </>
  );
}

function eventLabel(event: ScheduledProgramEventIntentSnapshot, routines: RoutineOption[]) {
  if (event.kind === "resistance") {
    return routines.find(({ lineageId }) => lineageId === event.routineLineageId)?.name ?? "Routine unavailable";
  }
  if (event.kind === "cardio") {
    const { min, max } = event.durationMinutes;
    return [event.modality, `${min === max ? min : `${min}–${max}`} min`, event.intensity, event.notes]
      .filter(Boolean).join(" · ");
  }
  return event.kind === "rest" ? "Rest" : "Recovery";
}

export function ScheduleSummary({ document, routines }: {
  document: ProgramScheduleDocument;
  routines: RoutineOption[];
}) {
  return (
    <div className="space-y-4 text-sm [overflow-wrap:anywhere]">
      {document.phases.map((phase) => {
        const boundary = phase.boundary;
        const start = boundary.kind === "local_date_range"
          ? boundary.startsOn : addLocalDays(document.startsOn, (boundary.startWeek - 1) * 7);
        const end = boundary.kind === "local_date_range"
          ? boundary.endsOn : addLocalDays(document.startsOn, boundary.endWeek * 7 - 1);
        const days = phase.schedule.days;
        const first = resolveProgramScheduleDay(document, start);
        const offset = first.state === "scheduled" ? first.cyclePosition - 1 : 0;
        const length = localDateDifference(end, start) + 1;
        return (
          <section key={phase.id}>
            <h3 className="font-semibold">{phase.name}</h3>
            <p className="mt-1 text-muted-foreground">
              <ScheduleRange start={start} end={end} /> · {phase.schedule.kind === "rolling"
                ? `${days.length}-day rotation` : "Seven-day week"}
            </p>
            {phase.notes && <p className="mt-2 whitespace-pre-wrap">{phase.notes}</p>}
            {length > days.length && (
              <p className="mt-2 text-muted-foreground">This pattern repeats after the dates shown.</p>
            )}
            <ol className="mt-2 divide-y rounded-xl border px-3">
              {days.map((_, index) => {
                const position = (offset + index) % days.length;
                const day = days[position];
                const date = index < length ? addLocalDays(start, index) : null;
                return (
                  <li key={day.event.id} className="grid grid-cols-[minmax(0,0.9fr)_minmax(0,1.2fr)] gap-2 py-2 sm:grid-cols-[9rem_1fr]">
                    <span className="text-muted-foreground">
                      {date ? (
                        <time dateTime={date}>{rotationDate.format(localDateToUtcDate(date))}</time>
                      ) : "isoWeekday" in day ? WEEKDAYS[position] : `Day ${position + 1}`}
                    </span>
                    <span className="whitespace-pre-wrap">
                      {eventLabel(day.event, routines)}
                      {index >= length && <strong className="block">No date in this phase</strong>}
                    </span>
                  </li>
                );
              })}
            </ol>
            {length < days.length && (
              <p className="mt-2 font-medium">This phase ends before the full rotation runs.</p>
            )}
          </section>
        );
      })}
    </div>
  );
}

function OmittedDays({ slots, count, routines }: {
  slots: SlotDraft[];
  count: number;
  routines: RoutineOption[];
}) {
  return (
    <div className="space-y-1 text-sm [overflow-wrap:anywhere]">
      <p className="font-semibold">Days outside this schedule</p>
      <ul>
        {slots.map((slot, index) => (
          <li key={slot.id}>Day {count + index + 1} · {slotLabel(slot, routines)}</li>
        ))}
      </ul>
      <p>These days are still in this draft. Saving will leave them out.</p>
    </div>
  );
}

function SimpleScheduleFields({ draft, routines, minimumDate, update }: {
  draft: SimpleScheduleDraft;
  routines: RoutineOption[];
  minimumDate?: string;
  update: (next: SimpleScheduleDraft) => void;
}) {
  const count = visibleDayCount(draft);
  const visible = draft.slots.slice(0, count ?? draft.slots.length);
  const omitted = draft.slots.slice(visible.length);
  const hasCardio = visible.some((slot) => slot.selection === "cardio");
  function updateCardio(change: Partial<SimpleScheduleDraft["cardio"]>) {
    update({ ...draft, cardio: { ...draft.cardio, ...change } });
  }

  return (
    <>
      <section className="grid gap-3 rounded-2xl border bg-card p-4 text-sm font-medium sm:grid-cols-3">
        <label className="min-w-0">
          Phase name
          <Input className="mt-1 min-h-11" maxLength={120} value={draft.phaseName}
            onChange={(event) => update({ ...draft, phaseName: event.target.value })} />
        </label>
        <label className="min-w-0">
          Starts on
          <Input className="mt-1 min-h-11" type="date" min={minimumDate} value={draft.startsOn}
            onChange={(event) => update({ ...draft, startsOn: event.target.value })} />
        </label>
        <label>
          Length in weeks
          <Input className="mt-1 min-h-11" type="number" inputMode="numeric" min={1} max={104}
            value={draft.durationWeeks} onChange={(event) => update({ ...draft, durationWeeks: event.target.value })} />
        </label>
        <label className="sm:col-span-3">
          Phase notes (optional)
          <Textarea className="mt-1" maxLength={500} value={draft.phaseNotes}
            onChange={(event) => update({ ...draft, phaseNotes: event.target.value })} />
        </label>
      </section>

      <fieldset className="min-w-0 rounded-2xl border bg-card p-4">
        <legend className="px-1 font-semibold">Schedule type</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {(["fixed_7_day", "rolling"] as const).map((kind) => (
            <label key={kind} className="flex min-h-11 items-start gap-3 rounded-xl border p-3 text-sm has-checked:border-primary has-checked:bg-primary/5">
              <input type="radio" name="schedule-kind" className="mt-0.5 size-5 shrink-0"
                checked={draft.scheduleKind === kind} onChange={() => update(changeRotation(draft, kind))} />
              <span>
                <span className="font-medium">{kind === "rolling" ? "Rolling rotation" : "Seven-day week"}</span>
                <span className="mt-1 block text-xs text-muted-foreground">
                  {kind === "rolling" ? "Start on Day 1 and repeat in order." : "Repeat on the same weekdays."}
                </span>
              </span>
            </label>
          ))}
        </div>
        {draft.scheduleKind === "rolling" && (
          <label className="mt-3 block max-w-xs text-sm font-medium">
            Days in the rotation
            <Input className="mt-1 min-h-11" type="number" inputMode="numeric" min={1} max={14}
              value={draft.rotationDays} aria-invalid={count === null}
              onChange={(event) => update(changeRotation(draft, "rolling", event.target.value))} />
          </label>
        )}
        {omitted.length > 0 && (
          <div className="mt-3 rounded-xl bg-muted p-3" role="status">
            <OmittedDays slots={omitted} count={visible.length} routines={routines} />
            <Button variant="outline" size="touch" className="mt-2"
              onClick={() => update(changeRotation(draft, "rolling", String(draft.slots.length)))}>
              Restore all {draft.slots.length} days
            </Button>
          </div>
        )}
      </fieldset>

      <section className="rounded-2xl border bg-card p-4">
        <h2 className="font-semibold">What happens each day</h2>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          {visible.map((slot, index) => {
            const missing = slot.selection.startsWith("resistance:") &&
              !routines.some((routine) => slot.selection === `resistance:${routine.lineageId}`);
            return (
              <label key={slot.id} className="min-w-0 text-sm font-medium">
                {draft.scheduleKind === "fixed_7_day" ? WEEKDAYS[index] : `Day ${index + 1}`}
                <select
                  className="mt-1 h-11 w-full rounded-lg border border-input bg-background px-3 text-base sm:text-sm"
                  value={slot.selection}
                  aria-invalid={missing}
                  onChange={(event) => update({
                    ...draft,
                    slots: draft.slots.map((item) =>
                      item.id === slot.id ? { ...item, selection: event.target.value } : item,
                    ),
                  })}
                >
                  {missing && <option value={slot.selection} disabled>Routine unavailable</option>}
                  {routines.map((routine) => (
                    <option key={routine.lineageId} value={`resistance:${routine.lineageId}`}>{routine.name}</option>
                  ))}
                  <option value="cardio">Cardio</option>
                  <option value="recovery">Recovery</option>
                  <option value="rest">Rest</option>
                </select>
              </label>
            );
          })}
        </div>
      </section>

      {hasCardio && (
        <section className="grid gap-3 rounded-2xl border bg-card p-4 text-sm font-medium sm:grid-cols-2">
          <div className="sm:col-span-2">
            <h2 className="text-base font-semibold">Cardio targets</h2>
            <p className="mt-1 font-normal text-muted-foreground">Used for every cardio day in this schedule.</p>
          </div>
          <label>
            Modality
            <Input className="mt-1 min-h-11" maxLength={120} value={draft.cardio.modality}
              onChange={(event) => updateCardio({ modality: event.target.value })} />
          </label>
          <label>
            Intensity (optional)
            <Input className="mt-1 min-h-11" maxLength={160} placeholder="RPE 3–4" value={draft.cardio.intensity}
              onChange={(event) => updateCardio({ intensity: event.target.value })} />
          </label>
          {(["minMinutes", "maxMinutes"] as const).map((key) => (
            <label key={key}>
              {key === "minMinutes" ? "Minimum minutes" : "Maximum minutes"}
              <Input className="mt-1 min-h-11" type="number" inputMode="numeric" min={1} max={1440}
                value={draft.cardio[key]} onChange={(event) => updateCardio({ [key]: event.target.value })} />
            </label>
          ))}
          <label className="sm:col-span-2">
            Notes (optional)
            <Textarea className="mt-1" maxLength={1000} value={draft.cardio.notes}
              onChange={(event) => updateCardio({ notes: event.target.value })} />
          </label>
        </section>
      )}
    </>
  );
}

type NextCycle = { earliestStartDate: string; expectedOwnerRevision: string };
type Review = {
  document: ProgramScheduleDocument;
  omitted: SlotDraft[];
  nextCycle: NextCycle | null;
  timezone: string;
};

export function ProgramScheduleEditor({
  programId, sourceProgramVersionId, expectedCurrentScheduleVersionId, routines,
  initial, nextCycle, repeat, timezone, earliestReplacementDate,
}: {
  programId: string;
  sourceProgramVersionId: string;
  expectedCurrentScheduleVersionId: string | null;
  routines: RoutineOption[];
  initial: SimpleScheduleDraft | null;
  repeat: ProgramScheduleDocument | null;
  nextCycle: NextCycle | null;
  timezone: string;
  earliestReplacementDate: string | null;
}) {
  const [draft, setDraft] = useState(initial);
  const [repeatStart, setRepeatStart] = useState(nextCycle?.earliestStartDate ?? "");
  const [review, setReview] = useState<Review | null>(null);
  const [acceptedOmissions, setAcceptedOmissions] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef<string | null>(null);
  const submitting = useRef(false);
  const startsOn = draft?.startsOn ?? repeatStart;
  const minimumDate = nextCycle?.earliestStartDate ?? earliestReplacementDate ?? undefined;
  const preview = draft
    ? reviewSimpleDraft(draft, routines)
    : repeat && nextCycle ? reviewRepeatedSchedule(repeat, repeatStart, routines) : null;
  const issue = !preview
    ? "Check the current schedule before planning another cycle."
    : preview.error ?? (minimumDate && startsOn < minimumDate
      ? `Choose a start date on or after ${minimumDate}.` : null);
  const changed = review && (issue ||
    review.nextCycle?.expectedOwnerRevision !== nextCycle?.expectedOwnerRevision ||
    review.nextCycle?.earliestStartDate !== nextCycle?.earliestStartDate ||
    review.timezone !== timezone
  );
  const reviewLabel = nextCycle ? "Review next cycle" : "Review schedule";
  const saveLabel = nextCycle ? "Save next cycle"
    : expectedCurrentScheduleVersionId ? "Replace unused schedule" : "Save schedule";

  function toggleReview(open: boolean) {
    if (pending || submitting.current) return;
    setError(null);
    setAcceptedOmissions(false);
    if (!open) {
      if (changed) requestId.current = null;
      setReview(null);
    } else if (!issue && preview?.document) {
      setReview({ document: preview.document, omitted: preview.omitted, nextCycle, timezone });
    }
  }

  function publish() {
    if (!review || changed || pending || submitting.current ||
      (review.omitted.length > 0 && !acceptedOmissions)) return;
    submitting.current = true;
    setError(null);
    // Retry an unconfirmed write with the same identity until a field changes.
    const id = requestId.current ??= crypto.randomUUID();
    startTransition(async () => {
      try {
        const result = await publishProgramScheduleAction({
          programId, sourceProgramVersionId, expectedCurrentScheduleVersionId,
          requestId: id,
          document: review.document,
          ...(review.nextCycle && {
            mode: "append" as const,
            expectedOwnerRevision: review.nextCycle.expectedOwnerRevision,
            reviewedTimezone: review.timezone,
          }),
        });
        if (!result.ok) {
          setError(result.reason);
          return;
        }
        setReview(null);
        toast.success(review.nextCycle ? "Next cycle saved" : "Schedule saved");
        // The server action revalidates this route in the same response.
      } catch {
        setError("Could not confirm the save. Your edits are still here. Try again to check the same request.");
      } finally {
        submitting.current = false;
      }
    });
  }

  return (
    <div className="space-y-5">
      {draft ? (
        <SimpleScheduleFields
          draft={draft}
          routines={routines}
          minimumDate={minimumDate}
          update={(value) => {
            requestId.current = null;
            setDraft(value);
          }}
        />
      ) : (
        <section className="space-y-3 rounded-2xl border bg-card p-4 text-sm">
          <h2 className="font-semibold">Repeat your saved phases</h2>
          <p className="text-muted-foreground">
            Choose a new start date. The phases keep their lengths, routines, notes and cardio targets.
          </p>
          <label className="block max-w-xs font-medium">
            Starts on
            <Input type="date" min={minimumDate} value={repeatStart} className="mt-1 min-h-11"
              onChange={(event) => {
                requestId.current = null;
                setRepeatStart(event.target.value);
              }} />
          </label>
          {repeat && (
            <details>
              <summary className="min-h-11 cursor-pointer font-medium">Original plan</summary>
              <ScheduleSummary document={repeat} routines={routines} />
            </details>
          )}
        </section>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
        <p className="text-sm text-muted-foreground" role="status">
          {issue ?? (preview?.document && (
            <><ScheduleRange start={startsOn} end={programScheduleCompletionDate(preview.document)} /> · {timezone}</>
          ))}
        </p>
        <Dialog open={review !== null} onOpenChange={toggleReview}>
          <DialogTrigger
            disabled={Boolean(issue) || pending}
            render={<Button className="w-full sm:w-auto" size="touch" />}
          >
            <CalendarDays /> {reviewLabel}
          </DialogTrigger>
          {review && (
            <DialogContent showCloseButton={!pending}
              className="max-h-[90dvh] min-w-0 grid-rows-[auto_minmax(0,1fr)_auto] overflow-y-auto sm:max-w-lg [&_button]:whitespace-normal">
              <DialogHeader className="pr-6">
                <DialogTitle>{reviewLabel}</DialogTitle>
                <DialogDescription>
                  {nextCycle
                    ? "Review the dates and routines. Past workouts stay unchanged."
                    : expectedCurrentScheduleVersionId
                      ? "This replaces the unused schedule. Your routines and previous workouts stay unchanged."
                      : "These are your planned days. Saving does not start a workout."}
                </DialogDescription>
              </DialogHeader>
              <div role="region" aria-label="Schedule details" tabIndex={0}
                className="min-h-0 space-y-4 overflow-y-auto overscroll-contain pr-1 focus-visible:ring-2 focus-visible:ring-ring">
                {review.omitted.length > 0 && (
                  <section className="rounded-xl border bg-muted p-3">
                    <OmittedDays slots={review.omitted} count={review.document.phases[0].schedule.days.length}
                      routines={routines} />
                    <label className="mt-2 flex min-h-11 items-center gap-2 font-medium">
                      <input className="size-5 shrink-0" type="checkbox" checked={acceptedOmissions}
                        disabled={pending} onChange={(event) => setAcceptedOmissions(event.target.checked)} />
                      Leave these days out
                    </label>
                  </section>
                )}
                <p className="text-muted-foreground">Dates use {review.timezone}.</p>
                <ScheduleSummary document={review.document} routines={routines} />
              </div>
              <div>
                {(changed || error) && (
                  <p role="alert" className="mb-3 rounded-lg bg-destructive/10 p-2 text-destructive">
                    {changed ? "The schedule changed. Go back and review the dates again." : error}
                  </p>
                )}
                <DialogFooter>
                  <DialogClose disabled={pending} render={<Button variant="outline" size="touch" />}>
                    Back to editing
                  </DialogClose>
                  <Button size="touch" onClick={publish}
                    disabled={pending || Boolean(changed) || (review.omitted.length > 0 && !acceptedOmissions)}>
                    {pending ? "Saving schedule…" : saveLabel}
                  </Button>
                </DialogFooter>
              </div>
            </DialogContent>
          )}
        </Dialog>
      </div>
    </div>
  );
}
