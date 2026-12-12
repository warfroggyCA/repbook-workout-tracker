import type { TodayData } from "@/services/today";

export function occurrenceTitle(occurrence: TodayData["inProgressOccurrences"][number]) {
  if (occurrence.kind === "day_warmup") {
    return occurrence.label ?? "Day warm-up";
  }
  if (occurrence.kind === "exercise_warmup") {
    return `${occurrence.plannedExerciseName ?? "Exercise"} warm-up${
      occurrence.label ? ` — ${occurrence.label}` : ""
    }`;
  }
  const exercise = occurrence.plannedExerciseName ?? "Exercise";
  return occurrence.workingSetLabel ? `${exercise} · ${occurrence.workingSetLabel}` : exercise;
}

export function occurrencePrescription(
  occurrence: TodayData["inProgressOccurrences"][number],
  { includeRest = true }: { includeRest?: boolean } = {},
) {
  // An added set may retain the preceding load under an older equipment
  // setup. Only the set editor can verify it as a starting weight.
  if (occurrence.origin === "ad_hoc") {
    return includeRest && occurrence.plannedRestSec != null
      ? `Added to this workout · ${occurrence.plannedRestSec}s rest after`
      : "Added to this workout";
  }
  const details: string[] = [];
  if (occurrence.plannedRepsMin != null) {
    details.push(
      occurrence.plannedRepsMax != null &&
        occurrence.plannedRepsMax !== occurrence.plannedRepsMin
        ? `${occurrence.plannedRepsMin}–${occurrence.plannedRepsMax} reps`
        : `${occurrence.plannedRepsMin} ${occurrence.plannedRepsMin === 1 ? "rep" : "reps"}`,
    );
  }
  if (occurrence.plannedLoad != null && occurrence.plannedLoadUnit) {
    details.push(`${occurrence.plannedLoad} ${occurrence.plannedLoadUnit}`);
  } else if (occurrence.plannedLoadPercent != null) {
    details.push(`${occurrence.plannedLoadPercent}% of work weight`);
  } else if (occurrence.plannedLoadText) {
    details.push(occurrence.plannedLoadText);
  }
  if (occurrence.groupRound != null) {
    const member = occurrence.groupMemberOrderIdx == null
      ? "" : `, member ${occurrence.groupMemberOrderIdx + 1}`;
    details.push(`group round ${occurrence.groupRound}${member}`);
  }
  if (includeRest && occurrence.plannedRestSec != null) {
    details.push(`${occurrence.plannedRestSec}s rest after`);
  }
  return details.join(" · ");
}

export function resumeUpNext(occurrence: TodayData["inProgressOccurrences"][number]) {
  // Added sets can start from the preceding performed weight. Only a frozen
  // planned occurrence can describe the Program, and only for its own movement.
  const matches = occurrence.kind === "day_warmup"
    ? occurrence.currentExerciseId == null && occurrence.plannedExerciseId == null
    : occurrence.currentExerciseId != null && occurrence.currentExerciseId === occurrence.plannedExerciseId;
  let detail: string | null = null;
  if (occurrence.origin === "ad_hoc") {
    detail = occurrencePrescription(occurrence, { includeRest: false });
  } else if (occurrence.origin === "planned" && matches) {
    const target = occurrencePrescription(occurrence, { includeRest: false });
    if (target) detail = `Plan · ${target}`;
  }
  return {
    title: occurrenceTitle({
      ...occurrence,
      plannedExerciseName: occurrence.currentExerciseName ?? occurrence.plannedExerciseName,
    }),
    detail,
  };
}
