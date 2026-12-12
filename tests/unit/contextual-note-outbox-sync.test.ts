import { watchDeviceSession } from "@/lib/device-session";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UnrecognizedActionError } from "next/dist/client/components/unrecognized-action-error";
import {
  CONTEXTUAL_NOTE_OUTBOX_MAX_AUTO_ATTEMPTS,
  enqueueContextualNoteOutboxEntry,
  markContextualNoteOutboxSyncing,
  markContextualNoteOutboxTransientFailure,
  readContextualNoteOutbox,
  retryContextualNoteOutboxEntry,
  type ContextualNoteOutboxEntry,
  type ContextualNoteOutboxStorage,
  type NewContextualNoteOutboxEntry,
} from "@/lib/contextual-note-outbox";

vi.mock("@/app/actions/contextual-notes", () => ({
  createContextualNoteAction: vi.fn(),
}));

import {
  parseContextualNoteSaveResult,
  syncContextualNoteEntry,
} from "@/components/contextual-notes/contextual-note-outbox-sync";
import { registerWorkoutCommandQueueWakeListeners } from "@/lib/workout-command-queue";
import { deploymentRecoveryRequired } from "@/lib/deployment-recovery";

const OWNER_ID = "10000000-0000-4000-8000-000000000001";

class MemoryStorage implements ContextualNoteOutboxStorage {
  values = new Map<string, string>();
  getItem(key: string) {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.values.set(key, value);
  }
}

class FakeBroadcastChannel extends EventTarget {
  postMessage() {}
  close() {}
}

