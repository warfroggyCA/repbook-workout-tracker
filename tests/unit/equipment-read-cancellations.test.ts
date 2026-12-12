import { EventEmitter } from "node:events";
import type { Page, Request } from "@playwright/test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { observeEquipmentReads } from "../helpers/equipment-read-cancellations";

const origin = "http://127.0.0.1:3113";
const sessionId = "d91dc212-935c-4724-aecf-843117acb51e";
const url = `${origin}/api/session/equipment?sessionId=${sessionId}&revision=0`;
const guidance = {
  sessionId, historyRevision: 0,
  equipmentSetups: { slot: { decisionState: "ready", currentSnapshotId: "snapshot", currentSelectionAvailable: true } },
};
const success = { ok: true, guidance };

function scenario(browser = {}) {
  const page = Object.assign(new EventEmitter(), { url: () => origin + "/session/" + sessionId }, browser);
  const reads = observeEquipmentReads(page as unknown as Page);
  function start(options: { href?: string; method?: string; error?: string; status?: number; body?: unknown } = {}) {
    const request = {
      url: () => options.href ?? url,
      method: () => options.method ?? "GET",
      resourceType: () => "fetch",
      failure: () => ({ errorText: options.error ?? "net::ERR_ABORTED" }),
      response: async () => ({
        url: () => options.href ?? url,
        status: () => options.status ?? 200,
        json: async () => options.body ?? success,
      }),
    } as unknown as Request;
    page.emit("request", request);
    return request;
  }
  return { ...reads, page, start, finish: (request: Request) => page.emit("requestfinished", request) };
}

function settledStart() {
  const frame = { url: () => origin + "/session/" + sessionId };
  const selections = ["a", "b"].map((id) => ({
    clientKey: "client-" + id, sessionExerciseId: id, equipmentItemId: "item-" + id,
    attachmentItemId: null, operation: "select", provenance: "auto_unique",
  }));
  const receipts = selections.map((s) => ({
    clientKey: s.clientKey, sessionExerciseId: s.sessionExerciseId, sessionId, ownerId: "owner",
    snapshotId: "snapshot-" + s.sessionExerciseId,
    occurrenceStates: [{ id: "row-" + s.sessionExerciseId, revision: 1 }],
  }));
  const panels = ["Using Bar", "Using Bench"];
  const equipmentSetups = Object.fromEntries(selections.map((s, i) => [s.sessionExerciseId, {
    decisionState: "ready", currentSelectionAvailable: true, options: [s],
    currentSnapshotId: receipts[i].snapshotId, currentEquipmentLabel: panels[i].slice(6),
  }]));
  const verified = {
    sessionId, historyRevision: 0, equipmentSetups,
    occurrences: receipts.map((r) => ({
      sessionExerciseId: r.sessionExerciseId, ...r.occurrenceStates[0], outcome: "pending",
    })),
  };
  const response = {
    url: () => url, status: () => 200, json: async () => ({ ok: true, guidance: verified }),
    dispose: vi.fn(),
  };
  const get = vi.fn(async () => response);
  const run = scenario({
    evaluate: async () => ({ receipts, panels: [...panels] }),
    request: { get },
    mainFrame: () => frame,
  });
  const acknowledge = (i: number, status = 200) => run.page.emit("response", {
    status: () => status, url: run.page.url,
    request: () => ({
      method: () => "POST", headers: () => ({ "next-action": "selection" }),
      postDataJSON: () => [selections[i]],
    }),
  });
  return {
    ...run, get, response, verified, panels, receipts, selections, acknowledge,
    refresh: () => run.page.emit("framenavigated", frame),
    reload: () => run.page.emit("request", { resourceType: () => "document", method: () => "GET" }),
  };
}

