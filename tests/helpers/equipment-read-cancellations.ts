import type { Page, Request } from "@playwright/test";
import type { EquipmentSelectionAcknowledgement } from "../../src/lib/workout-set-outbox";
import type { SessionEquipmentGuidance } from "../../src/services/session-equipment-guidance";

// The runner cancels an obsolete read when another selection is acknowledged.
// Limit this to a burst of reads, well before the runner's 12-second timeout.
const burstMs = 2_000;
type Read = {
  startup: object;
  confirmedByAction?: boolean;
  url: URL;
  started: number;
  cancelled?: boolean;
  completed?: Promise<boolean>;
};

async function confirmedEquipment(request: Request, url: URL) {
  const response = await request.response();
  if (response?.status() !== 200 || response.url() !== url.href) return false;
  const result = await response.json();
  const guidance = result?.guidance;
  return result?.ok === true &&
    guidance?.sessionId === url.searchParams.get("sessionId") &&
    guidance.historyRevision === Number(url.searchParams.get("revision")) &&
    Object.values(guidance.equipmentSetups ?? {}).some((setup) =>
      setup != null && typeof setup === "object" &&
      "decisionState" in setup && setup.decisionState === "ready" &&
      "currentSelectionAvailable" in setup && setup.currentSelectionAvailable === true &&
      "currentSnapshotId" in setup && typeof setup.currentSnapshotId === "string" &&
      setup.currentSnapshotId.length > 0,
    );
}

type Selection = {
  clientKey: string;
  sessionExerciseId: string;
  equipmentItemId: string;
  attachmentItemId: string | null;
  received: number;
};

function automaticSelection(request: Request): Selection | null {
  if (request.method() !== "POST" || !request.headers()["next-action"]) return null;
  try {
    const args = request.postDataJSON();
    if (!Array.isArray(args) || args.length !== 1) return null;
    const selection = args[0];
    if (selection?.operation !== "select" || selection.provenance !== "auto_unique" ||
        !selection.clientKey || !selection.sessionExerciseId || !selection.equipmentItemId) return null;
    return { ...selection, received: performance.now() };
  } catch {
    return null;
  }
}

// The action can update the rendered workout without another application GET.
// Only at startup, cross-check every automatic choice against its receipt,
// the displayed panels and a separate authenticated read of that revision.
async function verifiedStart(page: Page, url: URL, selections: Selection[]) {
  const sessionId = url.searchParams.get("sessionId");
  if (page.url() !== `${url.origin}/session/${sessionId}` ||
      url.searchParams.get("revision") !== "0" || selections.length < 2 ||
      new Set(selections.map((s) => s.clientKey)).size !== selections.length ||
      new Set(selections.map((s) => s.sessionExerciseId)).size !== selections.length) return false;

  const { receipts, panels } = await page.evaluate(() => {
    const queue = JSON.parse(localStorage.getItem("workout-tracker:equipment-selection-outbox:v1") ?? "null");
    const acks = JSON.parse(localStorage.getItem("workout-tracker:equipment-selection-acknowledgements:v1") ?? "null");
    return {
      receipts: queue?.version === 1 && Array.isArray(queue.entries) && !queue.entries.length &&
        acks?.version === 1 && Array.isArray(acks.entries)
        ? acks.entries as EquipmentSelectionAcknowledgement[] : [],
      panels: Array.from(document.querySelectorAll('section[aria-label^="Equipment setup for "]'),
        (section) => section.textContent ?? ""),
    };
  });
  const current = receipts.filter((entry) => entry.sessionId === sessionId);
  if (current.length !== selections.length || !current[0]?.ownerId ||
      current.some((entry) => entry.ownerId !== current[0].ownerId) ||
      panels.some((text) => !text.includes("Using ") || /\b(?:Confirming|Pending|Updating)\b/.test(text))) return false;

  // APIRequestContext shares cookies, but never counts as a browser retry.
  const response = await page.request.get(url.href, { maxRedirects: 0, timeout: 5_000 });
  try {
    if (response.status() !== 200 || response.url() !== url.href) return false;
    const { ok, guidance }: { ok: boolean; guidance: SessionEquipmentGuidance } = await response.json();
    if (ok !== true || guidance?.sessionId !== sessionId || guidance.historyRevision !== 0) return false;
    return selections.every((s) => {
      const receipt = current.find((r) => r.clientKey === s.clientKey && r.sessionExerciseId === s.sessionExerciseId);
      const setup = guidance.equipmentSetups[s.sessionExerciseId];
      if (!receipt?.snapshotId || setup?.currentSnapshotId !== receipt.snapshotId ||
          setup.decisionState !== "ready" || setup.currentSelectionAvailable !== true ||
          setup.options.length !== 1 || setup.options[0].equipmentItemId !== s.equipmentItemId ||
          setup.options[0].attachmentItemId !== s.attachmentItemId || !setup.currentEquipmentLabel) return false;
      const label = [setup.currentEquipmentLabel, setup.currentAttachmentLabel].filter(Boolean).join(" · ");
      const panel = panels.findIndex((text) => text.includes("Using " + label));
      if (panel === -1) return false;
      panels.splice(panel, 1);
      return !!receipt.occurrenceStates?.length && receipt.occurrenceStates.every((row) =>
        Number.isSafeInteger(row.revision) && guidance.occurrences.some((o) =>
          o.sessionExerciseId === s.sessionExerciseId && o.id === row.id &&
          o.revision === row.revision && o.outcome === "pending"),
      );
    });
  } finally {
    await response.dispose();
  }
}

