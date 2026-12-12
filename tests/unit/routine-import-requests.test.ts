import { describe, expect, it, vi } from "vitest";
import type {
  ConfirmImportInput,
  RoutineParseRequest,
  RoutineParseResponse,
} from "@/app/actions/import";
import {
  resolveRoutinePublication,
  RoutineParseRequests,
} from "@/components/import/routine-import-requests";

describe("routine request identity", () => {
  it("ignores reordered replies and replies arriving after an edit", async () => {
    const requests = new RoutineParseRequests();
    const old = Promise.withResolvers<RoutineParseResponse>();
    const late = requests.request("old", "ai", () => old.promise);
    requests.reset();
    const latest = await requests.request("new", "manual", async () => ({
      ok: false, reason: "current",
    }));
    old.resolve({ ok: false, reason: "stale" });
    expect(latest).toEqual({ ok: false, reason: "current" });
    await expect(late).resolves.toBeNull();

    const interrupted = Promise.withResolvers<RoutineParseResponse>();
    const pending = requests.request("new", "manual", () => interrupted.promise);
    requests.reset();
    interrupted.reject(new Error("disconnected"));
    await expect(pending).resolves.toBeNull();
  });

  it("reuses only the same request after an interruption and retires discarded attempts", async () => {
    const requests = new RoutineParseRequests();
    const parse = vi.fn<(input: RoutineParseRequest) => Promise<RoutineParseResponse>>()
      .mockRejectedValueOnce(new Error("disconnected"))
      .mockResolvedValue({ ok: false, reason: "try again", discarded: true });
    for (const method of ["ai", "manual", "ai", "ai"] as const) {
      await requests.request("Synthetic review", method, parse);
    }
    const [first, manual, retry, fresh] = parse.mock.calls.map(([request]) => request);
    expect(first).toMatchObject({ allowAI: true });
    expect(manual).not.toHaveProperty("allowAI");
    expect(manual.clientImportId).not.toEqual(first.clientImportId);
    expect(retry).toEqual(first);
    expect(fresh.clientImportId).not.toEqual(first.clientImportId);
  });
});

describe("uncertain publication", () => {
  const review: ConfirmImportInput = {
    schemaVersion: "program-input-review/1",
    importEventId: crypto.randomUUID(),
    baseProgramVersionId: null,
    equipmentFitReviewed: true,
    stageDigest: "a".repeat(64),
    programName: "Synthetic review",
    days: [],
  };

  it("does not retry a write when both the response and the receipt are unavailable", async () => {
    const publish = vi.fn().mockRejectedValue(new Error("disconnected"));
    const check = vi.fn().mockRejectedValueOnce(new Error("disconnected"))
      .mockResolvedValueOnce({ ok: false });
    for (const intent of ["publish", "check"] as const) {
      await expect(resolveRoutinePublication(review, intent, publish, check))
        .resolves.toMatchObject({
          ok: false, uncertain: true, reason: expect.stringContaining("may already have changed"),
        });
    }
    expect(check).toHaveBeenCalledTimes(2);
    expect(check).toHaveBeenCalledWith(review);
    expect(publish).toHaveBeenCalledTimes(1);
    const receipt = { ok: true, programVersionId: crypto.randomUUID() };
    publish.mockResolvedValueOnce(receipt);
    await expect(resolveRoutinePublication(review, "publish", publish, check)).resolves.toEqual(receipt);
    expect(publish.mock.calls).toEqual([[review], [review]]);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it("leaves a validation rejection editable without attempting any recovery", async () => {
    const rejected = { ok: false as const, reason: "Review your changes" };
    const check = vi.fn();
    await expect(resolveRoutinePublication(review, "publish", async () => rejected, check))
      .resolves.toEqual(rejected);
    expect(check).not.toHaveBeenCalled();
  });
});
