import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { endDeviceSession, watchDeviceSession } from "@/lib/device-session";
import * as sets from "@/lib/workout-set-outbox";
import * as equipment from "@/lib/equipment-selection-outbox";
import * as coach from "@/lib/live-coach-outbox";
import { LiveCoachOutboxSync } from "@/components/session/live-coach-outbox-sync";
import { WorkoutSetOutboxSync } from "@/components/session/workout-set-outbox-sync";

vi.mock("@/app/actions/sessions", () => ({
  logSet: vi.fn(),
  setSessionEquipmentSelection: vi.fn(),
}));

const ownerId = "10000000-0000-4000-8000-000000000001";
const otherOwnerId = "10000000-0000-4000-8000-000000000002";

const stores = [
  {
    name: "workout sets",
    key: sets.WORKOUT_SET_OUTBOX_STORAGE_KEY,
    version: 4,
    tray: WorkoutSetOutboxSync,
    discard: sets.discardQuarantinedWorkoutSet,
    snapshot: sets.getWorkoutSetOutboxSnapshot,
  },
  {
    name: "equipment",
    key: equipment.EQUIPMENT_SELECTION_OUTBOX_STORAGE_KEY,
    version: 1,
    tray: WorkoutSetOutboxSync,
    discard: equipment.discardQuarantinedEquipmentSelection,
    snapshot: equipment.getEquipmentSelectionOutboxSnapshot,
  },
  {
    name: "Coach",
    key: coach.LIVE_COACH_OUTBOX_STORAGE_KEY,
    version: 1,
    tray: LiveCoachOutboxSync,
    discard: coach.discardLiveCoachQuarantinedMessage,
    snapshot: coach.getLiveCoachOutboxSnapshot,
  },
];

describe.each(stores)("$name recovery", ({ key, version, tray: Tray, discard, snapshot }) => {
  let bytes: string;
  let stop: () => void;
  const request = vi.fn(async (_name, _options, run) => run());
  const render = (ownerId: string) => renderToStaticMarkup(<Tray ownerId={ownerId} />);
  beforeEach(() => {
    let revision: string | null = null;
    request.mockClear();
    vi.stubGlobal("navigator", { locks: { request } });
    vi.stubGlobal("document", new EventTarget());
    vi.stubGlobal("BroadcastChannel", undefined);
    vi.stubGlobal("window", Object.assign(new EventTarget(), {
      dispatchEvent: vi.fn(),
      localStorage: {
        getItem: (name: string) => name === key ? bytes : name === "repbook:device-session:v1" ? revision : null,
        setItem: (name: string, value: string) => {
          if (name === "repbook:device-session:v1") {
            revision = value;
            return;
          }
          expect(name).toBe(key);
          bytes = value;
        },
      },
    }));
    stop = watchDeviceSession(10, vi.fn());
    // Exercise the actual tray filters with this browser's parsed queues.
    vi.spyOn(sets, "getWorkoutSetOutboxServerSnapshot").mockImplementation(sets.getWorkoutSetOutboxSnapshot);
    vi.spyOn(equipment, "getEquipmentSelectionOutboxServerSnapshot").mockImplementation(equipment.getEquipmentSelectionOutboxSnapshot);
    vi.spyOn(coach, "getLiveCoachOutboxServerSnapshot").mockImplementation(coach.getLiveCoachOutboxSnapshot);
  });
  afterEach(() => {
    stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("preserves a reviewed quarantine if sign-out happened during the lock wait", async () => {
    bytes = JSON.stringify({ version, entries: [{ ownerId }] });
    const original = bytes;
    const selected = snapshot().quarantined[0];
    request.mockImplementationOnce(async (_name, _options, run) => {
      endDeviceSession(10);
      return run();
    });
    expect(await discard(selected.quarantineKey, selected.raw, ownerId)).toMatchObject({ ok: false });
    expect(bytes).toBe(original);
  });

  it("hides another owner's unreadable copy and refuses even an exact discard", async () => {
    bytes = JSON.stringify({ version, entries: [{ ownerId: otherOwnerId }] });
    const original = bytes;
    const { quarantineKey, raw } = snapshot().quarantined[0];
    expect(render(otherOwnerId)).toContain("attention");
    expect(render(ownerId)).toBe("");
    expect(await discard(quarantineKey, raw, ownerId)).toMatchObject({ ok: false });
    expect(request).toHaveBeenCalledOnce();
    expect(bytes).toBe(original);
  });

  it("rechecks the actual copy after acquiring the lock, including damaged quarantine wrappers", async () => {
    bytes = JSON.stringify({ version, entries: [{ ownerId }] });
    const selected = snapshot().quarantined[0];
    const wrapped = { quarantine: "damaged", raw: { ownerId: otherOwnerId } };
    const replacement = JSON.stringify({ version, entries: [wrapped] });
    request.mockImplementationOnce(async (_name, _options, run) => {
      bytes = replacement;
      return run();
    });
    expect(await discard(selected.quarantineKey, selected.raw, ownerId)).toMatchObject({ ok: false });
    expect(render(ownerId)).toBe("");
    expect(render(otherOwnerId)).toContain("attention");
    expect(await discard(selected.quarantineKey, wrapped, ownerId)).toMatchObject({ ok: false });
    expect(bytes).toBe(replacement);
  });

  it("keeps unattributed and own copies recoverable without discarding a foreign copy", async () => {
    const foreign = { ownerId: otherOwnerId, marker: "retained" };
    bytes = JSON.stringify({ version, entries: [foreign, null, { ownerId }] });
    for (const target of [{ ownerId }, null]) {
      expect(render(ownerId)).toContain("attention");
      const selected = snapshot().quarantined.at(-1)!;
      expect(selected.raw).toEqual(target);
      expect(await discard(selected.quarantineKey, selected.raw, ownerId)).toMatchObject({ ok: true });
    }
    expect(snapshot().quarantined).toMatchObject([{ raw: foreign }]);
    expect(render(ownerId)).toBe("");
    expect(render(otherOwnerId)).toContain("attention");
  });
});

it("protects a later Coach message when its key duplicates a different owner's message", async () => {
  const message = {
    ownerId, clientKey: "20000000-0000-4000-8000-000000000001",
    sessionId: "30000000-0000-4000-8000-000000000001",
    sessionExerciseId: null, exerciseName: null, completedSetId: null,
    messageKind: "question", inputMode: "text", content: "Synthetic question",
    activeRestTimerSeconds: null, createdAtISO: "2026-10-20T11:00:00Z",
    status: "queued", attemptCount: 0, nextAttemptAtISO: null, lastAttemptAtISO: null, lastError: null,
  };
  const duplicate = { ...message, ownerId: otherOwnerId };
  const original = JSON.stringify({ version: 1, entries: [message, duplicate] });
  const storage = { getItem: () => original, setItem: vi.fn() };
  const snapshot = coach.readLiveCoachOutbox(storage);
  expect(snapshot.entries).toEqual([message]);
  expect(snapshot.quarantined).toMatchObject([{ raw: duplicate }]);
  expect(coach.discardLiveCoachOutboxQuarantinedEntry(
    storage, snapshot.quarantined[0].quarantineKey, duplicate, ownerId,
  )).toMatchObject({ ok: false });
  expect(storage.setItem).not.toHaveBeenCalled();
});
