import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { neon } from "@neondatabase/serverless";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { checkedJournal, migrationBatch, prefixGuard } from "./lib/migration-journal.mjs";

const CONFIRMATION = "production-hardening-123e1a0";
const databaseUrl = process.env.DATABASE_URL?.trim();
const expectedCurrentTag = process.env.EXPECTED_CURRENT_MIGRATION?.trim();
const targetTag = process.env.TARGET_MIGRATION?.trim();

if (!databaseUrl) throw new Error("DATABASE_URL is required.");
if (process.env.CONFIRM_NEON_MIGRATION !== CONFIRMATION) {
  throw new Error("The exact Neon migration confirmation is required.");
}
if (!expectedCurrentTag) {
  throw new Error("EXPECTED_CURRENT_MIGRATION is required.");
}

const migrationsFolder = fileURLToPath(
  new URL("../src/db/migrations", import.meta.url)
);
const journalPath = new URL(
  "../src/db/migrations/meta/_journal.json",
  import.meta.url
);
const journalFile = JSON.parse(await readFile(journalPath, "utf8"));
const journal = checkedJournal(
  journalFile.entries,
  readMigrationFiles({ migrationsFolder })
);
const start = journal.findIndex(({ tag }) => tag === expectedCurrentTag);
if (start === -1) {
  throw new Error(`Unknown expected migration tag ${expectedCurrentTag}.`);
}
const target = targetTag
  ? journal.findIndex(({ tag }) => tag === targetTag)
  : journal.length - 1;
if (target === -1) {
  throw new Error(`Unknown target migration tag ${targetTag}.`);
}
if (target < start) {
  throw new Error("TARGET_MIGRATION cannot be older than EXPECTED_CURRENT_MIGRATION.");
}

let stage = "initial journal check";
try {
  const sql = neon(databaseUrl);
  await sql.query(prefixGuard(journal, start));
  for (let index = start + 1; index <= target; index++) {
    stage = journal[index].tag;
    await sql.transaction(
      (tx) => migrationBatch(tx, journal, index),
      { isolationLevel: "Serializable" }
    );
    process.stdout.write(`Applied ${stage}.\n`);
  }

  stage = "final journal check";
  await sql.query(prefixGuard(journal, target));
  process.stdout.write(
    `${JSON.stringify({
      journalRows: target + 1,
      newestTag: journal[target].tag,
      targetTag: journal[target].tag,
    })}\n`
  );
} catch {
  // A dropped response can leave commit status unknown. Never print driver details.
  process.stderr.write(
    `Could not confirm ${stage}. Check the complete migration journal before retrying.\n`
  );
  process.exitCode = 1;
}
