import { beforeEach, describe, expect, it, vi } from "vitest";
import { createContextualNoteAction } from "@/app/actions/contextual-notes";
import { hashContextualNotePayload } from "@/lib/contextual-note-outbox";
import { contextualNoteCreateInputSchema } from "@/lib/contextual-note-contract";

const mocks = vi.hoisted(() => ({
  user: vi.fn(),
  db: vi.fn(),
  save: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("@/lib/user", () => ({ getCurrentUser: mocks.user }));
vi.mock("@/db", () => ({ getDb: mocks.db }));
vi.mock("@/services/contextual-notes", () => ({ createContextualNote: mocks.save }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.refresh }));

const owner = "10000000-0000-4000-8000-000000000001";
const payload = contextualNoteCreateInputSchema.parse({
  clientKey: "20000000-0000-4000-8000-000000000001",
  body: "Synthetic private note",
  coachVisible: false,
  inputMode: "typed",
  recordedAt: "2026-07-22T20:00:00.000Z",
  attachmentKind: "general",
  capturedContext: { schemaVersion: 1, destination: "today" },
});

describe("queued contextual note ownership", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.user.mockResolvedValue({ id: owner });
  });

  it.each(["10000000-0000-4000-8000-000000000002", "", undefined])(
    "rejects a changed or missing owner before writing a general note (%s)",
    async (expectedOwnerId) => {
      const result = await createContextualNoteAction(payload, expectedOwnerId as string);
      expect(result).toMatchObject({ ok: false, retryable: false });
      expect(JSON.stringify(result)).not.toContain(payload.body);
      expect(mocks.db).not.toHaveBeenCalled();
      expect(mocks.save).not.toHaveBeenCalled();
      expect(mocks.refresh).not.toHaveBeenCalled();
    },
  );

  it.each(["saved", "replayed"])("keeps the original receipt for a %s note", async (outcome) => {
    mocks.save.mockResolvedValue({ outcome, note: { id: "synthetic" } });
    const result = await createContextualNoteAction(payload, owner);
    expect(mocks.save).toHaveBeenCalledWith(undefined, owner, payload);
    expect(result).toMatchObject({
      ok: true,
      outcome,
      clientKey: payload.clientKey,
      payloadHash: hashContextualNotePayload(payload),
    });
  });
});