function input(): NewContextualNoteOutboxEntry {
  const clientKey = "20000000-0000-4000-8000-000000000001";
  return {
    clientKey,
    ownerId: OWNER_ID,
    createdAtISO: "2026-07-22T20:00:00.000Z",
    payload: {
      clientKey,
      body: "Reviewed observation",
      coachVisible: true,
      inputMode: "typed",
      recordedAt: "2026-07-22T20:00:00.000Z",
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

function queued(storage: MemoryStorage) {
  const result = enqueueContextualNoteOutboxEntry(storage, input());
  if (!result.ok || !result.entry) throw new Error("fixture did not enqueue");
  return result.entry;
}

describe("contextual note outbox sync", () => {
  let storage: MemoryStorage;
  let stopSession: () => void;
  let fakeWindow: EventTarget & { localStorage: MemoryStorage };
  let fakeDocument: EventTarget & { visibilityState: "visible" | "hidden" };

  beforeEach(() => {
    storage = new MemoryStorage();
    fakeWindow = Object.assign(new EventTarget(), { localStorage: storage });
    fakeDocument = Object.assign(new EventTarget(), {
      visibilityState: "visible" as const,
    });
    vi.stubGlobal("window", fakeWindow);
    vi.stubGlobal("document", fakeDocument);
    vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
    vi.stubGlobal("navigator", {
      onLine: true,
      locks: {
        request: <T>(
          _name: string,
          _options: unknown,
          task: () => T | Promise<T>
        ) => task(),
      },
    });
    stopSession = watchDeviceSession(10, vi.fn());
  });

  afterEach(() => {
    stopSession();
    vi.unstubAllGlobals();
  });

  it("removes a device entry only after the exact client key and payload hash are acknowledged", async () => {
    const entry = queued(storage);
    const save = vi.fn(async (payload: ContextualNoteOutboxEntry["payload"]) => {
      expect(payload).toEqual(entry.payload);
      return {
        ok: true,
        clientKey: entry.clientKey,
        payloadHash: entry.payloadHash,
      };
    });
    await syncContextualNoteEntry(OWNER_ID, entry, save);
    expect(save).toHaveBeenCalledOnce();
    expect(save).toHaveBeenCalledWith(entry.payload, OWNER_ID);
    expect(readContextualNoteOutbox(storage, OWNER_ID).entries).toEqual([]);
  });

  it("keeps a general note for its original owner after an account change", async () => {
    const entry = queued(storage);
    const save = vi.fn(async () => ({
      ok: false,
      reason: "The account changed.",
      retryable: false,
    }));
    await syncContextualNoteEntry(OWNER_ID, { ...entry, ownerId: "other" }, save);
    expect(save).not.toHaveBeenCalled();
    await syncContextualNoteEntry(OWNER_ID, entry, save);
    expect(save).toHaveBeenCalledWith(entry.payload, OWNER_ID);
    expect(readContextualNoteOutbox(storage, OWNER_ID).entries).toMatchObject([{
      ownerId: OWNER_ID,
      payload: entry.payload,
      payloadHash: entry.payloadHash,
      status: "needs_attention",
    }]);
  });

  it("keeps the entry and requires attention when the acknowledgement names different content", async () => {
    const entry = queued(storage);
    await syncContextualNoteEntry(OWNER_ID, entry, async () => ({
      ok: true,
      clientKey: entry.clientKey,
      payloadHash: `sha256:${"0".repeat(64)}`,
    }));
    expect(readContextualNoteOutbox(storage, OWNER_ID).entries[0]).toMatchObject({
      status: "needs_attention",
      payloadHash: entry.payloadHash,
      lastError: expect.stringContaining("saved note differs from the copy on this device"),
    });
  });

  it.each([0, CONTEXTUAL_NOTE_OUTBOX_MAX_AUTO_ATTEMPTS - 1])("replays a stale-build note after reload without spending a retry after %i failures", async (failures) => {
    const original = queued(storage);
    for (let i = 0; i < failures; i++) {
      markContextualNoteOutboxTransientFailure(
        storage, OWNER_ID, original.clientKey, original.payloadHash, "Offline", new Date(0),
      );
    }
    const entry = readContextualNoteOutbox(storage, OWNER_ID).entries[0];
    const save = vi.fn(async () => {
      throw new UnrecognizedActionError("old action");
    });

    await syncContextualNoteEntry(OWNER_ID, entry, save);

    const retained = readContextualNoteOutbox(storage, OWNER_ID).entries[0];
    expect(retained).toMatchObject({
      clientKey: entry.clientKey,
      status: "queued",
      attemptCount: failures,
      nextAttemptAtISO: null,
      syncStartedAtISO: null,
      lastError:
        "Repbook was updated. This note is safe on this device and will retry after you reload.",
    });
    expect(deploymentRecoveryRequired()).toBe(true);

    await syncContextualNoteEntry(OWNER_ID, retained, save);
    expect(save).toHaveBeenCalledOnce();
    vi.stubGlobal("window", Object.assign(new EventTarget(), { localStorage: storage }));
    const replay = vi.fn(async () => ({
      ok: true, clientKey: entry.clientKey, payloadHash: entry.payloadHash,
    }));
    await syncContextualNoteEntry(OWNER_ID, retained, replay);
    expect(replay).toHaveBeenCalledWith(original.payload, OWNER_ID);
    expect(readContextualNoteOutbox(storage, OWNER_ID).entries).toEqual([]);
  });

  it("queues retryable failures with backoff and pauses permanent or malformed failures", async () => {
    const retryable = queued(storage);
    await syncContextualNoteEntry(OWNER_ID, retryable, async () => ({
      ok: false,
      reason: "Temporarily unavailable",
      retryable: true,
    }));
    expect(readContextualNoteOutbox(storage, OWNER_ID).entries[0]).toMatchObject({
      status: "queued",
      attemptCount: 1,
      nextAttemptAtISO: expect.any(String),
      lastError: "Temporarily unavailable",
    });

    storage = new MemoryStorage();
    fakeWindow.localStorage = storage;
    const permanent = queued(storage);
    await syncContextualNoteEntry(OWNER_ID, permanent, async () => ({
      ok: false,
      reason: "Attachment is gone",
      retryable: false,
    }));
    expect(readContextualNoteOutbox(storage, OWNER_ID).entries[0]).toMatchObject({
      status: "needs_attention",
      lastError: "Attachment is gone",
    });

    expect(parseContextualNoteSaveResult({ ok: true })).toEqual({
      ok: false,
      malformed: true,
    });
  });

  it("keeps a rejected workout note intact for explicit retry after Undo", async () => {
    const draft = input();
    const queuedNote = enqueueContextualNoteOutboxEntry(storage, {
      ...draft,
      payload: {
        ...draft.payload,
        attachmentKind: "workout",
        sessionId: "30000000-0000-4000-8000-000000000001",
      },
    });
    if (!queuedNote.ok || !queuedNote.entry) throw new Error("Missing queued note.");
    const { entry } = queuedNote;
    const rejected = vi.fn(async () => ({
      ok: false, retryable: false, reason: "The item this note describes is no longer available.",
    }));
    await syncContextualNoteEntry(OWNER_ID, entry, rejected);
    await syncContextualNoteEntry(OWNER_ID, entry, rejected);
    expect(rejected).toHaveBeenCalledOnce();
    expect(readContextualNoteOutbox(storage, OWNER_ID).entries).toMatchObject([{
      status: "needs_attention", payload: entry.payload, payloadHash: entry.payloadHash,
      clientKey: entry.clientKey, createdAtISO: entry.createdAtISO,
    }]);
    const retry = retryContextualNoteOutboxEntry(storage, OWNER_ID, entry.clientKey, entry.payloadHash);
    if (!retry.ok || !retry.entry) throw new Error("Missing retry.");
    await syncContextualNoteEntry(OWNER_ID, retry.entry, async (payload) => {
      expect(payload).toEqual(entry.payload);
      return { ok: true, clientKey: entry.clientKey, payloadHash: entry.payloadHash };
    });
    expect(readContextualNoteOutbox(storage, OWNER_ID).entries).toHaveLength(0);
  });

  it("recovers an interrupted syncing state under the shared lock", async () => {
    const entry = queued(storage);
    const syncing = markContextualNoteOutboxSyncing(
      storage,
      OWNER_ID,
      entry.clientKey,
      entry.payloadHash
    );
    if (!syncing.ok || !syncing.entry) throw new Error("fixture did not sync");
    await syncContextualNoteEntry(OWNER_ID, syncing.entry, async () => ({
      ok: true,
      clientKey: entry.clientKey,
      payloadHash: entry.payloadHash,
    }));
    expect(readContextualNoteOutbox(storage, OWNER_ID).entries).toEqual([]);
  });

  it("does not start a duplicate save for the same owner and client identity", async () => {
    const entry = queued(storage);
    let release!: () => void;
    const hold = new Promise<void>((resolve) => (release = resolve));
    const save = vi.fn(async () => {
      await hold;
      return {
        ok: true,
        clientKey: entry.clientKey,
        payloadHash: entry.payloadHash,
      };
    });
    const first = syncContextualNoteEntry(OWNER_ID, entry, save);
    await expect.poll(() => save).toHaveBeenCalledOnce();
    await syncContextualNoteEntry(OWNER_ID, entry, save);
    expect(save).toHaveBeenCalledOnce();
    release();
    await first;
  });

  it("keeps the device copy and sends nothing when cross-tab locks are unavailable", async () => {
    const entry = queued(storage);
    const save = vi.fn();
    vi.stubGlobal("navigator", { onLine: true });

    await syncContextualNoteEntry(OWNER_ID, entry, save);

    expect(save).not.toHaveBeenCalled();
    expect(readContextualNoteOutbox(storage, OWNER_ID).entries).toEqual([entry]);
  });

  it("wakes on online, focus, pageshow, and visible-page changes, then cleans up", () => {
    const wake = vi.fn();
    const unregister = registerWorkoutCommandQueueWakeListeners(wake);
    fakeWindow.dispatchEvent(new Event("online"));
    fakeWindow.dispatchEvent(new Event("focus"));
    fakeWindow.dispatchEvent(new Event("pageshow"));
    fakeDocument.dispatchEvent(new Event("visibilitychange"));
    expect(wake).toHaveBeenCalledTimes(4);

    fakeDocument.visibilityState = "hidden";
    fakeDocument.dispatchEvent(new Event("visibilitychange"));
    expect(wake).toHaveBeenCalledTimes(4);
    unregister();
    fakeWindow.dispatchEvent(new Event("online"));
    expect(wake).toHaveBeenCalledTimes(4);
  });
});
