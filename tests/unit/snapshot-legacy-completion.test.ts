import { describe, expect, it } from "vitest";
import {
  isHistoricalCompletionAudit,
  retainedHashesForRestore,
  SnapshotReceiptConflict,
} from "@/services/snapshot-retained-workouts";

const owner = crypto.randomUUID();
const workout = {
  id: crypto.randomUUID(),
  user_id: owner,
  status: "completed",
  completion_semantics_version: null,
  completion_state: null,
  completion_reason: null,
};
const event = {
  id: crypto.randomUUID(),
  user_id: owner,
  actor_type: "user",
  entity_type: "workout_session",
  entity_id: workout.id,
  action: "session.complete",
  summary: "Finished an earlier workout",
  idempotency_key: null,
  cause_ref: null,
  created_at: "2025-04-01T09:30:00.123456+00:00",
};
const timing = {
  activeDurationSemanticsVersion: 1,
  activeDurationBasis: "owner_reported",
  activeDurationSeconds: 120,
  wallClockElapsedSeconds: 180,
};

function plan(changes: Partial<Parameters<typeof retainedHashesForRestore>[0]> = {}) {
  return retainedHashesForRestore({
    owner,
    currentAudits: [event],
    sourceAudits: [event],
    currentVersionIds: new Set(),
    currentWorkoutIds: new Set([workout.id]),
    desiredWorkouts: [workout],
    desiredAudits: [],
    timingActions: new Set(),
    versionId: () => null,
    ...changes,
  });
}

describe("unversioned Finish audit history", () => {
  it("recognizes only the historical actor, identity, and duration formats", () => {
    const unknown = { ...timing, activeDurationBasis: "interruption_unknown", activeDurationSeconds: null };
    const clock = { ...timing, activeDurationBasis: "wall_clock_no_stale_signal",
      activeDurationSeconds: 10800, wallClockElapsedSeconds: 10800 };
    for (const cause_ref of [null, timing, unknown, clock]) {
      expect(isHistoricalCompletionAudit({ ...event, cause_ref }, owner)).toBe(true);
    }
    for (const change of [
      { user_id: crypto.randomUUID() }, { actor_type: "system" }, { id: null },
      { entity_id: "invalid" }, { idempotency_key: "retry" }, { cause_ref: undefined },
      { cause_ref: { ...timing, activeDurationSeconds: 181 } },
      { cause_ref: { ...timing, activeDurationSeconds: 0.5 } },
      { cause_ref: { ...timing, activeDurationSeconds: 604801, wallClockElapsedSeconds: 604802 } },
      { cause_ref: { ...unknown, activeDurationSeconds: 0 } },
      { cause_ref: { ...clock, activeDurationSeconds: 10801, wallClockElapsedSeconds: 10801 } },
      { cause_ref: { ...timing, finishCommandHash: "a".repeat(64) } },
    ]) {
      expect(isHistoricalCompletionAudit({ ...event, ...change }, owner)).toBe(false);
    }
  });

  it("keeps existing history without manufacturing a retained command or deletion receipt", () => {
    expect(plan()).toEqual([]);
    expect(plan({ desiredWorkouts: [], sourceAudits: [] })).toEqual([]);
    expect(plan({ currentWorkoutIds: new Set(), desiredWorkouts: [] })).toEqual([]);
    expect(plan({ currentWorkoutIds: new Set() })).toEqual([]);
    expect(plan({ sourceAudits: [{ ...event, created_at: "2025-04-01T05:30:00.123456-04:00" }] })).toEqual([]);
  });

  it("blocks insertion, mutation, replay and unproven reattachment", () => {
    expect(() => plan({ currentAudits: [] })).toThrow(SnapshotReceiptConflict);
    expect(() => plan({ currentAudits: [], currentWorkoutIds: new Set(), desiredWorkouts: [] }))
      .toThrow(SnapshotReceiptConflict);
    expect(() => plan({ sourceAudits: [event, event] })).toThrow(SnapshotReceiptConflict);
    expect(() => plan({ desiredAudits: [event] })).toThrow(SnapshotReceiptConflict);
    expect(() => plan({ currentWorkoutIds: new Set(), sourceAudits: [] })).toThrow(SnapshotReceiptConflict);
    for (const change of [
      { summary: "Changed" }, { cause_ref: timing }, { idempotency_key: "unexpected" },
      { created_at: "2025-04-01T09:30:00.123457Z" }, { entity_id: crypto.randomUUID() },
    ]) {
      expect(() => plan({ currentAudits: [{ ...event, ...change }] })).toThrow(SnapshotReceiptConflict);
    }
  });

  it("cannot attach the event to an unfinished or versioned workout", () => {
    for (const change of [
      { status: "in_progress" }, { status: "abandoned" }, { user_id: crypto.randomUUID() },
      { completion_semantics_version: 1 }, { completion_reason: "time_limit_reached" },
      { completion_state: "completed_as_prescribed" }, { completion_state: undefined },
    ]) {
      expect(() => plan({ desiredWorkouts: [{ ...workout, ...change }] })).toThrow(SnapshotReceiptConflict);
    }
  });
});
