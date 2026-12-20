import type { StoredProgramDocument } from "@/lib/program-document";
import type { ProgramReviewChange } from "@/lib/program-review-contract";

export const LARGE_GROUP_SIZE = 4;

// Only call attention to explicit instructions. Never infer membership from prose.
export function hasStandaloneInstruction(notes: string | null) {
  return notes?.split(/[.!?;\n]/).some((sentence) =>
    /\b(?:stand[ -]?alone|straight sets? only|do not (?:pair|group|superset)|no supersets?)\b/i.test(sentence) &&
    !/\b(?:not|never|isn’t|isn't)\s+(?:a\s+)?stand[ -]?alone\b/i.test(sentence)
  ) ?? false;
}

export function hasLargeGroup(document: StoredProgramDocument) {
  return document.days.some(day => day.supersets.some(group =>
    day.exercises.filter(slot => slot.supersetKey === group.key).length >= LARGE_GROUP_SIZE));
}

type Day = StoredProgramDocument["days"][number];

function groups(day: Day | undefined, name: (id: string) => string) {
  return new Map(day?.supersets.map((group, index) => {
    const members = day.exercises.filter(slot => slot.supersetKey === group.key)
      .sort((a, b) => ("groupMemberOrderIdx" in a ? Number(a.groupMemberOrderIdx) : 0) -
        ("groupMemberOrderIdx" in b ? Number(b.groupMemberOrderIdx) : 0));
    const rounds = "plannedRounds" in group && group.plannedRounds != null
      ? group.plannedRounds + (group.plannedRounds === 1 ? " round" : " rounds")
      : "Rounds unspecified";
    const rest = "restBetweenMembersSec" in group ? group.restBetweenMembersSec + "s" : "Unknown rest";
    const list = members.map((slot, i) => (i + 1) + ". " + name(slot.exerciseId) +
      " (" + slot.sets + (slot.sets === 1 ? " set)" : " sets)"));
    return [group.key, {
      index, group, count: members.length,
      identity: members.map(slot => [slot.lineageId, slot.exerciseId, slot.sets]),
      description: [group.name + " · " + members.length + " exercises · " + rounds,
        rest + " between exercises · " + group.restAfterRoundSec + "s after each round", ...list].join("\n"),
    }] as const;
  }));
}

export function reviewGroupChanges(base: StoredProgramDocument, next: StoredProgramDocument,
  name: (id: string) => string): ProgramReviewChange[] {
  const changes: ProgramReviewChange[] = [];
  const previous = new Map(base.days.map(day => [day.lineageId, day]));
  const future = new Map(next.days.map(day => [day.lineageId, day]));
  for (const id of new Set([...previous.keys(), ...future.keys()])) {
    const before = groups(previous.get(id), name);
    const after = groups(future.get(id), name);
    for (const key of new Set([...before.keys(), ...after.keys()])) {
      const from = before.get(key);
      const to = after.get(key);
      if (JSON.stringify(from) === JSON.stringify(to)) continue;
      changes.push({
        kind: "grouping", path: "days." + id + ".groups." + key,
        label: (future.get(id) ?? previous.get(id))!.name + " · " +
          (!to ? "Remove group" : !from ? "New group" : "Changed group"),
        before: from?.description ?? "No group",
        after: to?.description ?? "Group removed",
        largeGroup: (to?.count ?? 0) >= LARGE_GROUP_SIZE,
      });
    }
  }
  return changes;
}
