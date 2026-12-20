import { beforeEach, describe, expect, it, vi } from "vitest";

const programMocks = vi.hoisted(() => ({
  getActiveProgramVersion: vi.fn(),
  getTemplatesWithSlots: vi.fn(),
}));

vi.mock("@/services/program", () => programMocks);

import { getActiveProgramPresentation } from "@/services/program-presentation";

function template(lineageId: string, groupId: string | null, orderIdx: number) {
  return {
    template: {
      id: `template-${lineageId}`,
      lineageId,
      name: `Day ${orderIdx + 1}`,
      notes: null,
      warmupNotes: null,
      orderIdx,
    },
    slots: [
      {
        slot: {
          id: `slot-${lineageId}`,
          orderIdx: 0,
          supersetGroupId: groupId,
          restSec: 90,
          notes: null,
          warmupNotes: null,
          warmupSets: [],
        },
        exercise: {
          id: `exercise-${lineageId}`,
          name: `Exercise ${orderIdx + 1}`,
          family: null,
          movementPattern: "squat",
        },
        prescription: null,
      },
    ],
  };
}

describe("saved Program presentation loader", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    programMocks.getActiveProgramVersion.mockResolvedValue({
      program: { id: "program", name: "Program" },
      version: { id: "version", versionNo: 1 },
    });
  });

  it("loads every referenced superset in one bounded batch", async () => {
    programMocks.getTemplatesWithSlots.mockResolvedValue([
      template("day-1", "group-1", 0),
      template("day-2", "group-1", 1),
      template("day-3", "group-2", 2),
    ]);
    const findMany = vi.fn().mockResolvedValue([
      { id: "group-1", name: "Pair 1", restAfterRoundSec: 90 },
      { id: "group-2", name: "Pair 2", restAfterRoundSec: 75 },
    ]);
    const db = { query: { supersetGroups: { findMany } } };

    const result = await getActiveProgramPresentation(db as never, "owner");

    expect(findMany).toHaveBeenCalledTimes(1);
    expect(result?.days).toHaveLength(3);
    expect(result?.days.map((day) => day.slots[0].superset?.id)).toEqual([
      "group-1",
      "group-1",
      "group-2",
    ]);
  });

  it("keeps work-set cue positions and hides cues beyond the active targets", async () => {
    const day = template("cues", null, 0);
    Object.assign(day.slots[0], { prescription: { sets: 2 } });
    Object.assign(day.slots[0].slot, { setNotes: [null, "RIR 3", "Older cue"] });
    programMocks.getTemplatesWithSlots.mockResolvedValue([day]);
    const db = { query: { supersetGroups: { findMany: vi.fn() } } };
    const result = await getActiveProgramPresentation(db as never, "owner");
    expect(result?.days[0].slots[0].setNotes).toEqual([null, "RIR 3"]);
  });

  it("carries the exact exercise muscle roles without family or name inference", async () => {
    const day = template("mapped", null, 0);
    Object.assign(day.slots[0].exercise, {
      primaryMuscles: ["chest"],
      secondaryMuscles: ["triceps"],
      catalogReviewed: true,
    });
    programMocks.getTemplatesWithSlots.mockResolvedValue([day]);
    const db = { query: { supersetGroups: { findMany: vi.fn() } } };
    const result = await getActiveProgramPresentation(db as never, "owner");
    expect(result?.days[0].slots[0].exercise.muscleMapping).toEqual({
      primary: ["chest"],
      supporting: ["triceps"],
      catalogReviewed: true,
    });
    expect(programMocks.getActiveProgramVersion).toHaveBeenCalledWith(
      db,
      "owner",
    );
  });

  it("projects reviewed roles and provenance while preserving stored catalog fields", async () => {
    const day = template("reviewed", null, 0);
    const coverageReview = {
      version: "coverage-v2",
      source: "https://example.org/reference",
      note: "Synthetic reviewed classification",
    };
    Object.assign(day.slots[0].exercise, {
      primaryMuscles: ["shoulders"],
      secondaryMuscles: [],
      catalogReviewed: true,
      coverageMapping: {
        primary: ["sidedelts"],
        supporting: ["uppertraps"],
        coverageReview,
      },
    });
    const before = structuredClone(day);
    programMocks.getTemplatesWithSlots.mockResolvedValue([day]);
    const db = { query: { supersetGroups: { findMany: vi.fn() } } };
    const result = await getActiveProgramPresentation(db as never, "owner");
    expect(result?.days[0].slots[0].exercise.muscleMapping).toEqual({
      primary: ["sidedelts"],
      supporting: ["uppertraps"],
      catalogReviewed: true,
      coverageReview,
    });
    expect(day).toEqual(before);
  });

  it("does not issue an empty superset query", async () => {
    programMocks.getTemplatesWithSlots.mockResolvedValue([
      template("day-1", null, 0),
    ]);
    const findMany = vi.fn();
    const db = { query: { supersetGroups: { findMany } } };

    const result = await getActiveProgramPresentation(db as never, "owner");

    expect(findMany).not.toHaveBeenCalled();
    expect(result?.days[0].slots[0].superset).toBeNull();
  });
});
