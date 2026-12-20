// A day can have both ordinary notes and a separate reviewed planning note.
export function distinctPlanningNote(
  notes: string | null | undefined,
  planningNote: string | null | undefined,
): string | null {
  const text = planningNote?.trim();
  return text && text !== notes?.trim() ? text : null;
}
