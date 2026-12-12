import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/session/equipment/route";
import { equipmentSetChanged, resolveEquipmentLoadEntry } from "@/lib/session-runner";
import type { SessionRunnerProps } from "@/components/session/types";
import { equipmentOccurrenceRevisions, matchesEquipmentRead } from "@/components/session/use-session-equipment";
import type { SessionEquipmentGuidance } from "@/services/session-equipment-guidance";
import { SET_ROW_STATE_FIXTURES } from "../fixtures/active-workout-north-star";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  getDb: vi.fn(async () => ({ synthetic: true })),
  read: vi.fn(),
}));
vi.mock("@/lib/route-auth", () => ({ getRouteUser: mocks.auth }));
vi.mock("@/db", () => ({ getDb: mocks.getDb }));
vi.mock("@/services/session-equipment-guidance", () => ({ readSessionEquipmentGuidance: mocks.read }));

const sessionId = "00000000-0000-4000-8000-000000000123";
function request(query = `sessionId=${sessionId}&revision=0`) {
  return GET(new Request(`http://localhost/api/session/equipment?${query}`));
}

describe("equipment used to enter and save a load", () => {
  const option = {
    key: "cable", equipmentItemId: "pulley", attachmentItemId: "pair",
    equipmentLabel: "Cable", attachmentLabel: "Handles", guidance: null,
    loadEntryMeaning: "per_stack" as const,
  };
  const setup = {
    currentSnapshotId: "B", options: [option], loadEntryMeaning: "per_stack" as const,
    loadEntryMeaningChoices: ["per_stack", "combined_stacks"] as Array<"per_stack" | "combined_stacks">,
  };
  const pending = {
    status: "queued" as const, operation: "select" as const,
    equipmentItemId: "pulley", attachmentItemId: "pair",
  };
  const choice = { snapshotId: "B", meaning: "combined_stacks" as const };

  it("uses an explicit cable setting only on its exact snapshot and switches synchronously", () => {
    expect(resolveEquipmentLoadEntry(setup, undefined, choice)).toBe("combined_stacks");
    expect(resolveEquipmentLoadEntry(setup, pending, choice)).toBe("per_stack");
    expect(resolveEquipmentLoadEntry({ ...setup, currentSnapshotId: "C" }, undefined, choice)).toBe("per_stack");
    expect(resolveEquipmentLoadEntry({ ...setup, loadEntryMeaningChoices: [] }, undefined, choice)).toBe("per_stack");
  });

  it("does not take a pending cable entry meaning from corrected pins on the same machine", () => {
    const shown = { ...setup, options: [{ ...option, cableRevision: "a".repeat(64) }] };
    const queued = { ...pending, expectedCableRevision: "a".repeat(64) };
    expect(resolveEquipmentLoadEntry(shown, queued, choice)).toBe("per_stack");
    expect(resolveEquipmentLoadEntry(shown, { ...queued, expectedCableRevision: "b".repeat(64) }, choice)).toBeNull();
    expect(resolveEquipmentLoadEntry(setup, queued, choice)).toBeNull();
    expect(resolveEquipmentLoadEntry(shown, pending, choice)).toBeNull();
  });

  it("blocks unresolved, failed, ambiguous and clearing selections without borrowing an older load meaning", () => {
    expect(resolveEquipmentLoadEntry(undefined, pending)).toBeNull();
    expect(resolveEquipmentLoadEntry(setup, { ...pending, operation: "clear" }, choice)).toBeNull();
    expect(resolveEquipmentLoadEntry(setup, { ...pending, status: "needs_attention" }, choice)).toBeNull();
    expect(resolveEquipmentLoadEntry(setup, { ...pending, attachmentItemId: null }, choice)).toBeNull();
    expect(resolveEquipmentLoadEntry({ ...setup, options: [option, option] }, pending, choice)).toBeNull();
  });

  it("blocks the tap between a changed setup and its matching occurrence revision", () => {
    const local = { id: "one", sessionExerciseId: "lift", revision: 2 };
    const row = { ...local, revision: 3, outcome: "pending" as const };
    expect(equipmentSetChanged(local, [row])).toBe(true);
    expect(equipmentSetChanged(row, [row])).toBe(false);
    expect(equipmentSetChanged(row, [{ ...row, outcome: "skipped" }])).toBe(true);
    expect(equipmentSetChanged(row, [{ ...row, sessionExerciseId: "other" }])).toBe(true);
    expect(equipmentSetChanged({ ...local, id: "appended" }, [row])).toBe(false);
  });
});

