import { useCallback, useSyncExternalStore } from "react";
import type { EntryMeasure } from "@/lib/set-entry-number";
import type { LimitationCause, PainBodyPart, TechniqueIssue } from "@/lib/set-exception-context";
import type { SetLoadEntryMeaning } from "@/lib/set-metric-semantics";
import type { LoadUnit } from "@/lib/units";

export type SetDraft = {
  entryText?: Partial<Record<EntryMeasure, string>>;
  /** An explicit load from a different setup is visible for review only. */
  earlierWeight?: string;
  weight: number | null;
  weightUnit: LoadUnit | null;
  reps: number | null;
  distanceKm: number | null;
  durationSeconds: number | null;
  rpe: number | null;
  rir: number | null;
  techniqueIssue: TechniqueIssue | null;
  limitationCause: LimitationCause | null;
  pain: {
    bodyPart: PainBodyPart | null;
    severity: number | null;
    note: string | null;
  } | null;
  note: string;
};

export function setDraftKey(
  workoutKey: string,
  sessionExerciseId: string,
  occurrenceId: string | undefined,
  measurementIdentity: string,
  loadEntryMeaning: SetLoadEntryMeaning | null,
) {
  return occurrenceId
    ? JSON.stringify([workoutKey, sessionExerciseId, occurrenceId, measurementIdentity, loadEntryMeaning])
    : null;
}

// The last part of a draft key distinguishes total weight, each stack, etc.
// Reps and notes still belong to the same set if only this part changes.
function draftScope(key: string) {
  return JSON.stringify((JSON.parse(key) as unknown[]).slice(0, 4));
}

function sharedFields(draft: SetDraft): SetDraft {
  const entryText = { ...draft.entryText };
  const editedWeight = Object.hasOwn(entryText, "weight");
  const earlierWeight = editedWeight
    ? entryText.weight ?? String(draft.weight ?? "")
    : draft.earlierWeight;
  delete entryText.weight;
  return { ...draft, entryText, weight: null, weightUnit: null, earlierWeight };
}

function restoreOwnWeight(common: SetDraft, own: SetDraft): SetDraft {
  const edited = Object.hasOwn(own.entryText ?? {}, "weight");
  if (!edited) return common;
  return {
    ...common,
    entryText: { ...common.entryText, weight: own.entryText?.weight },
    weight: own.weight,
    weightUnit: own.weightUnit,
    earlierWeight: undefined,
  };
}

// Immutable snapshots survive a Server Component refresh in this tab only.
// No render writes, storage writes, or shared server-side draft initialization.
export function createSetDraftStore() {
  const drafts = new Map<string, { shared: SetDraft; exact: Map<string, SetDraft> }>();
  const subscriptions = new Map<string, Set<() => void>>();
  function notify(scope: string) {
    for (const listener of subscriptions.get(scope) ?? []) listener();
  }
  function readForEntry(key: string | null) {
    if (key == null) return undefined;
    const group = drafts.get(draftScope(key));
    return group?.exact.get(key) ?? group?.shared;
  }
  return {
    read(key: string | null) {
      return key == null ? undefined : drafts.get(draftScope(key))?.exact.get(key);
    },
    readForEntry,
    pendingLimits(workout: string, pending: ReadonlyMap<string, string | null>) {
      const restricted = new Set<string>();
      for (const [scope, { shared }] of drafts) {
        if (!(shared.pain || shared.limitationCause || shared.techniqueIssue)) continue;
        const [ownerWorkout, slot, step] = JSON.parse(scope) as string[];
        if (ownerWorkout === workout && slot && step && pending.get(step) === slot) restricted.add(slot);
      }
      return [...restricted];
    },
    subscribe(key: string | null, listener: () => void) {
      if (key == null) return () => {};
      const scope = draftScope(key);
      const listeners = subscriptions.get(scope) ?? new Set<() => void>();
      subscriptions.set(scope, listeners);
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (!listeners.size) subscriptions.delete(scope);
      };
    },
    write(key: string, draft: SetDraft) {
      const scope = draftScope(key);
      const shared = sharedFields(draft);
      const exact = drafts.get(scope)?.exact ?? new Map<string, SetDraft>();
      // A → B → A must never restore an old note, pain flag or rep count.
      for (const [other, prior] of exact) {
        if (other !== key) exact.set(other, restoreOwnWeight(shared, prior));
      }
      exact.set(key, draft);
      drafts.set(scope, { shared, exact });
      notify(scope);
    },
    forgetSubmitted(key: string | null, submitted: SetDraft | undefined) {
      // A delayed queue response cannot clear a newer edit or another set.
      if (key == null || !submitted || readForEntry(key) !== submitted) return;
      const scope = draftScope(key);
      drafts.delete(scope);
      notify(scope);
    },
  };
}

const store = createSetDraftStore();
export const pendingSetDraftLimits = store.pendingLimits;
const emptyServerSnapshot = () => undefined;

// The draft is keyed by measurement meaning, so changing equipment can leave
// reps, notes and explicit weights in place. An automatic weight always comes
// from the current setup, even when the new suggestion is blank or still loading.
export function hydratePreviousComparableWeight(input: {
  draft: SetDraft;
  weight: number | null;
  unit: LoadUnit | null;
}) {
  const { draft, weight } = input;
  const weightUnit = weight == null ? null : input.unit;
  if (
    draft.earlierWeight != null ||
    Object.hasOwn(draft.entryText ?? {}, "weight") ||
    (draft.weight === weight && draft.weightUnit === weightUnit)
  ) return draft;
  return { ...draft, weight, weightUnit };
}

export function useSetDraft(
  key: string | null,
  initial: SetDraft,
) {
  const cached = useSyncExternalStore(
    useCallback((listener) => store.subscribe(key, listener), [key]),
    () => store.readForEntry(key),
    emptyServerSnapshot,
  );
  // An edit must start from the same value the user sees, including a
  // comparison that arrived after a reps-only edit.
  const project = (draft: SetDraft) => hydratePreviousComparableWeight({
    draft,
    weight: initial.weight,
    unit: initial.weightUnit,
  });
  const draft = project(cached ?? initial);
  const setDraft: React.Dispatch<React.SetStateAction<SetDraft>> = (update) => {
    if (key == null) return;
    const current = project(store.readForEntry(key) ?? initial);
    const next = typeof update === "function" ? update(current) : update;
    if (next === current) return;
    const confirmed = next.earlierWeight != null && Object.hasOwn(next.entryText ?? {}, "weight");
    store.write(key, confirmed ? { ...next, earlierWeight: undefined } : next);
  };
  return { draft, setDraft, forgetSubmitted: () => store.forgetSubmitted(key, cached) };
}
