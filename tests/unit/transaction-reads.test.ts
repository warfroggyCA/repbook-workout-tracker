import { expect, it, vi } from "vitest";
import { readIndependentQueries, withDbTransaction } from "@/db/transaction";
import { createMigratedTestDatabase } from "../helpers/database";

it("runs independent reads together except on a single transaction client", async () => {
  const database = await createMigratedTestDatabase();
  try {
    const order: string[] = [];
    const reads = [
      async () => {
        order.push("first");
        await Promise.resolve();
        order.push("resolved");
        return 1;
      },
      async () => {
        order.push("second");
        return "two";
      },
    ] as const;
    expect(await readIndependentQueries(database.db, [...reads])).toEqual([1, "two"]);
    expect(order).toEqual(["first", "second", "resolved"]);

    order.length = 0;
    await withDbTransaction(database.db, async (tx) => {
      const values = await readIndependentQueries(tx, [...reads]);
      expect(values).toEqual([1, "two"]);
      expect(order).toEqual(["first", "resolved", "second"]);
    });

    const unused = vi.fn(async () => "never");
    await expect(withDbTransaction(database.db, (tx) =>
      readIndependentQueries(tx, [
        async () => { throw new Error("read failed"); },
        unused,
      ]),
    )).rejects.toThrow("read failed");
    expect(unused).not.toHaveBeenCalled();
  } finally {
    await database.close();
  }
});