describe("equipment read cancellation evidence", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it("requires a later completed read in the same burst, even across consecutive cancellations", async () => {
    const run = scenario();
    run.finish(run.start());
    expect(run.deferEarlyAbort(run.start())).toBe(true);
    expect(run.deferEarlyAbort(run.start())).toBe(true);
    const replacement = run.start();
    expect(await run.unreplacedAborts()).toBe(2);
    run.finish(replacement);
    expect(await run.unreplacedAborts()).toBe(0);
  });

  it.each([
    { href: url.replace("3113", "3123") },
    { href: url.replace("revision=0", "revision=1") },
    { href: url.replace(sessionId, crypto.randomUUID()) },
    { status: 409 },
    { body: { ok: false, guidance } },
    { body: { ok: true, guidance: { ...guidance, historyRevision: 1 } } },
    { body: { ok: true, guidance: { ...guidance, sessionId: crypto.randomUUID() } } },
    { body: { ok: true, guidance: { ...guidance, equipmentSetups: {} } } },
  ])("rejects an unrelated or unsuccessful replacement (%#)", async (options) => {
    const run = scenario();
    expect(run.deferEarlyAbort(run.start())).toBe(true);
    run.finish(run.start(options));
    expect(await run.unreplacedAborts()).toBe(1);
  });

  it("keeps timeouts, unrelated requests, offline failures and late retries visible", async () => {
    const clock = vi.spyOn(performance, "now").mockReturnValue(100);
    const run = scenario();
    expect(run.deferEarlyAbort(run.start({ method: "POST" }))).toBe(false);
    expect(run.deferEarlyAbort(run.start({ href: origin + "/api/session/exercise-options" }))).toBe(false);
    expect(run.deferEarlyAbort(run.start({ error: "net::ERR_INTERNET_DISCONNECTED" }))).toBe(false);
    const stalled = run.start();
    expect(run.deferEarlyAbort(run.start())).toBe(true);
    clock.mockReturnValue(12_100);
    expect(run.deferEarlyAbort(stalled)).toBe(false);
    run.finish(run.start());
    expect(await run.unreplacedAborts()).toBe(1);
  });

  it("does not let a later success hide a failed replacement", async () => {
    const run = scenario();
    expect(run.deferEarlyAbort(run.start())).toBe(true);
    run.finish(run.start({ body: { ok: false } }));
    run.finish(run.start());
    expect(await run.unreplacedAborts()).toBe(1);
  });

  it("confirms a terminal burst only at the verified startup checkpoint", async () => {
    const run = settledStart();
    run.acknowledge(0);
    expect(run.deferEarlyAbort(run.start())).toBe(true);
    expect(run.deferEarlyAbort(run.start())).toBe(true);
    run.acknowledge(1);
    await run.confirmSettledStart();
    expect(await run.unreplacedAborts()).toBe(2);
    expect(run.get).not.toHaveBeenCalled();
    run.refresh();
    await run.confirmSettledStart();
    expect(run.get).toHaveBeenCalledExactlyOnceWith(url, { maxRedirects: 0, timeout: 5_000 });
    expect(run.response.dispose).toHaveBeenCalledOnce();
    expect(await run.unreplacedAborts()).toBe(0);
    expect(run.deferEarlyAbort(run.start())).toBe(true);
    expect(await run.unreplacedAborts()).toBe(1);
  });

  it("keeps older cancellations and later failed retries visible", async () => {
    const clock = vi.spyOn(performance, "now").mockReturnValue(50);
    const run = settledStart();
    expect(run.deferEarlyAbort(run.start())).toBe(true);
    clock.mockReturnValue(3_000);
    run.acknowledge(0);
    expect(run.deferEarlyAbort(run.start())).toBe(true);
    run.acknowledge(1);
    run.refresh();
    await run.confirmSettledStart();
    expect(await run.unreplacedAborts()).toBe(1);
    run.finish(run.start({ status: 409 }));
    expect(await run.unreplacedAborts()).toBe(2);
  });

  it.each([
    ["missing receipt", (run) => { run.receipts.pop(); }],
    ["foreign owner", (run) => { run.receipts[1].ownerId = "other"; }],
    ["different command", (run) => { run.receipts[1].clientKey = "other"; }],
    ["duplicate command", (run) => {
      run.selections[1].clientKey = run.receipts[1].clientKey = run.receipts[0].clientKey;
    }],
    ["different workout", (run) => { run.verified.sessionId = "other"; }],
    ["stale workout", (run) => { run.verified.historyRevision++; }],
    ["stale choice", (run) => { run.receipts[0].snapshotId = "old"; }],
    ["superseded occurrence", (run) => { run.verified.occurrences[1].revision++; }],
    ["unavailable equipment", (run) => { run.verified.equipmentSetups.b.currentSelectionAvailable = false; }],
    ["missing panel", (run) => { run.panels.pop(); }],
    ["pending choice", (run) => { run.panels[0] += " Updating"; }],
    ["failed check", (run) => { run.response.status = () => 409; }],
    ["manual selection", (run) => { run.selections[0].provenance = "user_selected"; }],
    ["page reload", (run) => { run.reload(); }],
  ] as [string, (run: ReturnType<typeof settledStart>) => void][])("rejects %s at startup", async (_, change) => {
    const run = settledStart();
    expect(run.deferEarlyAbort(run.start())).toBe(true);
    change(run);
    run.acknowledge(0);
    run.acknowledge(1);
    run.refresh();
    await run.confirmSettledStart();
    expect(await run.unreplacedAborts()).toBe(1);
  });

  it("never uses a late, failed or incomplete replacement to excuse a cancellation", async () => {
    const clock = vi.spyOn(performance, "now");
    for (const kind of ["late action", "failed action", "failed read", "incomplete read"]) {
      const run = settledStart();
      clock.mockReturnValue(100);
      expect(run.deferEarlyAbort(run.start())).toBe(true);
      if (kind === "late action") clock.mockReturnValue(2_100);
      run.acknowledge(0);
      run.acknowledge(1, kind === "failed action" ? 503 : 200);
      if (kind === "failed read") run.finish(run.start({ status: 409 }));
      if (kind === "incomplete read") run.start();
      run.refresh();
      await run.confirmSettledStart();
      expect(run.get).not.toHaveBeenCalled();
      expect(await run.unreplacedAborts()).toBe(1);
    }
  });
});
