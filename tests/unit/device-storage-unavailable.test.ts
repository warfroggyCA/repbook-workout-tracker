import { afterEach, expect, it, vi } from "vitest";
import { getWorkoutSetOutboxSnapshot } from "@/lib/workout-set-outbox";
import { getOccurrenceMutationOutboxSnapshot, reviewUnreadableOccurrenceMutationOutbox } from "@/lib/occurrence-mutation-outbox";
import { getEquipmentSelectionOutboxSnapshot } from "@/lib/equipment-selection-outbox";
import { getLiveCoachOutboxSnapshot } from "@/lib/live-coach-outbox";
import { getContextualNoteOutboxSnapshot } from "@/lib/contextual-note-outbox";

afterEach(() => vi.unstubAllGlobals());

it.each(["storage", "read"])("returns stable errors on denied %s access and recovers", failure => {
  const owner = crypto.randomUUID();
  let blocked = true;
  const storage = {
    getItem: () => {
      if (blocked) throw new Error("denied");
      return null;
    },
    removeItem: vi.fn(),
  };
  vi.stubGlobal("window", {
    get localStorage() {
      if (blocked && failure === "storage") throw new Error("denied");
      return storage;
    },
  });
  vi.stubGlobal("navigator", { locks: { request: vi.fn() } });
  const adapters = [
    getWorkoutSetOutboxSnapshot, getOccurrenceMutationOutboxSnapshot,
    getEquipmentSelectionOutboxSnapshot, getLiveCoachOutboxSnapshot,
    () => getContextualNoteOutboxSnapshot(owner),
  ];
  for (const read of adapters) {
    expect(read().error).toBeTruthy();
    expect(read()).toBe(read());
  }
  expect(reviewUnreadableOccurrenceMutationOutbox(owner)).toBeNull();
  expect(storage.removeItem).not.toHaveBeenCalled();
  blocked = false;
  for (const read of adapters) expect(read().error).toBeNull();
});
