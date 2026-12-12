import { randomUUID } from "node:crypto";
import Link from "next/link";
import { ArrowLeft, CalendarDays } from "lucide-react";
import {
  ProgramScheduleEditor,
  ScheduleSummary,
} from "@/components/program/program-schedule-editor";
import { defaultCardio, simpleDraft } from "@/components/program/program-schedule-draft";
import { Button, buttonVariants } from "@/components/ui/button";
import { getDb } from "@/db";
import { programScheduleDocumentSchema } from "@/lib/program-schedule";
import { getCurrentUser } from "@/lib/user";
import { workoutLocalDate } from "@/lib/workout-calendar";
import { getActiveProgramPresentation } from "@/services/program-presentation";
import { getProgramScheduleEditorState } from "@/services/program-schedules";

export default async function ProgramSchedulePage() {
  const user = await getCurrentUser();
  const db = await getDb();
  const presentation = await getActiveProgramPresentation(db, user.id);
  if (!presentation) {
    return <main className="p-4"><p>No active Program is available.</p></main>;
  }
  const timezone = user.profile.timezone;
  const current = await getProgramScheduleEditorState(db, user.id, presentation.program.id, timezone);
  const document = current ? programScheduleDocumentSchema.safeParse(current.version.document).data : null;
  if (current && (!document || !current.intact)) {
    return (
      <main className="space-y-3 p-4">
        <h1 className="text-xl font-semibold">Schedule unavailable</h1>
        <p>We could not verify every day of this schedule. Your saved schedule is unchanged.</p>
        <Link className="underline" href="/program">Back to Program</Link>
      </main>
    );
  }
  const nextCycle = current?.canStartNextCycle && current.earliestNextStartDate
    ? { earliestStartDate: current.earliestNextStartDate, expectedOwnerRevision: current.expectedOwnerRevision }
    : null;
  const routines = presentation.days.map(({ lineageId, name }) => ({ lineageId, name }));
  const simple = document ? simpleDraft(document) : {
    phaseId: randomUUID(),
    phaseName: "Training",
    phaseNotes: "",
    startsOn: workoutLocalDate(new Date(), timezone),
    durationWeeks: "12",
    explicitTargetEnd: false,
    scheduleKind: "fixed_7_day" as const,
    rotationDays: "7",
    slots: Array.from({ length: 7 }, (_, index) => ({
      id: randomUUID(),
      selection: index < routines.length ? `resistance:${routines[index].lineageId}` : "rest",
    })),
    cardio: defaultCardio,
  };
  const locked = current && !nextCycle && (current.inUse || current.hasStartedEvent || !current.nextEvent);

  return (
    <main className="p-4 sm:p-6 lg:p-8">
      <div className="mx-auto max-w-3xl">
        <Button variant="ghost" size="touch" render={<Link href="/program" />} nativeButton={false}>
          <ArrowLeft /> Back to Program
        </Button>
        <header className="mb-5 mt-3">
          <p className="text-xs font-medium uppercase tracking-[0.12em] text-muted-foreground">{presentation.program.name}</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">
            {nextCycle ? "Plan your next cycle" : current && !locked ? "Upcoming schedule" : "Schedule"}
          </h1>
          <p className="mt-2 text-sm leading-6 text-muted-foreground">
            {nextCycle
              ? "Your last cycle is complete. Review the new dates before saving. Previous workouts, skips and changes stay on their original records."
              : current && !locked
                ? "Your saved schedule stays in place until you review and save a change."
                : "Choose when to train and when to rest. Missed days only move when you change them."}
          </p>
          {current && !locked && !nextCycle && (
            <Link href="/today" className={buttonVariants({ size: "touch", variant: "outline", className: "mt-3" })}>
              View on Today
            </Link>
          )}
        </header>
        {locked ? (
          <section className="rounded-2xl border bg-card p-5">
            <CalendarDays className="size-5 text-primary" />
            <h2 className="mt-3 font-semibold">This schedule is in progress</h2>
            <p className="mt-1 text-sm leading-6 text-muted-foreground">
              {current.hasStartedEvent
                ? "Finish the workout you started before planning another cycle."
                : current.nextEvent
                  ? "Use Today to complete, skip or move the next event. You can plan your next cycle once every event is settled."
                  : "There are no upcoming events. Check Today before planning another cycle."}
            </p>
            <Button className="mt-4" size="touch" render={<Link href="/today" />} nativeButton={false}>Go to Today</Button>
            <details className="mt-4 border-t pt-3">
              <summary className="min-h-11 cursor-pointer font-medium">Original plan</summary>
              <ScheduleSummary document={current.version.document} routines={routines} />
            </details>
          </section>
        ) : document && !simple && !nextCycle ? (
          <section className="space-y-3 rounded-2xl border bg-card p-5">
            <h2 className="font-semibold">Advanced schedule</h2>
            <p className="text-sm leading-6 text-muted-foreground">
              This plan has details the simple editor cannot change. It will run as saved.
            </p>
            <ScheduleSummary document={document} routines={routines} />
          </section>
        ) : (
          <ProgramScheduleEditor
            key={`${presentation.version.id}/${current?.version.id ?? "new"}`}
            programId={presentation.program.id}
            sourceProgramVersionId={presentation.version.id}
            expectedCurrentScheduleVersionId={current?.version.id ?? null}
            routines={routines}
            timezone={timezone}
            earliestReplacementDate={current?.earliestReplacementDate ?? null}
            nextCycle={nextCycle}
            initial={simple ? { ...simple, startsOn: nextCycle?.earliestStartDate ?? simple.startsOn } : null}
            repeat={simple ? null : document ?? null}
          />
        )}
      </div>
    </main>
  );
}