describe("equipment guidance refresh", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.auth.mockResolvedValue({ id: "owner", profile: { unit: "lb" } });
  });

  it("rejects unauthenticated, invalid and missing revisions before reading", async () => {
    mocks.auth.mockResolvedValueOnce(null);
    const denied = await request();
    expect(denied.status).toBe(401);
    expect(denied.headers.get("cache-control")).toContain("no-store");
    for (const params of ["sessionId=bad&revision=1", `sessionId=${sessionId}`,
      `sessionId=${sessionId}&revision=-1`, `sessionId=${sessionId}&revision=1.5`]) {
      expect((await request(params)).status).toBe(400);
    }
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it("uses the signed-in owner and never caches or discloses database failures", async () => {
    mocks.read.mockResolvedValueOnce({ sessionId }).mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error("private details"));
    const response = await request();
    expect(mocks.read).toHaveBeenCalledWith({ synthetic: true }, "owner", "lb", sessionId, 0);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ ok: true, guidance: { sessionId } });
    for (const status of [409, 503]) {
      const rejected = await request();
      expect(rejected.status).toBe(status);
      expect(await rejected.json()).toEqual({ ok: false });
    }
  });

  it("accepts the exact setup or a proven later one, never delayed or unrelated data", () => {
    const { exercise, occurrences } = SET_ROW_STATE_FIXTURES.planned.input;
    const row = { ...occurrences[0]!, revision: 1 };
    const id = exercise.id;
    const source = {
      sessionId, historyRevision: 0, unit: "lb", occurrences: [row],
      exercises: [exercise], equipmentSetups: {},
    } as SessionRunnerProps;
    const guidance: SessionEquipmentGuidance = {
      sessionId, historyRevision: 0, unit: "lb", exerciseIds: { [id]: exercise.exerciseId },
      occurrences: [{ ...row, revision: 2 }], plateConfigs: {}, incrementals: {}, rehearsalSource: null,
      equipmentSetups: { [id]: {
        currentSnapshotId: "B", sourceExerciseId: exercise.exerciseId,
        sourceTargetLoad: exercise.targetLoad, sourceTargetLoadUnit: exercise.targetLoadUnit,
        exact: true, decisionState: "ready", status: "available", selectionRequired: false,
        currentEquipmentLabel: "Bar", currentAttachmentLabel: null, currentGuidance: null,
        currentGuidanceByLoadEntryMeaning: {}, currentSelectionAvailable: true,
        options: [], loadEntryMeaningChoices: [], loadEntryMeaning: "total_system",
      } },
      previousCombinedByExercise: {},
      previousComparableByExercise: { [id]: {
        status: "unavailable", currentSessionExerciseId: id,
        message: "Previous comparable set unavailable.", reason: "no_comparable_history",
      } },
    };
    const targets = { [id]: { snapshotId: "B", occurrenceStates: [{ ...row, revision: 2 }] } };
    expect(matchesEquipmentRead(source, targets, guidance)).toBe(true);
    const dual: SessionEquipmentGuidance = {
      ...guidance,
      equipmentSetups: { [id]: {
        ...guidance.equipmentSetups[id], loadEntryMeaning: "per_stack",
        loadEntryMeaningChoices: ["per_stack", "combined_stacks"],
      } },
      previousCombinedByExercise: { [id]: guidance.previousComparableByExercise[id] },
    };
    expect(matchesEquipmentRead(source, targets, dual)).toBe(true);
    expect(matchesEquipmentRead(source, targets, { ...dual, previousCombinedByExercise: {} })).toBe(false);
    expect(matchesEquipmentRead(source, targets, {
      ...dual, previousCombinedByExercise: { [id]: {
        ...dual.previousCombinedByExercise[id], currentSessionExerciseId: "unrelated",
      } },
    })).toBe(false);
    expect(matchesEquipmentRead(source, targets, {
      ...guidance, previousCombinedByExercise: dual.previousCombinedByExercise,
    })).toBe(false);

    const c = { ...guidance, equipmentSetups: { [id]: {
      ...guidance.equipmentSetups[id], currentSnapshotId: "C",
    } } };
    expect(matchesEquipmentRead(source, targets, c)).toBe(false);
    const later = { ...c, occurrences: [{ ...row, revision: 3 }] };
    expect(matchesEquipmentRead(source, targets, later)).toBe(true);
    expect(equipmentOccurrenceRevisions([row], later)).toEqual([{ ...row, revision: 3 }]);
    const skipped = { ...row, outcome: "skipped" as const };
    expect(equipmentOccurrenceRevisions([skipped], later)).toEqual([skipped]);
    expect(equipmentOccurrenceRevisions([row], {
      ...later, occurrences: [{ ...skipped, revision: 4 }],
    })).toEqual([row]);
    for (const changes of [
      { sessionId: "other" }, { unit: "kg" as const }, { historyRevision: 1 },
      { occurrences: [{ ...row, revision: 0 }] }, { occurrences: [row] }, { occurrences: [] },
      { exerciseIds: { [id]: "replaced" } }, { previousComparableByExercise: {} },
    ]) expect(matchesEquipmentRead(source, targets, { ...guidance, ...changes })).toBe(false);
  });
});
