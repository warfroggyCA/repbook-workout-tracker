import { describe, expect, it, vi } from "vitest";
import {
  createSetDraftStore,
  hydratePreviousComparableWeight,
  setDraftKey,
  type SetDraft,
} from "@/components/session/active-set-drafts";

const draft: SetDraft = {
  entryText: { weight: "92." }, weight: null, weightUnit: "lb", reps: 11,
  distanceKm: null, durationSeconds: null, rpe: 8, rir: null,
  techniqueIssue: "bracing", limitationCause: null,
  pain: { bodyPart: "back", severity: 4, note: "First attempt only" },
  note: "Keep this with set one",
};

describe("active set drafts", () => {
  const key = setDraftKey("owner:workout", "slot", "one", "lift:total:lb", "total_system")!;
  it("keeps exact edits private to one tab, owner, workout, set, exercise and measurement", () => {
    const store = createSetDraftStore();
    store.write(key, draft);
    expect(createSetDraftStore().read(key)).toBeUndefined();
    for (const other of [
      setDraftKey("other:workout", "slot", "one", "lift:total:lb", "total_system"),
      setDraftKey("owner:later", "slot", "one", "lift:total:lb", "total_system"),
      setDraftKey("owner:workout", "slot-2", "one", "lift:total:lb", "total_system"),
      setDraftKey("owner:workout", "slot", "two", "lift:total:lb", "total_system"),
      setDraftKey("owner:workout", "slot", "extra", "lift:total:lb", "total_system"),
      setDraftKey("owner:workout", "slot", "one", "other:total:lb", "total_system"),
      setDraftKey("owner:workout", "slot", "one", "lift:total:kg", "total_system"),
      setDraftKey("owner:workout", "slot", "one", "lift:total:lb", "added_plates"),
      setDraftKey("owner:workout", "slot", undefined, "lift:total:lb", "total_system"),
    ]) {
      expect(store.read(other)).toBeUndefined();
      if (other !== setDraftKey("owner:workout", "slot", "one", "lift:total:lb", "added_plates")) {
        expect(store.readForEntry(other)).toBeUndefined();
      }
    }
    expect(store.read(key)).toEqual(draft);
  });

  it("keeps the latest non-weight fields when the setup resolves, including on a return to the first choice", () => {
    const store = createSetDraftStore();
    const pending = setDraftKey("owner:workout", "slot", "one", "lift:total:lb", "legacy_unknown")!;
    const typed = { ...draft, entryText: { reps: "07", weight: "92." }, reps: 7 };
    store.write(pending, typed);
    const resolved = store.readForEntry(key)!;
    expect(resolved).toBe(store.readForEntry(key));
    expect(resolved).toMatchObject({
      reps: 7, rpe: 8, pain: draft.pain, note: draft.note, techniqueIssue: "bracing",
      entryText: { reps: "07" }, weight: null, weightUnit: null, earlierWeight: "92.",
    });
    expect(Object.hasOwn(resolved.entryText!, "weight")).toBe(false);
    expect(hydratePreviousComparableWeight({ draft: resolved, weight: 150, unit: "lb" })).toBe(resolved);
    const edited = {
      ...resolved, note: "Revised", reps: 9, pain: null, techniqueIssue: null,
      entryText: { reps: "9", weight: "115" }, weight: 115, weightUnit: "lb" as const,
      earlierWeight: undefined,
    };
    store.write(key, edited);
    store.forgetSubmitted(pending, typed);
    store.forgetSubmitted(key, resolved);
    expect(store.pendingLimits("owner:workout", new Map([["one", "slot"]]))).toEqual([]);
    expect(store.readForEntry(pending)).toMatchObject({
      entryText: { weight: "92.", reps: "9" }, weight: null, pain: null, note: "Revised", reps: 9,
    });
    expect(store.readForEntry(key)).toBe(edited);
    store.forgetSubmitted(key, edited);
    expect(store.readForEntry(pending)).toBeUndefined();
    expect(store.readForEntry(key)).toBeUndefined();
  });

  it("refreshes only the automatic load on a changed meaning and clears the projected submission", () => {
    const store = createSetDraftStore();
    const other = setDraftKey("owner:workout", "slot", "one", "lift:total:lb", "added_plates")!;
    store.write(key, { ...draft, entryText: { reps: "7" }, weight: 100, reps: 7 });
    const projected = store.readForEntry(other)!;
    expect(hydratePreviousComparableWeight({ draft: projected, weight: 75, unit: "lb" }))
      .toMatchObject({ note: draft.note, reps: 7, weight: 75, weightUnit: "lb" });
    store.forgetSubmitted(other, projected);
    expect(store.read(key)).toBeUndefined();
  });

  it("restricts a preview only for a pending set with an unfinished limitation in this workout", () => {
    const store = createSetDraftStore();
    const pending = new Map([["one", "slot"]]);
    store.write(key, draft);
    expect(store.pendingLimits("owner:workout", pending)).toEqual(["slot"]);
    expect(store.pendingLimits("other:workout", pending)).toEqual([]);
    expect(store.pendingLimits("owner:workout", new Map([["one", "other"]]))).toEqual([]);
    expect(store.pendingLimits("owner:workout", new Map())).toEqual([]);
    expect(store.read(key)).toBe(draft);
    store.write(key, { ...draft, pain: null, techniqueIssue: null });
    expect(store.pendingLimits("owner:workout", pending)).toEqual([]);
  });

  it("only clears the submitted version and stops notifying after unmount", () => {
    const store = createSetDraftStore();
    const listener = vi.fn();
    const stop = store.subscribe(key, listener);
    store.write(key, draft);
    const edited = { ...draft, note: "A newer edit" };
    store.write(key, edited);
    store.forgetSubmitted(key, draft);
    expect(store.read(key)).toBe(edited);
    expect(listener).toHaveBeenCalledTimes(2);
    stop();
    store.forgetSubmitted(key, edited);
    expect(store.read(key)).toBeUndefined();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("replaces only the automatic weight when setup changes after a reps edit", () => {
    const store = createSetDraftStore();
    const original = { ...draft, weight: 150, entryText: { reps: "11" } };
    store.write(key, original);
    const current = (weight: number | null) => hydratePreviousComparableWeight({
      draft: store.read(key)!,
      weight,
      unit: weight == null ? null : "lb",
    });
    expect(current(150)).toBe(original);
    expect(current(null)).toEqual({ ...original, weight: null, weightUnit: null });
    const fallback = current(100);
    expect(fallback).toEqual({ ...original, weight: 100 });
    store.write(key, { ...fallback, rpe: 9 });
    expect(current(75)).toEqual({ ...original, rpe: 9, weight: 75 });
    store.forgetSubmitted(key, original);
    expect(store.read(key)).toEqual({ ...fallback, rpe: 9 });
  });

  it("preserves typed, partial, cleared and stepped input during a same-meaning equipment change", () => {
    for (const edit of [
      { weight: 135, entryText: { weight: "135" } },
      { weight: null, entryText: { weight: "92." } },
      { weight: null, entryText: { weight: "" } },
      { weight: 155, entryText: { weight: undefined } },
    ]) {
      const edited = { ...draft, ...edit };
      for (const weight of [null, 100, 75]) {
        expect(hydratePreviousComparableWeight({
          draft: edited, weight, unit: weight == null ? null : "lb",
        })).toBe(edited);
      }
    }
  });
});
