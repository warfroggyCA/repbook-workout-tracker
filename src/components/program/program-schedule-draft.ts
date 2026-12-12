import {
  programScheduleDocumentSchema,
  type ProgramScheduleDocument,
} from "@/lib/program-schedule";
import { addLocalDays, localDateDifference } from "@/lib/workout-calendar";

export type RoutineOption = { lineageId: string; name: string };
export type SlotDraft = { id: string; selection: string };

export type SimpleScheduleDraft = {
  phaseId: string;
  phaseName: string;
  phaseNotes: string;
  startsOn: string;
  durationWeeks: string;
  explicitTargetEnd: boolean;
  scheduleKind: "fixed_7_day" | "rolling";
  rotationDays: string;
  slots: SlotDraft[];
  cardio: {
    modality: string;
    minMinutes: string;
    maxMinutes: string;
    intensity: string;
    notes: string;
  };
};

export const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
export const defaultCardio = {
  modality: "Elliptical", minMinutes: "20", maxMinutes: "25", intensity: "RPE 3–4", notes: "",
};

// The simple editor must be able to round-trip the whole saved document.
export function simpleDraft(document: ProgramScheduleDocument): SimpleScheduleDraft | null {
  if (document.phases.length !== 1) return null;
  const phase = document.phases[0];
  if (
    phase.boundary.kind !== "program_week_range" ||
    phase.boundary.startWeek !== 1 ||
    phase.boundary.endWeek > 104 ||
    phase.schedule.days.length > 14
  ) return null;
  const cardio = phase.schedule.days.map((day) => day.event).filter((event) => event.kind === "cardio");
  const first = cardio[0];
  if (cardio.some((event) =>
    event.durationMinutes.min !== first.durationMinutes.min ||
    event.durationMinutes.max !== first.durationMinutes.max ||
    event.modality !== first.modality ||
    event.intensity !== first.intensity ||
    event.notes !== first.notes
  )) return null;
  return {
    phaseId: phase.id,
    phaseName: phase.name,
    phaseNotes: phase.notes ?? "",
    startsOn: document.startsOn,
    durationWeeks: String(phase.boundary.endWeek),
    explicitTargetEnd: document.targetEndsOn !== undefined,
    scheduleKind: phase.schedule.kind,
    rotationDays: String(phase.schedule.days.length),
    slots: phase.schedule.days.map(({ event }) => ({
      id: event.id,
      selection: event.kind === "resistance" ? `resistance:${event.routineLineageId}` : event.kind,
    })),
    cardio: first ? {
      modality: first.modality,
      minMinutes: String(first.durationMinutes.min),
      maxMinutes: String(first.durationMinutes.max),
      intensity: first.intensity ?? "",
      notes: first.notes ?? "",
    } : defaultCardio,
  };
}

function wholeNumber(value: string, limit: number) {
  const number = Number(value);
  return /^\d+$/.test(value) && number >= 1 && number <= limit ? number : null;
}

export function visibleDayCount(draft: SimpleScheduleDraft) {
  return draft.scheduleKind === "fixed_7_day" ? 7 : wholeNumber(draft.rotationDays, 14);
}

// Keep every slot and its original identity until the reviewed schedule saves.
// A transient empty value or the first digit of "12" must never truncate it.
export function changeRotation(
  draft: SimpleScheduleDraft,
  scheduleKind: SimpleScheduleDraft["scheduleKind"],
  rotationDays = draft.rotationDays,
): SimpleScheduleDraft {
  const next = { ...draft, scheduleKind, rotationDays };
  const count = visibleDayCount(next);
  if (count && count > draft.slots.length) {
    next.slots = Array.from({ length: count }, (_, index) =>
      draft.slots[index] ?? { id: crypto.randomUUID(), selection: "rest" },
    );
  }
  return next;
}

export function slotLabel(slot: SlotDraft, routines: RoutineOption[]) {
  if (slot.selection === "rest") return "Rest";
  if (slot.selection === "recovery") return "Recovery";
  if (slot.selection === "cardio") return "Cardio";
  return routines.find((routine) => `resistance:${routine.lineageId}` === slot.selection)?.name
    ?? "Routine unavailable";
}

