import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  finishRecoveryStorageKey,
  legacyFinishRecoveryStorageKey,
  matchesFinishReceipt,
  readFinishRecovery,
  readLegacyFinishRecovery,
  writeFinishRecovery,
  type FinishRecoveryCommand,
} from "@/lib/workout-finish-recovery";

const sessionId = "10000000-0000-4000-8000-000000000001";
const key = finishRecoveryStorageKey("synthetic", sessionId);
const original: FinishRecoveryCommand = {
  sessionId, version: 2, note: "  Training today.  ", fatigue: 2,
  completionReason: "time_limit_reached",
  durationDecision: { basis: "wall_clock_no_stale_signal" },
};
function device(value: string | null) {
  return {
    getItem: () => value,
    setItem: (_key: string, next: string) => { value = next; },
    removeItem: () => { value = null; },
  };
}

describe("workout finish recovery", () => {
  it("separates owners, workouts and previous formats", () => {
    expect(key).not.toBe(finishRecoveryStorageKey("another", sessionId));
    expect(key).not.toBe(finishRecoveryStorageKey("synthetic", "another"));
    expect(key).not.toBe(legacyFinishRecoveryStorageKey("synthetic", sessionId));
    const before = { sessionId, note: "Older note", durationDecision: original.durationDecision };
    expect(readLegacyFinishRecovery(JSON.stringify(before), sessionId)).toEqual(before);
    expect(readLegacyFinishRecovery(JSON.stringify(before), "other")).toBeNull();
    expect(readFinishRecovery(device(null), key, sessionId)).toEqual({ state: "empty", raw: null });
  });

  it("keeps the first request byte-for-byte until an explicit timing rejection", () => {
    const raw = JSON.stringify(original);
    const storage = device(raw);
    expect(readFinishRecovery(storage, key, sessionId)).toEqual({ state: "retry", command: original, raw });
    const review = JSON.stringify({ ...original, timingReviewRequired: true });
    expect(writeFinishRecovery(storage, key, raw, review)).toBe(true);
    expect(readFinishRecovery(storage, key, sessionId)).toEqual({
      state: "review", command: original, raw: review,
    });
    expect(writeFinishRecovery(storage, key, raw, null)).toBe(false);
    expect(writeFinishRecovery(storage, key, raw, raw)).toBe(false);
    expect(storage.getItem()).toBe(review);
  });

  it("can recover an overlong note without submitting or truncating it", () => {
    for (const length of [2000, 2001]) {
      const command = { ...original, note: "x".repeat(length) };
      const raw = JSON.stringify(command);
      expect(readFinishRecovery(device(raw), key, sessionId)).toEqual({
        state: length === 2000 ? "retry" : "long_note", raw, command,
      });
    }
  });

  it("leaves broken, mismatched and future copies intact", () => {
    for (const raw of [
      "{", "null", JSON.stringify({ ...original, version: 3 }),
      JSON.stringify({ ...original, sessionId: crypto.randomUUID() }),
      JSON.stringify({ ...original, futureField: "new" }),
      JSON.stringify({ ...original, fatigue: 6 }),
      JSON.stringify({ ...original, completionReason: "made_up" }),
      JSON.stringify({ ...original, durationDecision: { basis: "owner_reported", activeDurationSeconds: -1 } }),
    ]) {
      const storage = device(raw);
      expect(readFinishRecovery(storage, key, sessionId)).toEqual({ state: "unreadable", raw });
      expect(writeFinishRecovery(storage, key, null, "replacement")).toBe(false);
      expect(storage.getItem()).toBe(raw);
    }
  });

  it("detects inaccessible storage and silent write failures", () => {
    const blocked = { ...device(null), getItem() { throw new Error("unavailable"); } };
    expect(readFinishRecovery(blocked, key, sessionId).state).toBe("unreadable");
    expect(writeFinishRecovery(blocked, key, null, "command")).toBe(false);
    expect(writeFinishRecovery({ ...device(null), setItem() {} }, key, null, "command")).toBe(false);
    expect(writeFinishRecovery({ ...device("first"), removeItem() {} }, key, "first", null)).toBe(false);
  });

  it("checks the historical version-one byte order and all decision fields", async () => {
    for (const decision of [
      { basis: "wall_clock_no_stale_signal" },
      { basis: "interruption_unknown" },
      { basis: "owner_reported", activeDurationSeconds: 3600 },
    ] as const) {
      const input = { ...original, durationDecision: decision };
      // Independent fixture for the original canonical identity.
      const historical = JSON.stringify({
        operation: "complete_session", commandSemanticsVersion: 1, sessionId,
        note: "Training today.", fatigue: 2,
        durationDecision: { basis: decision.basis,
          activeDurationSeconds: decision.basis === "owner_reported" ? 3600 : null },
        completionReason: "time_limit_reached",
      });
      const receipt = createHash("sha256").update(historical).digest("hex");
      expect(await matchesFinishReceipt(input, receipt)).toBe(true);
      for (const change of [
        { sessionId: crypto.randomUUID() }, { note: "Changed" }, { fatigue: 4 },
        { completionReason: "fatigue" as const },
        { durationDecision: { basis: "owner_reported" as const, activeDurationSeconds: 30 } },
      ]) expect(await matchesFinishReceipt({ ...input, ...change }, receipt)).toBe(false);
      expect(await matchesFinishReceipt(input, "missing")).toBe(false);
    }
  });
});
