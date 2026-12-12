import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  enqueueOccurrenceMutation,
  enqueueOccurrenceMutationOutboxEntry,
  OCCURRENCE_MUTATION_OUTBOX_LOCK_NAME,
  readOccurrenceMutationOutbox,
  type NewOccurrenceMutationOutboxEntry,
} from "@/lib/occurrence-mutation-outbox";
import {
  enqueueWorkoutSetOutboxEntry,
  markWorkoutSetNeedsAttention,
  readWorkoutSetOutbox,
  WORKOUT_SET_OUTBOX_STORAGE_KEY,
  WORKOUT_SET_OUTBOX_LOCK_NAME,
  workoutCommandDeliveryLockName,
  subscribeToWorkoutSetOutboxStatus,
  withWorkoutCommandDeliveryLock,
  type NewWorkoutSetOutboxEntry,
} from "@/lib/workout-set-outbox";
import { enqueueEquipmentSelectionOutboxEntry } from "@/lib/equipment-selection-outbox";
import { matchesDeviceSave, recoverDeviceSave } from "@/lib/device-save-recovery";
import { readWorkoutCommandQueue } from "@/lib/workout-command-queue";
import {
  discardSignOutDeviceWork,
  getSignOutDeviceWorkSnapshot,
} from "@/lib/sign-out-device-work";
import { finishRecoveryKeys } from "@/lib/workout-finish-recovery";
import {
  CONTEXTUAL_NOTE_OUTBOX_STORAGE_KEY,
  CONTEXTUAL_NOTE_OUTBOX_LOCK_NAME,
  enqueueContextualNote,
  readContextualNoteOutbox,
  type NewContextualNoteOutboxEntry,
} from "@/lib/contextual-note-outbox";
import {
  enqueueLiveCoachMessage,
  LIVE_COACH_OUTBOX_STORAGE_KEY,
  LIVE_COACH_OUTBOX_LOCK_NAME,
  readLiveCoachOutbox,
} from "@/lib/live-coach-outbox";
import { deploymentRecoveryRequired } from "@/lib/deployment-recovery";
import { endDeviceSession, watchDeviceSession } from "@/lib/device-session";
import { createRestTimer, REST_TIMER_LOCK_NAME, REST_TIMER_STORAGE_KEY } from "@/lib/rest-timer";
const actions = vi.hoisted(() => ({
  logSet: vi.fn(),
  setSessionEquipmentSelection: vi.fn(),
  mutateOccurrence: vi.fn(),
  stream: vi.fn(),
}));
vi.mock("@/app/actions/sessions", () => ({
  logSet: actions.logSet,
  setSessionEquipmentSelection: actions.setSessionEquipmentSelection,
  mutateOccurrence: actions.mutateOccurrence,
}));
vi.mock("@/app/actions/contextual-notes", () => ({
  createContextualNoteAction: vi.fn(),
}));
vi.mock("@/lib/live-coach-client", () => ({
  publishLiveCoachClientEvent: vi.fn(),
  streamLiveCoachResponse: actions.stream,
}));
import { syncNextEntry } from "@/components/session/workout-set-outbox-sync";
import { syncNextOccurrenceMutation } from "@/components/session/occurrence-mutation-outbox-sync";
import { syncContextualNoteEntry } from "@/components/contextual-notes/contextual-note-outbox-sync";
import { syncLiveCoachEntry } from "@/components/session/live-coach-outbox-sync";

