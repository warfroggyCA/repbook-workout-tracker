"use client";
import { FroggyFormDemoProvider, FroggyFormDemoTrigger, FroggyFormDemoPanel } from "@/components/exercises/froggy-form-demo";

import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { Menu } from "@base-ui/react/menu";
import Link from "next/link";
import { Activity, CalendarDays, ChevronDown, FilePenLine, Library, Pencil, Play, Upload } from "lucide-react";
import { ExerciseFamilyIcon } from "@/components/exercises/exercise-family-icon";
import { ProgramDayTabs } from "@/components/program/program-day-tabs";
import { DayMuscleSummary } from "@/components/muscle-map/day-muscle-summary";
import { programMuscleWork } from "@/lib/muscle-coverage";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { distinctPlanningNote } from "@/lib/day-guidance";
import type { ProgramPresentation } from "@/lib/program-presentation";
import { formatRestTime } from "@/lib/rest-time";
import { ContextualNoteScope } from "@/components/contextual-notes/contextual-note-scope";
import {
  openContextualNoteComposer,
  type ContextualNoteScopeValue,
} from "@/lib/contextual-note-ui";

function progressionLabel(rule: string) {
  return rule === "double_progression"
    ? "Double progression"
    : "Hold targets";
}

const programLinks = [
  { href: "/program/library", label: "Programs", icon: Library },
  { href: "/program/schedule", label: "Schedule", icon: CalendarDays },
  { href: "/program/muscles", label: "Muscle map", icon: Activity },
  { href: "/program/import", label: "Import routine", icon: Upload },
] as const;

const menuItemClass = "flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium outline-none data-highlighted:bg-muted [&_svg]:size-4 [&_svg]:shrink-0";

function ProgramActions() {
  return (
    <>
      <Menu.Root>
        <Menu.Trigger
          aria-label="More Program actions"
          className={cn(buttonVariants({ variant: "outline", size: "touch" }), "gap-1 px-2 sm:px-3")}
        >
          More <ChevronDown aria-hidden="true" />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner align="end" sideOffset={6} className="z-50">
            <Menu.Popup
              aria-label="Program actions"
              className="max-h-[var(--available-height)] w-56 max-w-[var(--available-width)] overflow-y-auto overscroll-contain rounded-xl border bg-popover p-1 text-popover-foreground shadow-lg outline-none"
            >
              <Menu.Item
                className={menuItemClass}
                data-testid="contextual-note-trigger"
                onClick={openContextualNoteComposer}
              >
                <FilePenLine aria-hidden="true" /> Add note
              </Menu.Item>
              {programLinks.map(({ href, label, icon: Icon }) => (
                <Menu.LinkItem
                  key={href}
                  render={<Link href={href} prefetch={false} />}
                  className={menuItemClass}
                  closeOnClick
                >
                  <Icon aria-hidden="true" /> {label}
                </Menu.LinkItem>
              ))}
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
      <noscript>
        <nav aria-label="Program actions" className="col-span-full flex flex-wrap gap-3">
          {programLinks.map(({ href, label }) => (
            <a key={href} href={href} className="underline">{label}</a>
          ))}
        </nav>
      </noscript>
    </>
  );
}

