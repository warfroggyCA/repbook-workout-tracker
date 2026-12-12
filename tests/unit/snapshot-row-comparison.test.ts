import { describe, expect, it } from "vitest";
import { compareRestoreRows } from "@/services/snapshot-restore";

describe("restore confirmation counts", () => {
  for (const [table, keys] of Object.entries({
    plate_loaded_machine_compatible_plates: ["machine_profile_id", "plate_inventory_id"],
    cable_attachment_compatibilities: ["cable_profile_id", "attachment_profile_id"],
    progression_job_input_sessions: ["job_id", "source_slot_lineage_id", "session_id"],
    completed_sets: ["id"],
  })) {
    it(`uses every key of ${table} and fails closed on ambiguous rows`, () => {
      const row = Object.fromEntries(keys.map(key => [key, crypto.randomUUID()]));
      for (const key of keys) {
        const another = { ...row, [key]: crypto.randomUUID() };
        expect(compareRestoreRows(table, [another, row], [row])).toEqual({
          added: 0, updated: 0, removed: 1, unchanged: 1,
        });
        expect(compareRestoreRows(table, [row], [another])).toEqual({
          added: 1, updated: 0, removed: 1, unchanged: 0,
        });
        expect(compareRestoreRows(table, [row, another], [another, row]).unchanged).toBe(2);
        expect(() => compareRestoreRows(table, [], [{ ...row, [key]: null }])).toThrow(/missing/);
      }
      expect(() => compareRestoreRows(table, [row, row], [])).toThrow(/duplicate/);
      expect(() => compareRestoreRows(table, [], [row, row])).toThrow(/duplicate/);
      expect(compareRestoreRows(table, [row], [], true).removed).toBe(0);
    });
  }
});
