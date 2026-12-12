import { is, sql } from "drizzle-orm";
import { PgTransaction } from "drizzle-orm/pg-core";
import type { PGlite } from "@electric-sql/pglite";
import type { Db } from "@/db";
import * as schema from "@/db/schema";
import { optionalEnv } from "@/lib/env";

type TransactionalDb = Db & {
  transaction<T>(callback: (tx: Db) => Promise<T>): Promise<T>;
};

type PgliteBridgeGlobal = typeof globalThis & {
  workoutTrackerPgliteBridgeClient?: PGlite;
};

// Neon HTTP does not support interactive transactions. Use the same
// transaction-capable connection for all statements, including advisory locks.
export async function withDbTransaction<T>(
  db: Db,
  callback: (tx: Db) => Promise<T>,
): Promise<T> {
  const bridgeClient = (globalThis as PgliteBridgeGlobal)
    .workoutTrackerPgliteBridgeClient;
  const databaseUrl = optionalEnv("DATABASE_URL");
  // Never redirect an explicitly supplied PostgreSQL or PGlite transaction
  // to a different database just because an environment URL exists.
  if (
    (!bridgeClient && !databaseUrl) ||
    !is(db, (await import("drizzle-orm/neon-http")).NeonHttpDatabase)
  ) {
    return (db as TransactionalDb).transaction(callback);
  }
  if (bridgeClient) {
    const { drizzle } = await import("drizzle-orm/pglite");
    const transactionalDb = drizzle(bridgeClient, { schema }) as unknown as
      TransactionalDb;
    return transactionalDb.transaction(callback);
  }

  if (databaseUrl) {
    const [{ Pool }, { drizzle }] = await Promise.all([
      import("@neondatabase/serverless"),
      import("drizzle-orm/neon-serverless"),
    ]);
    const pool = new Pool({ connectionString: databaseUrl, max: 1 });
    try {
      const transactionalDb = drizzle(pool, { schema }) as unknown as TransactionalDb;
      return await transactionalDb.transaction(callback);
    } finally {
      await pool.end();
    }
  }

  throw new Error("A transaction-capable database connection is required.");
}

/**
 * Read all parts of one download from one PostgreSQL snapshot. Set both
 * properties before the first data read. Leases and receipts use the outer db.
 */
export function withConsistentRead<T>(
  db: Db,
  read: (tx: Db) => Promise<T>,
): Promise<T> {
  return withDbTransaction(db, async (tx) => {
    await tx.execute(sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY`);
    return read(tx);
  });
}

/**
 * Independent reads can share a round trip window on HTTP or a pool.
 * A transaction owns one client. Start each read there only after the
 * previous one resolves, and never enqueue more work on a failed client.
 */
export async function readIndependentQueries<T extends unknown[]>(
  db: Db,
  reads: { [K in keyof T]: () => PromiseLike<T[K]> },
): Promise<T> {
  if (!is(db, PgTransaction)) {
    return Promise.all(reads.map(async (read) => read())) as Promise<T>;
  }
  const values: unknown[] = [];
  for (const read of reads) values.push(await read());
  return values as T;
}