const id = (n: number) =>
  `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const owner = id(1),
  session = id(2);
class MemoryStorage {
  values = new Map<string, string>();
  get length() {
    return this.values.size;
  }
  key(index: number) {
    return [...this.values.keys()][index] ?? null;
  }
  getItem(key: string) {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.values.set(key, value);
  }
  removeItem(key: string) {
    this.values.delete(key);
  }
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function occurrence(n = 10): NewOccurrenceMutationOutboxEntry {
  return {
    clientKey: id(n),
    ownerId: owner,
    sessionId: session,
    occurrenceId: id(3),
    label: "Synthetic warm-up",
    expectedRevision: 0,
    operation: "skip",
    reason: "user_skipped",
    note: null,
    createdAtISO: new Date(n * 1000).toISOString(),
  };
}
function set(): NewWorkoutSetOutboxEntry {
  return {
    clientKey: id(9),
    ownerId: owner,
    sessionId: session,
    sessionExerciseId: id(4),
    performedExerciseId: id(5),
    performedSemanticsVersion: 1,
    performedLoadType: "barbell",
    performedLoadSemantics: "total",
    workoutName: "Synthetic workout",
    exerciseName: "Bench Press",
    setNo: 1,
    metricType: "weight_reps",
    weight: 100,
    weightUnit: "lb",
    reps: 8,
    distanceKm: null,
    durationSeconds: null,
    rpe: 8,
    note: null,
    equipmentSnapshotId: null,
    loadEntryMeaning: "legacy_unknown",
    createdAtISO: new Date(9000).toISOString(),
  };
}
function note(n = 20): NewContextualNoteOutboxEntry {
  return {
    clientKey: id(n),
    ownerId: owner,
    createdAtISO: new Date(n * 1000).toISOString(),
    payload: {
      clientKey: id(n),
      body: "Synthetic observation",
      coachVisible: true,
      inputMode: "typed",
      recordedAt: new Date(n * 1000).toISOString(),
      attachmentKind: "general",
      capturedContext: {
        schemaVersion: 1,
        destination: "today",
        workflow: null,
        workoutPhase: null,
        originatedFromSimulation: false,
        programDay: null,
        plannedExercise: null,
        performedExercise: null,
        occurrence: null,
        loadRepetitions: null,
        restContext: null,
        reviewContext: null,
      },
    },
  };
}
let storage: MemoryStorage;
let stop: () => void;
beforeEach(() => {
  storage = new MemoryStorage();
  const tails = new Map<string, Promise<unknown>>();
  vi.stubGlobal(
    "window",
    Object.assign(new EventTarget(), { localStorage: storage }),
  );
  vi.stubGlobal("navigator", {
    onLine: true,
    locks: {
      request: (key: string, _options: unknown, task: () => unknown) => {
        const result = (tails.get(key) ?? Promise.resolve()).then(task);
        tails.set(
          key,
          result.catch(() => {}),
        );
        return result;
      },
    },
  });
  vi.stubGlobal(
    "BroadcastChannel",
    class {
      postMessage() {}
      close() {}
      addEventListener() {}
    },
  );
  actions.logSet.mockReset();
  actions.setSessionEquipmentSelection.mockReset();
  actions.mutateOccurrence.mockReset();
  actions.stream.mockReset();
  vi.stubGlobal("document", new EventTarget());
  stop = watchDeviceSession(10, vi.fn());
});
afterEach(() => {
  stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function equipment(clientKey = id(40), predecessorSelectionClientKey: string | null = null) {
  return enqueueEquipmentSelectionOutboxEntry(storage, {
    clientKey,
    ownerId: owner,
    sessionId: session,
    sessionExerciseId: id(4),
    operation: "select",
    equipmentItemId: id(42),
    attachmentItemId: null,
    expectedCurrentSnapshotId: null,
    predecessorSelectionClientKey,
    provenance: "user_selected",
    equipmentLabel: "Synthetic bar",
    attachmentLabel: null,
  });
}

async function queueAll() {
  expect(enqueueWorkoutSetOutboxEntry(storage, set()).ok).toBe(true);
  expect(enqueueOccurrenceMutationOutboxEntry(storage, occurrence()).ok).toBe(true);
  expect(equipment().ok).toBe(true);
  expect((await enqueueContextualNote(note())).ok).toBe(true);
  await queueCoach();
}

async function queueCoach() {
  expect((await enqueueLiveCoachMessage({
    clientKey: id(30),
    ownerId: owner,
    sessionId: session,
    sessionExerciseId: id(4),
    exerciseName: "Synthetic exercise",
    completedSetId: null,
    messageKind: "question",
    inputMode: "text",
    content: "Synthetic question",
    activeRestTimerSeconds: 60,
    createdAtISO: new Date(1000).toISOString(),
  })).ok).toBe(true);
}

describe("reviewed device saves", () => {
  it.each(["discard", "retry", "sign out"] as const)(
    "does not run a queued %s after the owner kept unchanged copies in another tab",
    async (action) => {
      await queueAll();
      const held = deferred<void>();
      const lock = withWorkoutCommandDeliveryLock(owner, () => held.promise);
      const results = action === "sign out"
        ? [discardSignOutDeviceWork(owner, getSignOutDeviceWorkSnapshot(owner))]
        : readWorkoutCommandQueue(owner).map((item) => recoverDeviceSave(item, action));
      endDeviceSession(10);
      const kept = new Map(storage.values);
      held.resolve();
      await lock;
      expect((await Promise.all(results)).every((result) => !result.ok)).toBe(true);
      expect(storage.values).toEqual(kept);
    },
  );

  it("rechecks the sign-in before clearing a set and its timer after the last lock wait", async () => {
    expect(enqueueWorkoutSetOutboxEntry(storage, set()).ok).toBe(true);
    const [copy] = readWorkoutCommandQueue(owner);
    const timer = createRestTimer({
      ownerId: owner, sessionId: session, generationId: id(51), now: 1000, seconds: 60,
      sourceClientKey: copy.entry.clientKey, sourceSessionExerciseId: id(4), sourceOccurrenceId: id(52),
    });
    expect(timer).not.toBeNull();
    storage.setItem(REST_TIMER_STORAGE_KEY, JSON.stringify(timer));
    const request = navigator.locks.request;
    vi.stubGlobal("navigator", {
      onLine: true,
      locks: { request: (name: string, options: LockOptions, run: LockGrantedCallback<unknown>) => {
        if (name === REST_TIMER_LOCK_NAME) {
          // A different sign-in became current without a storage event in this document.
          storage.setItem("repbook:device-session:v1", JSON.stringify({ at: 11, closed: false }));
        }
        return request(name, options, run);
      } },
    });
    expect(await recoverDeviceSave(copy, "discard")).toMatchObject({ ok: false });
    expect(storage.getItem(REST_TIMER_STORAGE_KEY)).toBe(JSON.stringify(timer));
    expect(readWorkoutCommandQueue(owner)).toEqual([copy]);
  });

  it("keeps the reviewed copy after the protected layout remounts with the same sign-in", async () => {
    expect(enqueueWorkoutSetOutboxEntry(storage, set()).ok).toBe(true);
    const [copy] = readWorkoutCommandQueue(owner);
    const held = deferred<void>();
    const lock = withWorkoutCommandDeliveryLock(owner, () => held.promise);
    const removal = recoverDeviceSave(copy, "discard");
    stop();
    stop = watchDeviceSession(10, vi.fn());
    held.resolve();
    await lock;
    expect(await removal).toMatchObject({ ok: false });
    expect(readWorkoutCommandQueue(owner)).toEqual([copy]);
  });

  it("keeps the reviewed copy if this tab already lost its sign-in before discard", async () => {
    expect(enqueueWorkoutSetOutboxEntry(storage, set()).ok).toBe(true);
    const [copy] = readWorkoutCommandQueue(owner);
    endDeviceSession(10);
    expect(await recoverDeviceSave(copy, "discard")).toMatchObject({ ok: false });
    expect(readWorkoutCommandQueue(owner)).toEqual([copy]);
  });

  it("announces only an actual discard of the reviewed set, once", async () => {
    expect(enqueueWorkoutSetOutboxEntry(storage, set()).ok).toBe(true);
    const [copy] = readWorkoutCommandQueue(owner);
    const notify = vi.fn();
    const stop = subscribeToWorkoutSetOutboxStatus(notify);
    try {
      expect(await recoverDeviceSave(copy, "discard")).toEqual({ ok: true });
      expect(await recoverDeviceSave(copy, "discard")).toMatchObject({ ok: false });
      expect(notify).toHaveBeenCalledExactlyOnceWith({
        type: "discarded", clientKey: copy.entry.clientKey, sessionId: set().sessionId,
      });
    } finally {
      stop();
    }
  });

  it("retries and removes only the reviewed copy, without launching any transport", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await queueAll();
    const reviewed = readWorkoutCommandQueue(owner);
    expect(reviewed).toHaveLength(5);
    for (const command of reviewed) {
      expect(await recoverDeviceSave(command, "retry")).toEqual({ ok: true });
      expect(await recoverDeviceSave(command, "discard")).toEqual({ ok: true });
      expect(await recoverDeviceSave(command, "discard")).toMatchObject({ ok: false });
    }
    expect(readWorkoutCommandQueue(owner)).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
    expect(actions.logSet).not.toHaveBeenCalled();
    expect(actions.mutateOccurrence).not.toHaveBeenCalled();
    expect(actions.stream).not.toHaveBeenCalled();
  });

  it.each(["retry", "discard"] as const)("blocks %s after a same-key account swap behind a delivery lock", async (action) => {
    await queueAll();
    const waiting = deferred<void>();
    const lock = withWorkoutCommandDeliveryLock(owner, () => waiting.promise);
    const reviewed = readWorkoutCommandQueue(owner);
    const results = reviewed.map((command) => recoverDeviceSave(command, action));
    for (const [key, stored] of storage.values) {
      storage.setItem(key, stored.replaceAll(owner, id(99)));
    }
    const swapped = new Map(storage.values);
    waiting.resolve();
    await lock;
    expect((await Promise.all(results)).every((result) => !result.ok)).toBe(true);
    expect(storage.values).toEqual(swapped);
    expect(readWorkoutCommandQueue(id(99))).toHaveLength(5);
  });

  it("requires a fresh sign-out review for new Finish details and discards only reviewed queue entries", async () => {
    await queueAll();
    const reviewed = getSignOutDeviceWorkSnapshot(owner);
    const waiting = deferred<void>();
    const lock = withWorkoutCommandDeliveryLock(owner, () => waiting.promise);
    const clearing = discardSignOutDeviceWork(owner, reviewed);
    const keys = finishRecoveryKeys(owner, session);
    for (const key of keys) storage.setItem(key, "Unreadable synthetic finish");
    const before = new Map(storage.values);
    waiting.resolve();
    await lock;
    expect(await clearing).toMatchObject({ ok: false });
    expect(storage.values).toEqual(before);
    const latest = getSignOutDeviceWorkSnapshot(owner);
    expect(latest).toMatchObject({ finishDetails: "retained", canDiscardOwnerCopies: true });
    expect(await discardSignOutDeviceWork(owner, latest)).toMatchObject({
      ok: true, snapshot: { ownerEntryCount: 0, finishDetails: "retained", needsReview: true, canDiscardOwnerCopies: false },
    });
    expect(readWorkoutCommandQueue(owner)).toHaveLength(0);
    for (const key of keys) expect(storage.getItem(key)).toBe("Unreadable synthetic finish");
  });

  it("rechecks the original sign-out review after an equal count replacement", async () => {
    await queueAll();
    const reviewed = getSignOutDeviceWorkSnapshot(owner);
    const waiting = deferred<void>();
    const lock = withWorkoutCommandDeliveryLock(owner, () => waiting.promise);
    const clearing = discardSignOutDeviceWork(owner, reviewed);
    const key = LIVE_COACH_OUTBOX_STORAGE_KEY;
    storage.setItem(key, storage.getItem(key)!.replace("Synthetic question", "Replacement question"));
    const after = new Map(storage.values);
    waiting.resolve();
    await lock;
    expect(await clearing).toMatchObject({ ok: false });
    expect(storage.values).toEqual(after);
    const latest = getSignOutDeviceWorkSnapshot(owner);
    expect(latest).toEqual(reviewed);
    expect(latest).not.toBe(reviewed);
    expect(JSON.stringify(latest)).not.toContain("Replacement question");
    expect(await discardSignOutDeviceWork(owner, latest)).toMatchObject({ ok: true });
    expect(readWorkoutCommandQueue(owner)).toHaveLength(0);
  });

  it("keeps an ambiguous duplicate in quarantine and the first parsed copy intact", async () => {
    await queueAll();
    const reviewed = readWorkoutCommandQueue(owner).find((cmd) => cmd.kind === "coach")!;
    const key = LIVE_COACH_OUTBOX_STORAGE_KEY;
    const duplicate = { ...reviewed.entry, ownerId: id(99) };
    const raw = JSON.stringify({ version: 1, entries: [reviewed.entry, duplicate] });
    storage.setItem(key, raw);
    expect(readWorkoutCommandQueue(owner).find((cmd) => cmd.kind === "coach"))
      .toMatchObject({ ambiguous: true });
    expect(matchesDeviceSave(reviewed)).toBe(false);
    expect(await recoverDeviceSave(reviewed, "discard")).toMatchObject({ ok: false });
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await syncLiveCoachEntry(owner, reviewed.entry, vi.fn());
    expect(fetch).not.toHaveBeenCalled();
    expect(storage.getItem(key)).toBe(raw);
    // A conflicted observation must not prevent a later set from saving.
    actions.logSet.mockResolvedValue({ outcome: "saved", setId: id(6), occurrenceId: id(7), occurrenceRevision: 1 });
    await syncNextEntry(owner);
    expect(actions.logSet).toHaveBeenCalledOnce();
    expect(storage.getItem(key)).toBe(raw);
  });

  it("keeps a duplicated note in review without blocking a later workout change", async () => {
    await enqueueContextualNote(note(1));
    const [entry] = readContextualNoteOutbox(storage, owner).entries;
    const key = CONTEXTUAL_NOTE_OUTBOX_STORAGE_KEY;
    const raw = JSON.stringify({ version: 1, ownerId: owner, entries: [entry, entry] });
    storage.setItem(key, raw);
    expect(enqueueOccurrenceMutationOutboxEntry(storage, occurrence()).ok).toBe(true);
    const [review] = readWorkoutCommandQueue(owner);
    expect(review).toMatchObject({ kind: "note", ambiguous: true });
    expect(await recoverDeviceSave(review, "retry")).toMatchObject({ ok: false });
    actions.mutateOccurrence.mockResolvedValue({ outcome: "saved", occurrence: {} });
    await syncNextOccurrenceMutation(owner);
    expect(actions.mutateOccurrence).toHaveBeenCalledOnce();
    expect(storage.getItem(key)).toBe(raw);
  });

  it("keeps equipment until dependent sets and later choices are resolved", async () => {
    expect(equipment().ok).toBe(true);
    const [first] = readWorkoutCommandQueue(owner);
    expect(enqueueWorkoutSetOutboxEntry(storage, {
      ...set(), loadEntryMeaning: "total_system", equipmentSelectionClientKey: first.entry.clientKey,
    }).ok).toBe(true);
    expect(equipment(id(41), first.entry.clientKey).ok).toBe(true);
    expect(await recoverDeviceSave(first, "discard")).toMatchObject({
      ok: false, reason: expect.stringContaining("saved set"),
    });
    const dependent = readWorkoutCommandQueue(owner).find((cmd) => cmd.kind === "set")!;
    expect(await recoverDeviceSave(dependent, "discard")).toEqual({ ok: true });
    expect(await recoverDeviceSave(first, "discard")).toMatchObject({
      ok: false, reason: expect.stringContaining("later equipment"),
    });
  });

  it.each(["order", "stale"])("keeps %s retry barriers in the reviewed workout set", async (kind) => {
    expect(enqueueWorkoutSetOutboxEntry(storage, set()).ok).toBe(true);
    const result = markWorkoutSetNeedsAttention(
      storage, set().clientKey, "Review first", new Date(),
      kind === "order" ? {
        occurrenceId: id(50), occurrenceRevision: 1, sessionExerciseId: id(51),
        exerciseName: "Synthetic exercise", setNo: 1, groupRound: null,
        origin: "planned", isAddedSet: false, label: "Synthetic set",
      } : null,
      kind === "stale" ? "stale_occurrence" : null,
    );
    expect(result.ok).toBe(true);
    const [reviewed] = readWorkoutCommandQueue(owner);
    expect(await recoverDeviceSave(reviewed, "retry")).toMatchObject({ ok: false });
    expect(readWorkoutSetOutbox(storage).entries[0]).toEqual(reviewed.entry);
  });

  it("refuses unsafe recovery when storage changes, locks are absent or writes fail", async () => {
    expect(enqueueWorkoutSetOutboxEntry(storage, set()).ok).toBe(true);
    const [reviewed] = readWorkoutCommandQueue(owner);
    const key = WORKOUT_SET_OUTBOX_STORAGE_KEY;
    const original = storage.getItem(key)!;
    storage.setItem(key, original.replace('"weight":100', '"weight":90'));
    expect(await recoverDeviceSave(reviewed, "discard")).toMatchObject({ ok: false });
    storage.setItem(key, original);
    const denied = vi.spyOn(storage, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    expect(await recoverDeviceSave(reviewed, "retry")).toMatchObject({ ok: false });
    denied.mockRestore();
    vi.stubGlobal("navigator", { onLine: true });
    expect(await recoverDeviceSave(reviewed, "discard")).toMatchObject({ ok: false });
    expect(storage.getItem(key)).toBe(original);
  });
});

describe("mixed command transports", () => {
  it.each([
    ["set", workoutCommandDeliveryLockName(owner)],
    ["set", WORKOUT_SET_OUTBOX_LOCK_NAME],
    ["equipment", WORKOUT_SET_OUTBOX_LOCK_NAME],
    ["occurrence", OCCURRENCE_MUTATION_OUTBOX_LOCK_NAME],
    ["note", CONTEXTUAL_NOTE_OUTBOX_LOCK_NAME],
    ["coach", LIVE_COACH_OUTBOX_LOCK_NAME],
  ] as const)("does not dispatch %s after sign-out while waiting on %s", async (kind, lockName) => {
    if (kind === "set") expect(enqueueWorkoutSetOutboxEntry(storage, set()).ok).toBe(true);
    if (kind === "equipment") expect(equipment().ok).toBe(true);
    if (kind === "occurrence") expect(enqueueOccurrenceMutationOutboxEntry(storage, occurrence()).ok).toBe(true);
    if (kind === "note") expect((await enqueueContextualNote(note())).ok).toBe(true);
    if (kind === "coach") await queueCoach();

    const waiting = deferred<void>();
    const release = deferred<void>();
    const request = navigator.locks.request;
    vi.stubGlobal("navigator", {
      onLine: true,
      locks: { request: (name: string, options: LockOptions, run: LockGrantedCallback<unknown>) =>
        request(name, options, async (lock) => {
          if (name === lockName) {
            waiting.resolve();
            await release.promise;
          }
          return run(lock);
        }) },
    });
    const save = vi.fn();
    const post = vi.fn(async () => new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", post);
    const delivery = kind === "coach"
      ? syncLiveCoachEntry(owner, readLiveCoachOutbox(storage).entries[0], vi.fn())
      : kind === "note" ? syncContextualNoteEntry(owner, readContextualNoteOutbox(storage, owner).entries[0], save)
      : kind === "occurrence" ? syncNextOccurrenceMutation(owner)
      : syncNextEntry(owner);
    await waiting.promise;
    endDeviceSession(10);
    const kept = new Map(storage.values);
    release.resolve();
    await delivery;

    for (const send of [actions.logSet, actions.setSessionEquipmentSelection, actions.mutateOccurrence, save, post]) {
      expect(send).not.toHaveBeenCalled();
    }
    expect(storage.values).toEqual(kept);
  });

  it("accepts the exact receipt for a note dispatched before sign-out", async () => {
    expect((await enqueueContextualNote(note())).ok).toBe(true);
    const original = readContextualNoteOutbox(storage, owner).entries[0];
    const saved = deferred<unknown>();
    const save = vi.fn(() => saved.promise);
    const delivery = syncContextualNoteEntry(owner, original, save);
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    endDeviceSession(10);
    saved.resolve({ ok: true, clientKey: original.clientKey, payloadHash: original.payloadHash });
    await delivery;
    expect(readWorkoutCommandQueue(owner)).toHaveLength(0);
  });

  it("waits for a protected sign-in before resuming a retained set", async () => {
    expect(enqueueWorkoutSetOutboxEntry(storage, set()).ok).toBe(true);
    actions.logSet.mockResolvedValue({ outcome: "saved", setId: id(6), occurrenceId: id(7), occurrenceRevision: 1 });
    endDeviceSession(10);
    stop();
    await syncNextEntry(owner);
    expect(actions.logSet).not.toHaveBeenCalled();
    stop = watchDeviceSession(11, vi.fn());
    await syncNextEntry(owner);
    expect(actions.logSet).toHaveBeenCalledOnce();
    expect(readWorkoutCommandQueue(owner)).toHaveLength(0);
  });

  it.each(["saved", "rejected"])("keeps a replaced set when a delayed delivery is %s", async (outcome) => {
    expect(enqueueWorkoutSetOutboxEntry(storage, set()).ok).toBe(true);
    const saved = deferred<unknown>();
    actions.logSet.mockReturnValue(saved.promise);
    const delivery = syncNextEntry(owner);
    await vi.waitFor(() => expect(actions.logSet).toHaveBeenCalledOnce());
    const key = WORKOUT_SET_OUTBOX_STORAGE_KEY;
    const original = storage.getItem(key)!;
    const replacement = outcome === "saved"
      ? original.replace('"weight":100', '"weight":120')
      : original.replace(owner, id(99));
    expect(replacement).not.toBe(original);
    storage.setItem(key, replacement);
    saved.resolve({
      outcome: outcome === "saved" ? "saved" : "workout_not_active",
      setId: id(6),
      occurrenceId: id(7),
      occurrenceRevision: 1,
    });
    await delivery;
    expect(storage.getItem(key)).toBe(replacement);
  });

  it("keeps the original note identity while its in-flight confirmation is pending", async () => {
    await enqueueContextualNote(note());
    const saved = deferred<unknown>();
    const save = vi.fn(() => saved.promise);
    const original = readContextualNoteOutbox(storage, owner).entries[0];
    const delivery = syncContextualNoteEntry(owner, original, save);
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    const [reviewed] = readWorkoutCommandQueue(owner);
    expect(reviewed.entry.status).toBe("syncing");
    expect(await recoverDeviceSave(reviewed, "discard")).toMatchObject({ ok: false });
    saved.resolve({ ok: true, clientKey: original.clientKey, payloadHash: original.payloadHash });
    await delivery;
    expect(readWorkoutCommandQueue(owner)).toHaveLength(0);
  });

  it("holds a later skip until the earlier set is acknowledged, including competing callers", async () => {
    expect(enqueueWorkoutSetOutboxEntry(storage, set()).ok).toBe(true);
    expect(enqueueOccurrenceMutationOutboxEntry(storage, occurrence()).ok).toBe(
      true,
    );
    const saved = deferred<unknown>();
    actions.logSet.mockReturnValue(saved.promise);
    actions.mutateOccurrence.mockResolvedValue({
      outcome: "saved",
      occurrence: {},
    });
    const setDelivery = syncNextEntry(owner);
    await vi.waitFor(() => expect(actions.logSet).toHaveBeenCalledOnce());
    const skipDelivery = syncNextOccurrenceMutation(owner);
    await Promise.resolve();
    expect(actions.mutateOccurrence).not.toHaveBeenCalled();
    saved.resolve({
      outcome: "saved",
      setId: id(6),
      occurrenceId: id(7),
      occurrenceRevision: 1,
    });
    await Promise.all([setDelivery, skipDelivery]);
    expect(actions.mutateOccurrence).toHaveBeenCalledOnce();
    expect(readOccurrenceMutationOutbox(storage).entries).toEqual([]);
  });
  it("can retain another occurrence while a save is waiting, without reusing its timestamp", async () => {
    expect((await enqueueOccurrenceMutation(occurrence())).ok).toBe(true);
    const saved = deferred<unknown>();
    actions.mutateOccurrence.mockReturnValue(saved.promise);
    const delivery = syncNextOccurrenceMutation(owner);
    await vi.waitFor(() =>
      expect(actions.mutateOccurrence).toHaveBeenCalledOnce(),
    );
    const second = await enqueueOccurrenceMutation(occurrence(11));
    expect(second.ok).toBe(true);
    expect(readOccurrenceMutationOutbox(storage).entries).toHaveLength(2);
    const [first, later] = readOccurrenceMutationOutbox(storage).entries;
    expect(Date.parse(later.createdAtISO)).toBeGreaterThan(
      Date.parse(first.createdAtISO),
    );
    saved.resolve({ outcome: "saved", occurrence: {} });
    await delivery;
    expect(
      readOccurrenceMutationOutbox(storage).entries.map(
        (entry) => entry.clientKey,
      ),
    ).toEqual([id(11)]);
  });
  it("retains another note while a note acknowledgement is delayed", async () => {
    await enqueueContextualNote(note());
    const original = readContextualNoteOutbox(storage, owner).entries[0];
    const saved = deferred<unknown>();
    const save = vi.fn(() => saved.promise);
    const delivery = syncContextualNoteEntry(owner, original, save);
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect((await enqueueContextualNote(note(21))).ok).toBe(true);
    saved.resolve({
      ok: true,
      clientKey: original.clientKey,
      payloadHash: original.payloadHash,
    });
    await delivery;
    expect(
      readContextualNoteOutbox(storage, owner).entries.map(
        (entry) => entry.clientKey,
      ),
    ).toEqual([id(21)]);
  });
  it("releases delivery after saving a Coach question while its optional AI response is still streaming", async () => {
    const input = {
      clientKey: id(30),
      ownerId: owner,
      sessionId: session,
      sessionExerciseId: id(4),
      exerciseName: "Synthetic exercise",
      completedSetId: null,
      messageKind: "question" as const,
      inputMode: "text" as const,
      content: "Synthetic question",
      activeRestTimerSeconds: 60,
      createdAtISO: new Date(1000).toISOString(),
    };
    await enqueueLiveCoachMessage(input);
    const message = {
      ...input,
      id: id(31),
      author: "user",
      responseStatus: "saved",
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            ok: true,
            userMessage: message,
            pendingResponse: {
              id: id(32),
              sessionId: session,
              author: "assistant",
              responseStatus: "pending",
            },
          }),
        ),
      ),
    );
    const streaming = deferred<void>();
    actions.stream.mockReturnValue(streaming.promise);
    await syncLiveCoachEntry(
      owner,
      readLiveCoachOutbox(storage).entries[0],
      vi.fn(),
    );
    expect(actions.stream).toHaveBeenCalledOnce();
    enqueueOccurrenceMutationOutboxEntry(storage, occurrence());
    actions.mutateOccurrence.mockResolvedValue({
      outcome: "saved",
      occurrence: {},
    });
    await syncNextOccurrenceMutation(owner);
    expect(actions.mutateOccurrence).toHaveBeenCalledOnce();
    streaming.resolve();
  });
  it("pauses the entire document after an uncertain note timeout and retains its stable identity", async () => {
    await enqueueContextualNote(note());
    const original = readContextualNoteOutbox(storage, owner).entries[0];
    vi.useFakeTimers();
    const save = vi.fn(() => new Promise<never>(() => {}));
    const delivery = syncContextualNoteEntry(owner, original, save);
    await vi.advanceTimersByTimeAsync(15_001);
    await delivery;
    expect(deploymentRecoveryRequired()).toBe(true);
    expect(readContextualNoteOutbox(storage, owner).entries[0].clientKey).toBe(
      original.clientKey,
    );
    enqueueOccurrenceMutationOutboxEntry(storage, occurrence());
    await syncNextOccurrenceMutation(owner);
    expect(actions.mutateOccurrence).not.toHaveBeenCalled();
  });
});