export function reviewSimpleDraft(draft: SimpleScheduleDraft, routines: RoutineOption[]) {
  const count = visibleDayCount(draft);
  if (!count) return { error: "Enter 1 to 14 days for the rotation." };
  const weeks = wholeNumber(draft.durationWeeks, 104);
  if (!weeks) return { error: "Enter 1 to 104 whole weeks." };
  if (!draft.phaseName.trim()) return { error: "Name this phase." };
  if (!draft.startsOn) return { error: "Choose a start date." };

  const slots = draft.slots.slice(0, count);
  if (slots.some((slot) => slot.selection.startsWith("resistance:") &&
    !routines.some((routine) => `resistance:${routine.lineageId}` === slot.selection))) {
    return { error: "Choose a replacement for each unavailable routine." };
  }
  const min = wholeNumber(draft.cardio.minMinutes, 1440);
  const max = wholeNumber(draft.cardio.maxMinutes, 1440);
  if (slots.some((slot) => slot.selection === "cardio")) {
    if (!draft.cardio.modality.trim()) return { error: "Enter the type of cardio." };
    if (!min || !max || min > max) {
      return { error: "Enter 1 to 1,440 whole minutes. The maximum must be at least the minimum." };
    }
  }
  const days = slots.map((slot, index) => {
    const event = slot.selection.startsWith("resistance:")
      ? { id: slot.id, kind: "resistance", routineLineageId: slot.selection.slice("resistance:".length) }
      : slot.selection === "cardio"
        ? {
            id: slot.id,
            kind: "cardio",
            modality: draft.cardio.modality,
            durationMinutes: { min, max },
            ...(draft.cardio.intensity.trim() && { intensity: draft.cardio.intensity }),
            ...(draft.cardio.notes.trim() && { notes: draft.cardio.notes }),
          }
        : { id: slot.id, kind: slot.selection };
    return draft.scheduleKind === "fixed_7_day"
      ? { isoWeekday: index + 1, event }
      : { position: index + 1, event };
  });
  let endsOn: string;
  try {
    endsOn = addLocalDays(draft.startsOn, weeks * 7 - 1);
  } catch {
    return { error: "Choose a valid start date." };
  }
  const parsed = programScheduleDocumentSchema.safeParse({
    schemaVersion: "program-schedule/1",
    startsOn: draft.startsOn,
    ...(draft.explicitTargetEnd && { targetEndsOn: endsOn }),
    phases: [{
      id: draft.phaseId, name: draft.phaseName, order: 1,
      ...(draft.phaseNotes.trim() && { notes: draft.phaseNotes }),
      boundary: { kind: "program_week_range", startWeek: 1, endWeek: weeks },
      schedule: draft.scheduleKind === "fixed_7_day"
        ? { kind: draft.scheduleKind, days }
        : { kind: draft.scheduleKind, days, lengthDays: count },
    }],
  });
  if (!parsed.success) return { error: "Check the dates and details for this phase." };
  return { document: parsed.data, omitted: draft.slots.slice(count) };
}

// Advanced schedules are read-only. For an explicit repeat, shift all absolute
// dates by the same number of local calendar days. Week ranges stay relative.
export function reviewRepeatedSchedule(
  source: ProgramScheduleDocument,
  startsOn: string,
  routines: RoutineOption[],
) {
  if (source.phases.some((phase) => phase.schedule.days.some(({ event }) =>
    event.kind === "resistance" &&
    !routines.some((routine) => routine.lineageId === event.routineLineageId),
  ))) return { error: "This schedule uses a routine that is no longer available. Check your Program first." };
  try {
    const offset = localDateDifference(startsOn, source.startsOn);
    const parsed = programScheduleDocumentSchema.safeParse({
      ...source,
      startsOn,
      ...(source.targetEndsOn && { targetEndsOn: addLocalDays(source.targetEndsOn, offset) }),
      phases: source.phases.map((phase) => phase.boundary.kind === "program_week_range"
        ? phase
        : {
            ...phase,
            boundary: {
              ...phase.boundary,
              startsOn: addLocalDays(phase.boundary.startsOn, offset),
              endsOn: addLocalDays(phase.boundary.endsOn, offset),
            },
          }),
    });
    if (parsed.success) return { document: parsed.data, omitted: [] };
  } catch {
    // Incomplete date entry or a cycle beyond the supported calendar.
  }
  return { error: "Choose a valid start date for the whole cycle." };
}
