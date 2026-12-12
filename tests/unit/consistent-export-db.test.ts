import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GET as getLlmReport } from "@/app/api/export/llm-report/route";
import { GET as getVersion } from "@/app/api/program/versions/[id]/export/route";
import { resultRows } from "@/db/result";
import { expensiveOperationLeases, exportEvents, fatigueLogs, painLogs, programVersions, users } from "@/db/schema";
import { withConsistentRead } from "@/db/transaction";
import { buildPainFatigueCsv } from "@/services/export";
import { hashProgramDocument } from "@/services/program-document-hash";
import { createMigratedTestDatabase, type TestDatabase } from "../helpers/database";
import { seedV2H02CadenceTargetsTime, type V2H02CadenceFixture } from "../helpers/v2-h02-cadence-targets-time";

const mocks = vi.hoisted(() => ({ db: vi.fn(), user: vi.fn() }));
vi.mock("@/db", () => ({ getDb: mocks.db }));
vi.mock("@/lib/route-auth", () => ({ getRouteUser: mocks.user }));
vi.mock("@/lib/program-editor-feature", () => ({ isProgramEditorEnabled: () => true }));

describe("consistent downloads", () => {
  let database: TestDatabase;
  let fixture: V2H02CadenceFixture;
  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    fixture = await seedV2H02CadenceTargetsTime(database.db);
  }, 30_000);
  afterAll(async () => database.close());

  it("uses a repeatable read snapshot and rejects writes only inside the capture", async () => {
    const { db } = database;
    const settings = await withConsistentRead(db, async (tx) =>
      resultRows(await tx.execute(sql`
        SELECT current_setting('transaction_isolation') AS isolation,
               current_setting('transaction_read_only') AS read_only
      `)),
    );
    expect(settings).toEqual([{ isolation: "repeatable read", read_only: "on" }]);
    const attempted = { email: "export-side-effect@example.com" };
    await expect(withConsistentRead(db, async (tx) =>
      tx.insert(users).values(attempted).returning(),
    )).rejects.toThrow();
    await expect(db.insert(users).values(attempted).returning()).resolves.toHaveLength(1);
  });

  it("downloads only the owner's exact Program document and activation metadata", async () => {
    const { db } = database;
    const [version] = await db.select().from(programVersions);
    const download = () => getVersion(new Request("http://localhost/export"), {
      params: Promise.resolve({ id: version.id }),
    });
    mocks.db.mockResolvedValue(db);
    mocks.user.mockResolvedValue({ id: fixture.otherUserId });
    expect((await download()).status).toBe(404);
    mocks.user.mockResolvedValue({ id: fixture.userId });
    const response = await download();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    const body = await response.json();
    expect(body).toMatchObject({
      format: "workout-tracker-program-version",
      schemaVersion: 2,
      version: {
        id: version.id,
        isCurrent: true,
        documentHash: hashProgramDocument(body.document),
      },
      document: { programId: version.programId },
    });
  });

  it("captures the complete report read-only and writes its receipt and lease separately", async () => {
    const { db } = database;
    mocks.db.mockResolvedValue(db);
    mocks.user.mockResolvedValue({ id: fixture.userId });
    const response = await getLlmReport(new Request("http://localhost/api/export/llm-report"));
    expect(response.status).toBe(200);
    expect(await db.select().from(exportEvents)).toMatchObject([{
      userId: fixture.userId, kind: "markdown",
      filters: { range: "all", purpose: "llm_ready_training_report" },
    }]);
    expect(await db.select().from(expensiveOperationLeases)).toMatchObject([{
      userId: fixture.userId, kind: "export", leaseToken: null, lastCompletedAt: expect.any(Date),
    }]);
  });

  it("keeps standalone observations while excluding links to another owner's session", async () => {
    const { db } = database;
    const base = { userId: fixture.userId, severity: 2 };
    const other = { ...base, sessionId: fixture.sessionIds.otherOwner, note: "Wrong session" };
    await db.insert(painLogs).values([
      { ...base, bodyPart: "shoulder", note: "Standalone pain" },
      { ...other, bodyPart: "shoulder" },
    ]);
    await db.insert(fatigueLogs).values([{ ...base, note: "Standalone fatigue" }, other]);
    const csv = await buildPainFatigueCsv(db, fixture.userId, null);
    expect(csv).toContain("Standalone pain");
    expect(csv).toContain("Standalone fatigue");
    expect(csv).not.toContain("Wrong session");
  });
});
