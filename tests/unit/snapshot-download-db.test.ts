import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/snapshots/[id]/download/route";
import { dataSnapshots, users } from "@/db/schema";
import {
  captureUserSnapshot,
  snapshotRecordCounts,
  type CanonicalSnapshotPayload,
} from "@/services/snapshot-capture";
import {
  encryptSnapshotBytes,
  sha256Hex,
  SNAPSHOT_ENCRYPTION_ALGORITHM,
} from "@/services/snapshot-crypto";
import { MemorySnapshotObjectStore } from "@/services/snapshot-store";
import { createMigratedTestDatabase, type TestDatabase } from "../helpers/database";

const mocks = vi.hoisted(() => ({ db: vi.fn(), user: vi.fn(), store: vi.fn() }));
vi.mock("@/db", () => ({ getDb: mocks.db }));
vi.mock("@/lib/route-auth", () => ({ getRouteUser: mocks.user }));
vi.mock("@/services/snapshot-store", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/services/snapshot-store")>(),
  getSnapshotObjectStore: mocks.store,
}));

describe("verified snapshot download ownership", () => {
  let database: TestDatabase;
  let owner: string;
  let other: string;
  let captured: CanonicalSnapshotPayload;
  const store = new MemorySnapshotObjectStore();
  const key = Buffer.alloc(32, 12);

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    const { db } = database;
    [{ id: owner }, { id: other }] = await db.insert(users).values([
      { email: "download@example.test" }, { email: "other@example.test" },
    ]).returning();
    captured = await captureUserSnapshot(db, owner, new Date(), "synthetic");
    mocks.db.mockResolvedValue(db);
    mocks.user.mockResolvedValue({ id: owner });
    mocks.store.mockReturnValue(store);
    vi.stubEnv("SNAPSHOT_ENCRYPTION_KEY_TEST", key.toString("base64"));
  }, 30_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await database.close();
  });

  // A valid encrypted object with matching checksums and counts can still have
  // been associated with the wrong account. Keep the metadata owner fixed.
  async function download(payload: CanonicalSnapshotPayload) {
    const { db } = database;
    const plaintext = Buffer.from(JSON.stringify(payload, null, 2));
    const encrypted = encryptSnapshotBytes(plaintext, key, "test");
    const id = crypto.randomUUID();
    const objectPath = `snapshots/${owner}/${id}.wtbk`;
    const stored = await store.put(objectPath, encrypted);
    const [before] = await db.insert(dataSnapshots).values({
      id, userId: owner, name: "Synthetic copy", reason: "manual", snapshotKind: "user", status: "verified",
      objectPath, objectEtag: stored.etag, appVersion: payload.appVersion,
      schemaVersion: payload.schemaVersion, sizeBytes: encrypted.length,
      recordCounts: snapshotRecordCounts(payload), plaintextChecksum: sha256Hex(plaintext),
      ciphertextChecksum: sha256Hex(encrypted), encryptionAlgorithm: SNAPSHOT_ENCRYPTION_ALGORITHM,
      encryptionKeyVersion: "test", verifiedAt: new Date(),
    }).returning();
    const response = await GET(new Request("http://localhost"), { params: Promise.resolve({ id }) });
    expect(await db.query.dataSnapshots.findFirst({ where: eq(dataSnapshots.id, id) })).toEqual(before);
    expect(sha256Hex(await store.get(objectPath))).toBe(before.ciphertextChecksum);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    return { response, plaintext };
  }

  async function expectUnavailable(payload: CanonicalSnapshotPayload) {
    const { response } = await download(payload);
    expect(response.status).toBe(404);
    expect(response.headers.has("content-disposition")).toBe(false);
    expect(await response.text()).toBe("Verified snapshot is unavailable.");
  }

  it("withholds a different owner's complete copy despite matching metadata checksums", async () => {
    const foreign = await captureUserSnapshot(database.db, other, new Date(), "synthetic");
    await expectUnavailable(foreign);
  });

  it("rejects missing, duplicate or malformed owner records", async () => {
    const missing = structuredClone(captured);
    delete missing.tables.users;
    await expectUnavailable(missing);
    for (const rows of [[], [null], [{}], [...captured.tables.users, ...captured.tables.users]]) {
      await expectUnavailable({ ...captured, tables: { ...captured.tables, users: rows } });
    }
  });

  it("rejects an unrelated or missing direct owner even with a matching account row", async () => {
    const conflicts: CanonicalSnapshotPayload["tables"][] = [
      { pain_logs: [{ user_id: other }] },
      { audit_logs: [{ user_id: null }] },
      { user_profiles: [{}] },
      { exercises: [{ user_id: other }] },
    ];
    for (const tables of conflicts) {
      await expectUnavailable({ ...captured, tables: { ...captured.tables, ...tables } });
    }
  });

  it("returns current and older copies byte for byte, including shared exercises", async () => {
    const legacy = structuredClone(captured);
    legacy.schemaVersion = "6";
    delete legacy.tables.recovery_runs;
    delete legacy.tables.integrity_findings;
    legacy.tables.exercises.push({ user_id: null }, { user_id: owner });
    await expectUnavailable({ ...legacy, tables: { ...legacy.tables, users: [{ id: other }] } });
    for (const payload of [captured, legacy]) {
      const { response, plaintext } = await download(payload);
      expect(response.status).toBe(200);
      expect(Buffer.from(await response.arrayBuffer())).toEqual(plaintext);
    }
  });
});
