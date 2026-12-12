// This runner upgrades an existing journal. Empty database initialization is separate.
export function checkedJournal(entries, migrations) {
  if (!entries.length || entries.length !== migrations.length) {
    throw new Error("Every migration needs exactly one journal entry.");
  }
  const tags = new Set();
  return entries.map(({ idx, when, tag }, index) => {
    const migration = migrations[index];
    if (
      idx !== index ||
      typeof tag !== "string" ||
      !/^[0-9]{4}_[a-z0-9_]+$/.test(tag) ||
      tags.has(tag) ||
      !Number.isSafeInteger(when) ||
      when <= (entries[index - 1]?.when ?? 0) ||
      migration.folderMillis !== when ||
      typeof migration.hash !== "string" ||
      !/^[a-f0-9]{64}$/.test(migration.hash)
    ) {
      throw new Error(`Invalid migration journal entry at index ${index}.`);
    }
    tags.add(tag);
    return { tag, ...migration };
  });
}

// Bind parameters are not available inside a DO block. Interpolate only
// validated timestamps and SHA-256 hex, never tags, paths or database values.
export function prefixGuard(journal, through) {
  if (!Number.isInteger(through) || through < 0 || through >= journal.length) {
    throw new Error("Invalid migration prefix.");
  }
  const expected = journal.slice(0, through + 1).map(({ folderMillis, hash }) => {
    if (
      !Number.isSafeInteger(folderMillis) ||
      typeof hash !== "string" ||
      !/^[a-f0-9]{64}$/.test(hash)
    ) {
      throw new Error("Invalid migration identity.");
    }
    return [String(folderMillis), hash];
  });
  return `
    DO $guard$
    BEGIN
      IF pg_catalog.current_schema() IS DISTINCT FROM 'public' THEN
        RAISE EXCEPTION 'Migration requires the public schema as the default.';
      END IF;
      IF (
        SELECT jsonb_agg(jsonb_build_array(created_at::text, hash) ORDER BY id)
        FROM drizzle.__drizzle_migrations
      ) IS DISTINCT FROM '${JSON.stringify(expected)}'::jsonb THEN
        RAISE EXCEPTION 'Migration journal does not match the reviewed prefix.';
      END IF;
    END
    $guard$`;
}

export function migrationBatch(tx, journal, index) {
  const migration = journal[index];
  return [
    tx.query("LOCK TABLE drizzle.__drizzle_migrations IN EXCLUSIVE MODE"),
    tx.query(prefixGuard(journal, index - 1)),
    // The reviewed migrations create and replace unqualified public objects.
    // Never resolve a missing name in a personal or unrelated fallback schema.
    tx.query("SET LOCAL search_path TO public, pg_temp"),
    ...migration.sql
      .filter((statement) => statement.trim().length > 0)
      .map((statement) => tx.query(statement)),
    tx.query(
      `INSERT INTO drizzle.__drizzle_migrations (hash, created_at)
       VALUES ($1, $2)`,
      [migration.hash, migration.folderMillis]
    ),
    tx.query(prefixGuard(journal, index)),
  ];
}
