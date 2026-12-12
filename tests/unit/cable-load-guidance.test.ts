import { describe, expect, it } from "vitest";
import type { CableLoadConfig } from "@/engine/cable-load-selection";
import { adjacentCableWeight, buildCableEntryGuide, cableEntryHint } from "@/lib/cable-load-guidance";

const tower: CableLoadConfig = {
  geometryStatus: "known", stackCount: 2, topology: "independent_per_stack",
  unit: "lb", ratio: { status: "unknown" },
  schedules: [[25, 50, 75, 100], [50, 75, 100]].map((pins, index) => ({
    stackOrdinal: index + 1,
    steps: pins.map((displayedLoad, stepIndex) => ({ stepIndex, displayedLoad, positionLabel: null })),
  })),
};

describe("live cable weights", () => {
  it("steps through real totals without replacing manually entered values", () => {
    const guide = buildCableEntryGuide(tower, "combined_stacks", "lb")!;
    expect(guide.options.map(({ load }) => load)).toEqual([75, 100, 125, 150, 175, 200]);
    expect(cableEntryHint(guide, 150)).toBe("One option · 75 lb on each stack");
    expect(cableEntryHint(guide, 135)).toBe("Closest totals · 125 lb or 150 lb");
    expect(cableEntryHint(guide, 75)).toContain("Stack 1 · 25 lb + Stack 2 · 50 lb");
    expect(adjacentCableWeight(guide, 135, 1)).toBe(150);
    expect(adjacentCableWeight(guide, 135, -1)).toBe(125);
    expect(adjacentCableWeight(guide, 150, -1)).toBe(125);
    expect(adjacentCableWeight(guide, 150, 1)).toBe(175);
    expect(adjacentCableWeight(guide, 200, 1)).toBeNull();
    expect(adjacentCableWeight(guide, 75, -1)).toBeNull();
  });

  it("keeps the two towers in agreement, including at the first and last position", () => {
    const guide = buildCableEntryGuide(tower, "per_stack", "lb")!;
    expect(adjacentCableWeight(guide, null, 1)).toBe(50);
    expect(adjacentCableWeight(guide, null, -1)).toBeNull();
    expect(cableEntryHint(guide, null)).toBeNull();
    expect(adjacentCableWeight(guide, 80, 1)).toBe(100);
    expect(adjacentCableWeight(guide, 80, -1)).toBe(75);
    expect(cableEntryHint(guide, 25)).toBe("Closest setting · 50 lb");
    expect(cableEntryHint(guide, 50)).toBeNull();
  });

  it("uses displayed labels, the same unit and the set writer's weight range", () => {
    const guide = buildCableEntryGuide({
      ...tower, topology: "shared_selection", stackCount: 1, unit: "kg",
      ratio: { status: "known", numerator: 1, denominator: 2 },
      schedules: [{ stackOrdinal: 0, steps: [
        { stepIndex: 1, displayedLoad: 7.25, positionLabel: "First pin" },
        { stepIndex: 2, displayedLoad: 2000, positionLabel: null },
        { stepIndex: 3, displayedLoad: 2050, positionLabel: null },
      ] }],
    }, "displayed_stack", "kg")!;
    expect(guide.options.map(({ load }) => load)).toEqual([7.25, 2000]);
    expect(cableEntryHint(guide, 7.25)).toContain("7.25 kg (First pin)");
    expect(adjacentCableWeight(guide, 2000, 1)).toBeNull();
    expect(buildCableEntryGuide(tower, "per_stack", "kg")).toBeNull();
    expect(buildCableEntryGuide(tower, "displayed_stack", "lb")).toBeNull();
    expect(buildCableEntryGuide(tower, "added_plates", "lb")).toBeNull();
    expect(buildCableEntryGuide(tower, "legacy_unknown", "lb")).toBeNull();
    expect(buildCableEntryGuide(null, "combined_stacks", "lb")).toBeNull();
  });
});
