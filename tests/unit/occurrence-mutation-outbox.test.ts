import { afterEach, describe, expect, it, vi } from "vitest";
import { endDeviceSession, watchDeviceSession } from "@/lib/device-session";
import {
  OCCURRENCE_MUTATION_OUTBOX_MAX_AUTO_ATTEMPTS,
  OCCURRENCE_MUTATION_OUTBOX_STORAGE_KEY,
  reviewUnreadableOccurrenceMutationOutbox,
  OCCURRENCE_MUTATION_OUTBOX_MAX_DISPLAY_LABEL_LENGTH,
  enqueueOccurrenceMutationOutboxEntry,
  markOccurrenceMutationNeedsAttention,
  markOccurrenceMutationTransientFailure,
  nextOccurrenceMutationOutboxEntry,
  occurrenceMutationFinishIsBlocked,
  parseOccurrenceMutationOutbox,
  readOccurrenceMutationOutbox,
  removeOccurrenceMutationOutboxEntry,
  retryOccurrenceMutationOutboxEntry,
  type NewOccurrenceMutationOutboxEntry,
  type OccurrenceMutationOutboxStorage,
} from "@/lib/occurrence-mutation-outbox";

class MemoryStorage implements OccurrenceMutationOutboxStorage {
  values = new Map<string, string>();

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

function mutation(
  index: number,
  overrides: Partial<NewOccurrenceMutationOutboxEntry> = {},
): NewOccurrenceMutationOutboxEntry {
  return {
    clientKey: `10000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    ownerId: "20000000-0000-4000-8000-000000000001",
    sessionId: "30000000-0000-4000-8000-000000000001",
    occurrenceId: "40000000-0000-4000-8000-000000000001",
    label: "Band pull-aparts",
    expectedRevision: index - 1,
    operation: "skip",
    reason: "user_skipped",
    note: null,
    createdAtISO: new Date(Date.UTC(2026, 6, 21, 12, 0, index)).toISOString(),
    ...overrides,
  };
}

describe("occurrence mutation device queue", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("never offers whole-queue discard when any owner is unknown or different", () => {
    const storage = new MemoryStorage();
    const key = OCCURRENCE_MUTATION_OUTBOX_STORAGE_KEY;
    vi.stubGlobal("window", { localStorage: storage, dispatchEvent: vi.fn() });
    vi.stubGlobal("navigator", { locks: { request: vi.fn() } });
    const { ownerId } = mutation(1);
    const other = "20000000-0000-4000-8000-000000000002";
    expect(enqueueOccurrenceMutationOutboxEntry(storage, mutation(1)).ok).toBe(true);
    const valid = readOccurrenceMutationOutbox(storage).entries[0];
    const invalid = { ...valid, expectedRevision: -1 };
    const foreign = { ...valid, ownerId: other };
    for (const raw of [
      "{",
      JSON.stringify({ version: 2, entries: [invalid] }),
      JSON.stringify({ version: 1, entries: [valid, null] }),
      JSON.stringify({ version: 1, entries: [valid, { ...invalid, ownerId: undefined }] }),
      JSON.stringify({ version: 1, entries: [invalid, foreign] }),
      JSON.stringify({ version: 1, entries: [valid, { ...invalid, ownerId: other }] }),
      JSON.stringify({ version: 1, entries: [valid, foreign] }),
      `{"version":1,"entries":[{"ownerId":"${other}","ownerId":"${ownerId}"}]}`,
    ]) {
      storage.setItem(key, raw);
      expect(parseOccurrenceMutationOutbox(raw).error).toBeTruthy();
      expect(reviewUnreadableOccurrenceMutationOutbox(ownerId)).toBeNull();
      expect(reviewUnreadableOccurrenceMutationOutbox(other)).toBeNull();
      expect(storage.getItem(key)).toBe(raw);
    }
    const damaged = JSON.stringify({ version: 1, entries: [valid, invalid] });
    storage.setItem(key, damaged);
    expect(reviewUnreadableOccurrenceMutationOutbox(other)).toBeNull();
    expect(reviewUnreadableOccurrenceMutationOutbox(ownerId)?.count).toBe(2);
    expect(storage.getItem(key)).toBe(damaged);
  });

  it("blocks replacement by a mixed-owner queue or a cancelled review while waiting for the lock", async () => {
    const storage = new MemoryStorage();
    const key = OCCURRENCE_MUTATION_OUTBOX_STORAGE_KEY;
    vi.stubGlobal("window", { localStorage: storage, dispatchEvent: vi.fn() });
    const request = vi.fn((_key, _options, task) => task());
    vi.stubGlobal("navigator", { locks: { request } });
    expect(enqueueOccurrenceMutationOutboxEntry(storage, mutation(1)).ok).toBe(true);
    const valid = readOccurrenceMutationOutbox(storage).entries[0];
    const duplicate = JSON.stringify({ version: 1, entries: [valid, valid] });
    const mixed = JSON.stringify({ version: 1, entries: [
      valid, { ...valid, ownerId: "20000000-0000-4000-8000-000000000002" },
    ] });
    storage.setItem(key, duplicate);
    const review = reviewUnreadableOccurrenceMutationOutbox(valid.ownerId)!;
    const controller = new AbortController();
    request.mockImplementationOnce((_name, _options, task) => {
      controller.abort();
      return task();
    });
    expect(await review.discard(controller.signal)).toBe(false);
    expect(storage.getItem(key)).toBe(duplicate);
    request.mockImplementationOnce((_name, _options, task) => {
      storage.setItem(key, mixed);
      return task();
    });
    expect(await review.discard()).toBe(false);
    expect(storage.getItem(key)).toBe(mixed);
  });

  it("rechecks the exact unreadable copy under lock before discarding", async () => {
    const storage = new MemoryStorage();
    const key = OCCURRENCE_MUTATION_OUTBOX_STORAGE_KEY;
    vi.stubGlobal("window", Object.assign(new EventTarget(), { localStorage: storage }));
    vi.stubGlobal("document", new EventTarget());
    vi.stubGlobal("BroadcastChannel", undefined);
    const stop = watchDeviceSession(10, vi.fn());
    const request = vi.fn((_key, _options, task) => task());
    vi.stubGlobal("navigator", { locks: { request } });
    const { ownerId } = mutation(1);
    const damaged = (index: number) => JSON.stringify({ version: 1, entries: [mutation(index)] });
    expect(reviewUnreadableOccurrenceMutationOutbox(ownerId)).toBeNull();
    storage.setItem(key, damaged(1));
    const review = reviewUnreadableOccurrenceMutationOutbox(ownerId)!;
    storage.setItem(key, damaged(2));
    expect(await review.discard()).toBe(false);
    expect(storage.getItem(key)).toBe(damaged(2));
    const second = reviewUnreadableOccurrenceMutationOutbox(ownerId)!;
    request.mockImplementationOnce((_name, _options, task) => {
      storage.removeItem(key);
      expect(enqueueOccurrenceMutationOutboxEntry(storage, mutation(1)).ok).toBe(true);
      return task();
    });
    expect(await second.discard()).toBe(false);
    expect(readOccurrenceMutationOutbox(storage).entries).toHaveLength(1);
    expect(reviewUnreadableOccurrenceMutationOutbox(ownerId)).toBeNull();
    storage.setItem(key, damaged(3));
    const last = reviewUnreadableOccurrenceMutationOutbox(ownerId)!;
    vi.spyOn(storage, "getItem").mockImplementationOnce(() => { throw new Error("denied"); });
    expect(await last.discard()).toBe(false);
    expect(storage.getItem(key)).toBe(damaged(3));
    expect(await last.discard()).toBe(true);
    expect(storage.getItem(key)).toBeNull();
    expect(await last.discard()).toBe(false);
    storage.setItem(key, damaged(4));
    const stale = reviewUnreadableOccurrenceMutationOutbox(ownerId)!;
    request.mockImplementationOnce((_name, _options, task) => {
      endDeviceSession(10);
      return task();
    });
    expect(await stale.discard()).toBe(false);
    stop();
    vi.stubGlobal("navigator", {});
    expect(reviewUnreadableOccurrenceMutationOutbox(ownerId)).toBeNull();
    expect(storage.getItem(key)).toBe(damaged(4));
  });
  it("persists a validated mutation under one stable client identity", () => {
    const storage = new MemoryStorage();
    const input = mutation(1);
    expect(enqueueOccurrenceMutationOutboxEntry(storage, input)).toMatchObject({
      ok: true,
      entry: { clientKey: input.clientKey, status: "queued", attemptCount: 0 },
    });
    expect(enqueueOccurrenceMutationOutboxEntry(storage, input)).toMatchObject({
      ok: true,
      entry: { clientKey: input.clientKey },
    });
    expect(readOccurrenceMutationOutbox(storage).entries).toHaveLength(1);
  });

  it("bounds display-only generated labels without rejecting the mutation", () => {
    const storage = new MemoryStorage();
    const generatedLabel =
      "Generated warm-up: " +
      "controlled movement through a comfortable range of motion, ".repeat(8);
    const input = mutation(1, { label: generatedLabel });

    expect(enqueueOccurrenceMutationOutboxEntry(storage, input)).toMatchObject({
      ok: true,
      entry: {
        clientKey: input.clientKey,
        occurrenceId: input.occurrenceId,
        operation: input.operation,
      },
    });
    const saved = readOccurrenceMutationOutbox(storage).entries[0];
    expect(saved.label).toHaveLength(
      OCCURRENCE_MUTATION_OUTBOX_MAX_DISPLAY_LABEL_LENGTH,
    );
    expect(saved.label.endsWith("…")).toBe(true);
    expect(saved.clientKey).toBe(input.clientKey);
    expect(saved.reason).toBe(input.reason);
  });

  it("rejects identity drift and malformed local data without overwriting it", () => {
    const storage = new MemoryStorage();
    const input = mutation(1);
    enqueueOccurrenceMutationOutboxEntry(storage, input);
    expect(
      enqueueOccurrenceMutationOutboxEntry(storage, {
        ...input,
        operation: "restore",
        reason: null,
      }),
    ).toMatchObject({ ok: false, reason: expect.stringContaining("different") });
    expect(parseOccurrenceMutationOutbox('{"version":1,"entries":[{}]}')).toEqual({
      entries: [],
      error: expect.stringContaining("invalid"),
    });
  });

  it("rejects operation fields that the authoritative mutation cannot accept", () => {
    const storage = new MemoryStorage();
    expect(enqueueOccurrenceMutationOutboxEntry(storage, mutation(1, {
      operation: "complete",
      reason: "time",
    }))).toMatchObject({ ok: false });
    expect(enqueueOccurrenceMutationOutboxEntry(storage, mutation(2, {
      operation: "restore",
      reason: null,
      note: "A restore cannot write a note",
    }))).toMatchObject({ ok: false });
    expect(enqueueOccurrenceMutationOutboxEntry(storage, mutation(3, {
      operation: "note",
      reason: "pain",
    }))).toMatchObject({ ok: false });
    expect(enqueueOccurrenceMutationOutboxEntry(storage, mutation(4, {
      operation: "skip",
      reason: "",
    }))).toMatchObject({ ok: false });
    expect(readOccurrenceMutationOutbox(storage)).toEqual({
      entries: [],
      error: null,
    });
  });

  it("replays skip then restore in order for one occurrence", () => {
    const storage = new MemoryStorage();
    const skip = mutation(1);
    const restore = mutation(2, {
      operation: "restore",
      reason: null,
      expectedRevision: 1,
      createdAtISO: skip.createdAtISO,
    });
    enqueueOccurrenceMutationOutboxEntry(storage, restore);
    enqueueOccurrenceMutationOutboxEntry(storage, skip);

    let entries = readOccurrenceMutationOutbox(storage).entries;
    expect(nextOccurrenceMutationOutboxEntry(entries, skip.ownerId)?.clientKey).toBe(
      skip.clientKey,
    );
    removeOccurrenceMutationOutboxEntry(storage, skip.clientKey);
    entries = readOccurrenceMutationOutbox(storage).entries;
    expect(nextOccurrenceMutationOutboxEntry(entries, skip.ownerId)?.clientKey).toBe(
      restore.clientKey,
    );
  });

  it("blocks finish for queued, attention, and unreadable device changes", () => {
    const storage = new MemoryStorage();
    const input = mutation(1);
    expect(occurrenceMutationFinishIsBlocked([], { error: null })).toBe(false);
    enqueueOccurrenceMutationOutboxEntry(storage, input);
    expect(
      occurrenceMutationFinishIsBlocked(
        readOccurrenceMutationOutbox(storage).entries,
        { error: null },
      ),
    ).toBe(true);
    markOccurrenceMutationNeedsAttention(storage, input.clientKey, "Review");
    expect(
      occurrenceMutationFinishIsBlocked(
        readOccurrenceMutationOutbox(storage).entries,
        { error: null },
      ),
    ).toBe(true);
    expect(
      occurrenceMutationFinishIsBlocked([], { error: "Unreadable queue" }),
    ).toBe(true);
  });

  it("does not let a later change pass an attention-blocked earlier change", () => {
    const storage = new MemoryStorage();
    const skip = mutation(1);
    const restore = mutation(2, { operation: "restore", reason: null });
    enqueueOccurrenceMutationOutboxEntry(storage, skip);
    enqueueOccurrenceMutationOutboxEntry(storage, restore);
    markOccurrenceMutationNeedsAttention(storage, skip.clientKey, "Conflict");
    expect(
      nextOccurrenceMutationOutboxEntry(
        readOccurrenceMutationOutbox(storage).entries,
        skip.ownerId,
      ),
    ).toBeNull();
    retryOccurrenceMutationOutboxEntry(storage, skip.clientKey);
    expect(
      nextOccurrenceMutationOutboxEntry(
        readOccurrenceMutationOutbox(storage).entries,
        skip.ownerId,
      )?.clientKey,
    ).toBe(skip.clientKey);
  });

  it("backs off transient failures and eventually requires explicit attention", () => {
    const storage = new MemoryStorage();
    const input = mutation(1);
    enqueueOccurrenceMutationOutboxEntry(storage, input);
    for (
      let attempt = 1;
      attempt <= OCCURRENCE_MUTATION_OUTBOX_MAX_AUTO_ATTEMPTS;
      attempt += 1
    ) {
      markOccurrenceMutationTransientFailure(
        storage,
        input.clientKey,
        "Offline",
        new Date(Date.UTC(2026, 6, 21, 12, 0, attempt)),
      );
    }
    expect(readOccurrenceMutationOutbox(storage).entries[0]).toMatchObject({
      status: "needs_attention",
      attemptCount: OCCURRENCE_MUTATION_OUTBOX_MAX_AUTO_ATTEMPTS,
      nextAttemptAtISO: null,
    });
  });

  it("lets another occurrence drain while one occurrence is delayed", () => {
    const storage = new MemoryStorage();
    const first = mutation(1);
    const other = mutation(2, {
      occurrenceId: "40000000-0000-4000-8000-000000000002",
      expectedRevision: 0,
    });
    enqueueOccurrenceMutationOutboxEntry(storage, first);
    enqueueOccurrenceMutationOutboxEntry(storage, other);
    markOccurrenceMutationTransientFailure(
      storage,
      first.clientKey,
      "Offline",
      new Date("2026-07-21T12:00:00.000Z"),
    );
    expect(
      nextOccurrenceMutationOutboxEntry(
        readOccurrenceMutationOutbox(storage).entries,
        first.ownerId,
        new Date("2026-07-21T12:00:00.500Z"),
      )?.clientKey,
    ).toBe(other.clientKey);
  });
});