export function observeEquipmentReads(page: Page) {
  const reads = new Map<Request, Read>();
  const newStart = () => ({ url: page.url(), refreshed: -Infinity, selections: [] as Selection[] });
  let start = newStart();
  page.on("framenavigated", (frame) => {
    if (frame !== page.mainFrame()) return;
    // Next replaces history state on the same URL when it applies the action.
    // A real document request (including a reload) starts a separate visit.
    if (frame.url() === start.url) start.refreshed = performance.now();
    else start = newStart();
  });
  page.on("response", (response) => {
    if (response.status() !== 200 || response.url() !== start.url) return;
    const selection = automaticSelection(response.request());
    if (selection) start.selections.push(selection);
  });
  page.on("request", (request) => {
    if (request.resourceType() === "document") start = newStart();
    if (request.method() !== "GET" || request.resourceType() !== "fetch") return;
    const url = new URL(request.url());
    if (url.pathname !== "/api/session/equipment" || url.origin !== new URL(page.url()).origin ||
        url.searchParams.size !== 2 || !url.searchParams.get("sessionId") ||
        !/^\d+$/.test(url.searchParams.get("revision") ?? "")) return;
    reads.set(request, { url, started: performance.now(), startup: start });
  });
  page.on("requestfinished", (request) => {
    const read = reads.get(request);
    if (read) read.completed = confirmedEquipment(request, read.url).catch(() => false);
  });
  return {
    deferEarlyAbort(request: Request) {
      const read = reads.get(request);
      if (!read || request.failure()?.errorText !== "net::ERR_ABORTED" ||
          performance.now() - read.started >= burstMs) return false;
      read.cancelled = true;
      return true;
    },
    async confirmSettledStart() {
      const startup = start;
      const attempts = [...reads.values()];
      const last = attempts.at(-1);
      if (!last?.cancelled || last.startup !== startup ||
          startup.refreshed < last.started || startup.refreshed - last.started >= burstMs) return;
      const burst: Read[] = [];
      for (const read of attempts.reverse()) {
        if (!read.cancelled || read.url.href !== last.url.href || read.startup !== startup ||
            last.started - read.started >= burstMs) break;
        burst.push(read);
      }
      // The server action can send headers just before its refreshed page
      // arrives. Allow one automatic-setup debounce interval for that case.
      const selections = [...startup.selections];
      if (!burst.every((read) => selections.some(({ received }) =>
        received >= read.started - 500 && received <= startup.refreshed && received < read.started + burstMs,
      ))) return;
      if (await verifiedStart(page, last.url, selections) &&
          start === startup && startup.selections.length === selections.length && reads.size === attempts.length) {
        for (const read of burst) read.confirmedByAction = true;
      }
    },
    async unreplacedAborts() {
      const attempts = [...reads.values()];
      let count = 0;
      for (const [index, read] of attempts.entries()) {
        if (!read.cancelled) continue;
        const replacement = attempts.slice(index + 1).find((later) =>
          later.url.href === read.url.href && !later.cancelled,
        );
        if (!replacement && read.confirmedByAction) continue;
        if (!replacement || replacement.started - read.started >= burstMs ||
            !(await replacement.completed)) count++;
      }
      return count;
    },
  };
}
