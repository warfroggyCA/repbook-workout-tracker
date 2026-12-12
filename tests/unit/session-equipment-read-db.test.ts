import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as comparisons from "@/services/previous-comparable-sets";
import { readSessionEquipmentGuidance } from "@/services/session-equipment-guidance";
import { mutateSessionEquipmentSelection } from "@/services/session-equipment-selection";
import { createMigratedTestDatabase, type TestDatabase } from "../helpers/database";

const owner = randomUUID();
const other = randomUUID();
const session = randomUUID();
const slot = randomUUID();
const exercise = randomUUID();
const bar = randomUUID();

async function seed({ client }: TestDatabase) {
  await client.exec(`
    INSERT INTO users (id, email) VALUES
      ('${owner}', 'equipment-reader@example.test'), ('${other}', 'another-reader@example.test');
    INSERT INTO user_profiles (user_id, unit) VALUES ('${owner}', 'lb'), ('${other}', 'lb');
    INSERT INTO exercises (id, name, movement_pattern, primary_muscles, load_type, catalog_reviewed)
      VALUES ('${exercise}', 'Equipment test press', 'horizontal_push', '["chest"]', 'barbell', true);
    INSERT INTO exercise_equipment_requirements (exercise_id, equipment_type)
      VALUES ('${exercise}', 'barbell'), ('${exercise}', 'plates');
    INSERT INTO exercise_execution_requirements
      (exercise_id, required_profile_kind, requires_known_geometry, reviewed_at)
      VALUES ('${exercise}', 'plate_loaded_implement', true, now());
    INSERT INTO workout_sessions (id, user_id, timezone, local_date, started_at, status)
      VALUES ('${session}', '${owner}', 'Etc/UTC', '2026-07-21', '2026-07-21T17:00:00Z', 'in_progress');
    INSERT INTO session_exercises (id, session_id, exercise_id, order_idx)
      VALUES ('${slot}', '${session}', '${exercise}', 0);
    INSERT INTO session_occurrences (session_id, session_exercise_id, kind, origin,
      sequence_idx, kind_ordinal, planned_exercise_id, outcome)
      VALUES ('${session}', '${slot}', 'working_set', 'planned', 0, 0, '${exercise}', 'pending');
    INSERT INTO equipment_items (id, user_id, type, label)
      VALUES ('${bar}', '${owner}', 'barbell', 'Test bar');
    INSERT INTO plate_inventory (user_id, denomination, unit, quantity) VALUES ('${owner}', 2.5, 'lb', 4);
    INSERT INTO barbell_configs (user_id, bar_type, equipment_item_id, unit, loading_kind,
      shared_plate_pool_compatible, bar_weight, collar_weight, label)
      VALUES ('${owner}', 'olympic', '${bar}', 'lb', 'olympic', true, 45, 1, 'Test bar');
  `);
}

describe("active equipment refresh across database reads", () => {
  let database: TestDatabase;
  afterEach(async () => {
    vi.restoreAllMocks();
    await database?.close();
  });

  it("rejects a setup superseded during projection and allows a fresh no-history comparison", async () => {
    database = await createMigratedTestDatabase();
    await seed(database);
    const { db } = database;
    const read = () => readSessionEquipmentGuidance(db, owner, "lb", session, 0);
    const compare = comparisons.getPreviousComparableSets;
    vi.spyOn(comparisons, "getPreviousComparableSets").mockImplementationOnce(async (...args) => {
      const selected = await mutateSessionEquipmentSelection(db, owner, {
        operation: "select", sessionExerciseId: slot, equipmentItemId: bar, attachmentItemId: null,
        expectedCurrentSnapshotId: null, clientKey: randomUUID(), provenance: "user_selected",
      });
      expect(selected.outcome).toBe("applied");
      const result = await compare(...args);
      expect(result[slot]).toMatchObject({ status: "unavailable", reason: "current_exercise_unavailable" });
      return result;
    });
    expect(await read()).toBeNull();
    const fresh = await read();
    expect(fresh).not.toHaveProperty("user");
    expect(fresh).not.toHaveProperty("analysisEvidenceRevision");
    expect(fresh?.equipmentSetups[slot].currentSnapshotId).toEqual(expect.any(String));
    expect(fresh?.previousCombinedByExercise).toEqual({});
    expect(fresh?.previousComparableByExercise[slot]).toMatchObject({
      status: "unavailable", reason: "no_comparable_history",
    });
  });

  it("checks the same owner and active session again even after comparisons finish", async () => {
    database = await createMigratedTestDatabase();
    await seed(database);
    const { db, client } = database;
    const read = () => readSessionEquipmentGuidance(db, owner, "lb", session, 0);
    const compare = comparisons.getPreviousComparableSets;
    const duringRead = (sql: string) => {
      vi.spyOn(comparisons, "getPreviousComparableSets").mockImplementationOnce(async (...args) => {
        const result = await compare(...args);
        await client.exec(sql);
        return result;
      });
      return read();
    };
    expect(await readSessionEquipmentGuidance(db, owner, "kg", session, 0)).toBeNull();
    expect(await duringRead(`UPDATE user_profiles SET unit = 'kg' WHERE user_id = '${other}'`))
      .toMatchObject({ sessionId: session, unit: "lb" });
    expect(await duringRead(`UPDATE plate_inventory SET quantity = 2 WHERE user_id = '${owner}'`)).toBeNull();
    expect(await read()).not.toBeNull();
    expect(await duringRead(`UPDATE workout_sessions SET status = 'completed',
      finished_at = '2026-07-21T18:00:00Z' WHERE id = '${session}'`)).toBeNull();
  });
});