export function ProgramViewer({
  presentation,
  initialSelectedId,
  editorEnabled,
  dayDetails,
}: {
  presentation: ProgramPresentation;
  initialSelectedId: string;
  editorEnabled: boolean;
  dayDetails?: ReactNode[];
}) {
  const muscleWork = useMemo(
    () => programMuscleWork(presentation),
    [presentation],
  );
  const [selectedId, setSelectedId] = useState(initialSelectedId);
  const daySelector = useRef<HTMLDivElement>(null);
  const dayPanel = useRef<HTMLElement>(null);
  const selectDay = useCallback((lineageId: string) => {
    // If the selector is pinned, show the next day's heading under it
    // instead of landing halfway through a different exercise list.
    if (daySelector.current && dayPanel.current) {
      const offset = dayPanel.current.getBoundingClientRect().top -
        daySelector.current.getBoundingClientRect().bottom;
      if (offset < -1) window.scrollBy(0, offset);
    }
    setSelectedId(lineageId);
  }, []);
  const selectedIndex = Math.max(
    0,
    presentation.days.findIndex((day) => day.lineageId === selectedId),
  );
  const selected = presentation.days[selectedIndex] ?? presentation.days[0];
  const planningNote = distinctPlanningNote(selected.notes, selected.intent?.note);
  const contextualNoteScope = useMemo<ContextualNoteScopeValue>(() => {
    const programAttachment = {
      key: `program:${presentation.program.id}`,
      kind: "program" as const,
      label: `Entire Program · ${presentation.program.name}`,
      programId: presentation.program.id,
      programVersionId: presentation.version.id,
    };
    const dayAttachment = {
      key: `program-day:${selected.id}`,
      kind: "program_day" as const,
      label: `Program day · ${selected.name}`,
      programId: presentation.program.id,
      programVersionId: presentation.version.id,
      workoutTemplateId: selected.id,
    };
    return {
      scopeId: `program:${presentation.version.id}:${selected.id}`,
      capturedContext: {
        schemaVersion: 1,
        destination: "program",
        workflow: `${presentation.program.name} · ${selected.name}`,
        workoutPhase: "planning",
        originatedFromSimulation: false,
        programDay: {
          programId: presentation.program.id,
          programVersionId: presentation.version.id,
          workoutTemplateId: selected.id,
          name: selected.name,
          lineageId: selected.lineageId,
        },
        plannedExercise: null,
        performedExercise: null,
        occurrence: null,
        loadRepetitions: null,
        restContext: null,
        reviewContext: {
          kind: "program_day",
          entityId: selected.id,
          label: selected.name,
        },
      },
      attachments: [
        dayAttachment,
        ...selected.slots.map((slot) => ({
          key: `program-item:${slot.id}`,
          kind: "program_item" as const,
          label: `Program item · ${slot.exercise.name}`,
          programId: presentation.program.id,
          programVersionId: presentation.version.id,
          workoutTemplateId: selected.id,
          workoutTemplateExerciseId: slot.id,
        })),
        programAttachment,
        { key: "general", kind: "general" as const, label: "General training note" },
      ],
      defaultAttachmentKey: dayAttachment.key,
    };
  }, [presentation, selected]);

  return (
    <div className="mx-auto max-w-5xl">
      <ContextualNoteScope value={contextualNoteScope} />
      <header className="mb-1 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-[1_1_17rem]">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-xs font-medium uppercase tracking-[0.12em] text-muted-foreground">
              Active program
            </p>
            <Badge variant="outline">v{presentation.version.versionNo}</Badge>
          </div>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight [overflow-wrap:anywhere] sm:text-3xl">
            {presentation.program.name}
          </h1>
        </div>
        <div className="grid min-w-0 flex-[1_1_16rem] grid-cols-[minmax(0,1fr)_auto] gap-2 sm:flex-none">
          <Button
            size="touch"
            className="min-w-0 px-2 sm:px-4"
            render={<Link href="/today" />}
            nativeButton={false}
          >
            <Play aria-hidden="true" className="hidden min-[400px]:block" />
            Train today
          </Button>
          <ProgramActions />
        </div>
      </header>

      <div ref={daySelector} className="sticky top-[env(safe-area-inset-top)] z-20 bg-background py-2">
        <ProgramDayTabs
          days={presentation.days}
          activeId={selected.lineageId}
          pathname="/program"
          label="Program days"
          onSelect={selectDay}
          compact
        />
      </div>

      <section
        ref={dayPanel}
        id="program-day-panel"
        role="tabpanel"
        aria-labelledby={`program-day-tab-${selected.lineageId}`}
        className="overflow-hidden [overflow-wrap:anywhere] rounded-2xl border bg-card shadow-[var(--shadow-soft)]"
      >
        <header className="border-b px-4 py-4 sm:px-5">
          <div className="flex flex-col items-stretch gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <DayMuscleSummary
                dayId={selected.lineageId}
                dayName={selected.name}
                work={muscleWork}
              />
              <h2 className="min-w-0 text-xl font-semibold [overflow-wrap:anywhere]">
                {selected.name}
              </h2>
            </div>
            {editorEnabled && (
              <Button
                className="max-w-full self-end sm:self-auto"
                size="touch"
                variant="outline"
                render={
                  <Link
                    href={`/program/edit?day=${selected.lineageId}`}
                    prefetch={false}
                  />
                }
                nativeButton={false}
              >
                <Pencil /> Edit this day
              </Button>
            )}
          </div>
          {selected.notes && (
            <p className="mt-2 whitespace-pre-line text-sm leading-6 text-muted-foreground">
              {selected.notes}
            </p>
          )}
          {planningNote && (
            <div className="mt-2 text-sm leading-6">
              <p className="font-medium">Day planning note</p>
              <p className="whitespace-pre-wrap break-words">{planningNote}</p>
            </div>
          )}
        </header>

        {selected.warmupLines.length > 0 && (
          <details className="group border-b bg-violet-50/60 dark:bg-violet-950/20">
            <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden sm:px-5">
              <span>
                <span className="font-semibold">Warm-up</span>
                <span className="ml-2 text-sm text-muted-foreground">
                  {selected.warmupLines.length}{" "}
                  {selected.warmupLines.length === 1 ? "instruction" : "instructions"}
                </span>
              </span>
              <ChevronDown
                className="size-4 shrink-0 transition-transform group-open:rotate-180"
                aria-hidden="true"
              />
            </summary>
            <ul className="space-y-1 border-t px-4 py-3 text-sm leading-6 text-muted-foreground sm:px-5">
              {selected.warmupLines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </details>
        )}

        <div className="space-y-3 p-3 sm:p-4">
          {selected.slots.map((row, slotIndex) => {
            const previousGroupId =
              selected.slots[slotIndex - 1]?.supersetGroupId;
            const nextGroupId =
              selected.slots[slotIndex + 1]?.supersetGroupId;
            const startsGroup =
              row.superset && previousGroupId !== row.superset.id;
            const endsGroup =
              row.superset && nextGroupId !== row.superset.id;
            return (
              <div
                key={row.id}
                className={
                  row.superset
                    ? `border-l-4 border-violet-400 bg-violet-50/50 px-3 dark:bg-violet-950/20 ${startsGroup ? "rounded-t-lg pt-3" : ""} ${endsGroup ? "rounded-b-lg pb-3" : ""}`
                    : ""
                }
              >
                {startsGroup && row.superset && (
                  <div className="mb-2">
                    <p className="font-semibold text-violet-800 dark:text-violet-200">
                      {row.superset.name}: {row.superset.memberNames.join(" + ")}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Perform grouped exercises together, then rest{" "}
                      {formatRestTime(row.superset.restAfterRoundSec)}.
                    </p>
                  </div>
                )}
                <FroggyFormDemoProvider demo={row.exercise.formDemo} exerciseId={row.exercise.id}>
                <article className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-3 rounded-xl border bg-background p-3 sm:p-4">
                  <FroggyFormDemoTrigger>
                  <ExerciseFamilyIcon
                    family={row.exercise.family}
                    exerciseName={row.exercise.name}
                    movementPattern={row.exercise.movementPattern}
                  />
                  </FroggyFormDemoTrigger>
                  <div className="min-w-0 flex-1">
                    <h3 className="font-semibold">{row.exercise.name}</h3>
                    <p className="text-xs text-muted-foreground">
                      Exercise {slotIndex + 1}
                    </p>
                    <p className="mt-2 text-sm">
                      {row.prescription
                        ? `${row.prescription.sets} sets · ${row.prescription.timedPrescription ? `${row.prescription.timedPrescription.minSeconds}–${row.prescription.timedPrescription.maxSeconds} sec/side` : `${row.prescription.repRangeMin}–${row.prescription.repRangeMax} reps`}`
                        : "No active target"}
                      {row.prescription?.targetLoad != null
                        ? ` · ${row.prescription.targetLoad} ${row.prescription.targetLoadUnit}`
                        : ""}
                    </p>
                    <p className="mt-1 text-sm text-muted-foreground">
                      Rest {formatRestTime(row.restSec)} ·{" "}
                      {progressionLabel(
                        row.prescription?.progressionRuleId ?? "hold",
                      )}
                    </p>
                    {row.notes && (
                      <p className="mt-2 whitespace-pre-line text-sm leading-6 text-muted-foreground">
                        {row.notes}
                      </p>
                    )}
                    {row.setNotes?.some((cue) => cue?.trim()) && (
                      <ul aria-label="Work-set cues" className="mt-2 space-y-1 text-sm">
                        {row.setNotes.map((cue, index) => cue?.trim() ? (
                          <li key={index} className="whitespace-pre-wrap break-words">
                            <span className="font-medium">Set {index + 1}</span> · {cue}
                          </li>
                        ) : null)}
                      </ul>
                    )}
                  </div>
                  <FroggyFormDemoPanel />
                </article>
                </FroggyFormDemoProvider>
              </div>
            );
          })}
        </div>
      </section>
      {dayDetails?.[selectedIndex]}
    </div>
  );
}
