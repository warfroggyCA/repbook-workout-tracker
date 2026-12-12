import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import ArchivePage from "@/app/(main)/archive/page";
import { archiveCountLabel, archiveTypeLabel } from "@/lib/archive-labels";
import * as archive from "@/services/archive";
import { createMigratedTestDatabase, type TestDatabase } from "../helpers/database";

const mocks = vi.hoisted(() => ({ user: vi.fn(), db: vi.fn() }));
vi.mock("@/db", () => ({ getDb: mocks.db }));
vi.mock("@/lib/user", () => ({ getCurrentUser: mocks.user }));
vi.mock("@/components/archive/archive-restore-button", () => ({ ArchiveRestoreButton: () => null }));

const owner = "10000000-0000-4000-8000-000000000014";

describe("Archive calendar filters", () => {
  let database: TestDatabase;
  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    await database.client.exec(`
      INSERT INTO users (id, email) VALUES ('${owner}', 'archive-dates@example.test');
      WITH operations AS (
        INSERT INTO archive_operations (user_id, action, summary, created_at, record_counts)
        SELECT '${owner}', 'archive', summary, instant::timestamptz,
          CASE WHEN summary = 'Late activity' THEN '{"activities":1}'::jsonb
               ELSE '{"workouts":1,"sets":2,"painLogs":0}'::jsonb END
        FROM (VALUES
          ('Before spring', '2026-03-08T04:59:59.999999Z'),
          ('Spring start', '2026-03-08T05:00:00Z'),
          ('Spring evening', '2026-03-09T03:59:59.999999Z'),
          ('After spring', '2026-03-09T04:00:00Z'),
          ('Before fall', '2026-11-01T03:59:59.999999Z'),
          ('Fall start', '2026-11-01T04:00:00Z'),
          ('First one thirty', '2026-11-01T05:30:00Z'),
          ('Second one thirty', '2026-11-01T06:30:00Z'),
          ('Late activity', '2026-11-02T02:00:00Z'),
          ('Fall evening', '2026-11-02T04:59:59.999999Z'),
          ('After fall', '2026-11-02T05:00:00Z'),
          ('Leap day', '2024-02-29T23:59:59.999999Z'),
          ('New month', '2024-03-01T00:00:00Z')
        ) AS sample(summary, instant)
        RETURNING id, user_id, summary
      )
      INSERT INTO archive_operation_records (operation_id, user_id, entity_type, entity_id)
      SELECT id, user_id, CASE WHEN summary = 'Late activity' THEN 'health_activity' ELSE 'workout_session' END, id::text
      FROM operations;
    `);
  }, 30_000);
  afterAll(async () => database?.close());
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.db.mockResolvedValue(database.db);
  });

  async function page(query: Partial<Record<"from" | "to" | "type", string | string[]>>, timezone = "America/Toronto") {
    mocks.user.mockResolvedValue({ id: owner, profile: { timezone } });
    return renderToStaticMarkup(await ArchivePage({ searchParams: Promise.resolve(query) }));
  }

  it("includes the last microsecond of a 23-hour day and excludes both adjacent dates", async () => {
    const list = vi.spyOn(archive, "getArchiveList");
    try {
      const html = await page({ from: "2026-03-08", to: "2026-03-08", type: "workouts" });
      expect(html).toContain("Spring evening");
      expect(html).toContain("Spring start");
      expect(html).not.toContain("Before spring");
      expect(html).not.toContain("After spring");
      expect(list).toHaveBeenCalledWith(database.db, owner, ["workout_session", "sample_history"],
        new Date("2026-03-07T00:00:00Z"), new Date("2026-03-10T00:00:00Z"));
    } finally {
      list.mockRestore();
    }
  });

  it("keeps both copies of the repeated hour and the 25th hour, with the chosen record type", async () => {
    const html = await page({ from: "2026-11-01", to: "2026-11-01", type: "workouts" });
    for (const summary of ["Fall start", "First one thirty", "Second one thirty", "Fall evening"]) {
      expect(html).toContain(summary);
    }
    for (const summary of ["Before fall", "After fall", "Late activity"]) expect(html).not.toContain(summary);
  });

  it("shows the displayed day's activity and keeps both dates when changing type", async () => {
    const html = await page({ from: "2026-11-01", to: "2026-11-01", type: "activities" });
    expect(html).toContain("Late activity");
    expect(html).toContain("1 activity");
    expect(html).toContain(">Activity<");
    expect(html).not.toContain("1 activities");
    expect(html).not.toContain("Fall start");
    expect(html).toContain('href="/archive?type=workouts&amp;from=2026-11-01&amp;to=2026-11-01"');
    expect(html).toContain('href="/archive?from=2026-11-01&amp;to=2026-11-01"');
    expect(html).toContain('href="/archive?type=activities"');
    expect(html).toContain('aria-current="page"');
  });

  it("keeps count names consistent with deletion review and preserves unknown records", async () => {
    const html = await page({ type: "workouts" });
    expect(html).toContain("1 workout");
    expect(html).toContain("2 sets");
    expect(html).not.toContain("0 pain records");
    expect(archiveCountLabel("activities", 2)).toBe("activities");
    expect(archiveCountLabel("healthActivities", 1)).toBe("activity");
    expect(archiveCountLabel("legacyNote", 1)).toBe("legacy note");
    expect(archiveTypeLabel("legacy_entry")).toBe("legacy entry");
    expect(archiveTypeLabel("constructor")).toBe("constructor");
  });

  it("honours leap day, the UTC last microsecond and open ends in a zone ahead of UTC", async () => {
    const leap = await page({ from: "2024-02-29", to: "2024-02-29" }, "UTC");
    expect(leap).toContain("Leap day");
    expect(leap).not.toContain("New month");
    const ahead = await page({ from: "2024-03-01", to: "" }, "Pacific/Kiritimati");
    expect(ahead).toContain("Leap day");
    const until = await page({ from: "", to: "2026-03-08" });
    expect(until).toContain("Spring evening");
    expect(until).not.toContain("After spring");
    expect(await page({ from: "", to: "" })).toContain("Late activity");
  });

  it("handles the full four-digit calendar range without sending invalid padded years", async () => {
    expect(await page({ from: "0001-01-01", to: "9999-12-31" })).toContain("Spring start");
  });

  it("never uses the server clock zone when the profile zone is invalid", async () => {
    const html = await page({ from: "2026-01-01" }, "Invalid/Region");
    expect(html).toContain("Check your time zone");
    expect(mocks.db).not.toHaveBeenCalled();
  });

  it.each([
    { from: "2026-02-29" }, { from: "0000-01-01" }, { to: "2026-04-31" },
    { from: "2026-1-1" }, { to: "bad" }, { from: ["2026-01-01", "2026-01-01"] },
    { to: ["", "2026-02-01"] }, { from: "2026-03-09", to: "2026-03-08" },
  ])("rejects invalid or ambiguous inputs without an unbounded read %o", async (query) => {
    const html = await page(query);
    expect(html).toContain('role="alert"');
    expect(html).not.toContain("Nothing archived here");
    expect(mocks.db).not.toHaveBeenCalled();
  });
});
