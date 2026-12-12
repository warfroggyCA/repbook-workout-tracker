import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { checkedJournal, migrationBatch, prefixGuard } from "../../scripts/lib/migration-journal.mjs";
import { describe, expect, it } from "vitest";

const script = resolve(process.cwd(), "scripts/migrate-neon-atomic.mjs");
const baseEnvironment = {
  ...process.env,
  DATABASE_URL: "postgresql://invalid:invalid@127.0.0.1:1/invalid",
  CONFIRM_NEON_MIGRATION: "production-hardening-123e1a0",
};

function runMigrationGuard(overrides: Record<string, string>) {
  return spawnSync(process.execPath, [script], {
    cwd: process.cwd(),
    env: { ...baseEnvironment, ...overrides },
    encoding: "utf8",
  });
}

describe("guarded Neon migration staging", () => {
  it("refuses an unknown stopping migration before connecting", () => {
    const result = runMigrationGuard({
      EXPECTED_CURRENT_MIGRATION: "0042_eminent_king_cobra",
      TARGET_MIGRATION: "not-a-migration",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Unknown target migration tag not-a-migration");
    expect(result.stderr).not.toContain("ECONNREFUSED");
  });

  it("refuses to move a migration journal backwards before connecting", () => {
    const result = runMigrationGuard({
      EXPECTED_CURRENT_MIGRATION: "0044_versioned_program_editor_preview",
      TARGET_MIGRATION: "0043_versioned_program_editor_expand",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "TARGET_MIGRATION cannot be older than EXPECTED_CURRENT_MIGRATION"
    );
    expect(result.stderr).not.toContain("ECONNREFUSED");
  });
});

const entries = [
  { idx: 0, tag: "0000_start", when: 100 },
  { idx: 1, tag: "0001_second", when: 200 },
  { idx: 2, tag: "0002_last", when: 300 },
];
const migrations = entries.map(({ idx, when }) => ({
  folderMillis: when,
  hash: String(idx).repeat(64),
  sql: ["INSERT INTO sentinel VALUES (1)"],
}));
const journal = checkedJournal(entries, migrations);

describe("complete migration identities", () => {
  it("rejects ambiguous local identities and untrusted values", () => {
    for (const invalid of [
      { idx: 0 }, { when: 100 }, { tag: entries[0].tag }, { tag: "../bad" },
    ]) {
      expect(() => checkedJournal(
        [entries[0], { ...entries[1], ...invalid }, entries[2]], migrations
      )).toThrow();
    }
    expect(() => prefixGuard([{ folderMillis: 100, hash: "'broken" }], 0)).toThrow();
    expect(() => prefixGuard(journal, -1)).toThrow();
  });

  it("refuses a different default schema and limits unqualified DDL to public", async () => {
    const db = new PGlite();
    try {
      await db.exec(`
        CREATE SCHEMA drizzle;
        CREATE TABLE drizzle.__drizzle_migrations (id serial PRIMARY KEY, hash text, created_at bigint);
        INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES (repeat('0', 64), 100);
        CREATE SCHEMA other;
        CREATE TABLE other.example (value int);
      `);
      const apply = async (statement: string) => {
        const queries = migrationBatch(
          { query: (sql: string, params?: unknown[]) => ({ sql, params }) },
          [journal[0], { ...journal[1], sql: [statement] }],
          1,
        );
        await db.transaction(async (tx) => {
          for (const { sql, params } of queries) await tx.query(sql, params);
        });
      };
      await db.exec("SET search_path TO other, public");
      await expect(db.query(prefixGuard(journal, 0))).rejects.toThrow("public schema");
      await expect(apply("CREATE TABLE misplaced (value int)")).rejects.toThrow("public schema");
      await db.exec("SET search_path TO public, other");
      await expect(apply("ALTER TABLE example ADD COLUMN changed int")).rejects.toThrow("does not exist");
      await expect(apply("SET LOCAL search_path TO other, public")).rejects.toThrow("public schema");
      await db.query(prefixGuard(journal, 0));
      await apply("CREATE TABLE approved (value int)");
      await db.query(prefixGuard(journal, 1));
      expect((await db.query(`
        SELECT to_regclass('other.misplaced') IS NULL AS untouched,
          to_regclass('public.approved') IS NOT NULL AS installed,
          current_setting('search_path') AS original
      `)).rows).toEqual([{ untouched: true, installed: true, original: "public, other" }]);
    } finally {
      await db.close();
    }
  }, 30_000);

  it("checks every row before writing and again before commit", async () => {
    const db = new PGlite();
    try {
      await db.exec(`
        CREATE SCHEMA drizzle;
        CREATE TABLE drizzle.__drizzle_migrations (id serial PRIMARY KEY, hash text, created_at bigint);
        CREATE TABLE sentinel (value int);
      `);
      async function apply(sql = migrations[2].sql) {
        const queries = migrationBatch(
          { query: (statement: string, params?: unknown[]) => ({ statement, params }) },
          [...journal.slice(0, 2), { ...journal[2], sql }],
          2
        );
        await db.transaction(async (tx) => {
          for (const { statement, params } of queries) await tx.query(statement, params);
        });
      }
      async function seed(indices: number[]) {
        await db.exec("TRUNCATE drizzle.__drizzle_migrations");
        for (const index of indices) {
          const { hash, folderMillis } = migrations[index];
          await db.query("INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)", [hash, folderMillis]);
        }
      }
      for (const indices of [[], [1], [0, 0, 1], [1, 0], [0, 1, 2]]) {
        await seed(indices);
        await expect(apply(["SELECT 1/0"])).rejects.toThrow("reviewed prefix");
      }
      await seed([0, 1]);
      await db.exec("UPDATE drizzle.__drizzle_migrations SET hash = repeat('a', 64) WHERE created_at = 100");
      await expect(apply()).rejects.toThrow("reviewed prefix");
      await seed([0, 1]);
      await expect(apply([...migrations[2].sql, "DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 100"]))
        .rejects.toThrow("reviewed prefix");
      expect((await db.query("SELECT * FROM sentinel")).rows).toEqual([]);
      await apply();
      await db.query(prefixGuard(journal, 2));
      expect((await db.query("SELECT * FROM sentinel")).rows).toEqual([{ value: 1 }]);
    } finally {
      await db.close();
    }
  }, 30_000);
});
