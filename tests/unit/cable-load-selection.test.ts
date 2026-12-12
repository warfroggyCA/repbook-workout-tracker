import { describe, expect, it } from "vitest";
import {
  cableEntryOptions,
  selectCombinedIndependentCableLoad,
  selectCableLoad,
  type CableLoadConfig,
} from "@/engine/cable-load-selection";

const irregularShared: CableLoadConfig = {
  geometryStatus: "known",
  stackCount: 1,
  topology: "shared_selection",
  unit: "lb",
  schedules: [{ stackOrdinal: 0, steps: [10, 15, 22.5, 30, 42.5].map((displayedLoad, stepIndex) => ({
    stepIndex,
    displayedLoad,
    positionLabel: `Pin ${stepIndex + 1}`,
  })) }],
  ratio: { status: "unknown" },
};

describe("selectCableLoad", () => {
  it("offers only real shared positions in the displayed unit for a shared selector", () => {
    const shared: CableLoadConfig = {
      ...irregularShared,
      stackCount: 2,
      unit: "kg",
      ratio: { status: "known", numerator: 1, denominator: 2 },
    };
    const options = cableEntryOptions(shared, "displayed_stack");
    expect(options.map(({ load }) => load)).toEqual([10, 15, 22.5, 30, 42.5]);
    expect(options[2].selections).toEqual([{
      stackOrdinal: 0, step: { displayedLoad: 22.5, stepIndex: 2, positionLabel: "Pin 3" },
    }]);
    expect(cableEntryOptions(shared, "combined_stacks")).toEqual([]);
    expect(cableEntryOptions(shared, "per_stack")).toEqual([]);
  });

  it("uses explicit irregular steps for exact and nearest pin guidance", () => {
    expect(selectCableLoad(22.5, irregularShared)).toMatchObject({
      status: "available",
      selections: [{
        exact: { displayedLoad: 22.5, positionLabel: "Pin 3" },
        nearestBelow: { displayedLoad: 15, positionLabel: "Pin 2" },
        nearestAbove: { displayedLoad: 30, positionLabel: "Pin 4" },
      }],
    });
    expect(selectCableLoad(25, irregularShared)).toMatchObject({
      status: "available",
      selections: [{
        exact: null,
        nearestBelow: { displayedLoad: 22.5 },
        nearestAbove: { displayedLoad: 30 },
      }],
    });
  });

  it("does not manufacture an equivalent resistance when ratio is unknown", () => {
    expect(selectCableLoad(30, irregularShared)).toMatchObject({
      status: "available",
      ratio: { status: "unknown" },
      nominalHandleResistance: null,
    });
  });

  it("applies a known rational movement ratio without replacing displayed selection", () => {
    const result = selectCableLoad(30, {
      ...irregularShared,
      ratio: { status: "known", numerator: 1, denominator: 2 },
    });
    expect(result).toMatchObject({
      status: "available",
      selections: [{ enteredTarget: 30, exact: { displayedLoad: 30 } }],
      ratio: { status: "known", numerator: 1, denominator: 2 },
      nominalHandleResistance: [15],
    });
  });

  it("retains both selections for independent dual stacks", () => {
    const result = selectCableLoad([20, 25], {
      geometryStatus: "known",
      stackCount: 2,
      topology: "independent_per_stack",
      unit: "kg",
      schedules: [
        { stackOrdinal: 2, steps: [5, 15, 25, 35].map((displayedLoad, stepIndex) => ({ stepIndex, displayedLoad, positionLabel: null })) },
        { stackOrdinal: 1, steps: [10, 20, 30].map((displayedLoad, stepIndex) => ({ stepIndex, displayedLoad, positionLabel: null })) },
      ],
      ratio: { status: "known", numerator: 1, denominator: 1 },
    });
    expect(result).toMatchObject({
      status: "available",
      selections: [
        { stackOrdinal: 1, enteredTarget: 20, exact: { displayedLoad: 20 } },
        { stackOrdinal: 2, enteredTarget: 25, exact: { displayedLoad: 25 } },
      ],
      nominalHandleResistance: [20, 25],
    });
  });

  it("allows known stack guidance when only the ratio is unknown", () => {
    expect(
      selectCableLoad(15, { ...irregularShared, geometryStatus: "partial" }),
    ).toMatchObject({
      status: "available",
      selections: [{ exact: { displayedLoad: 15 } }],
      nominalHandleResistance: null,
    });
  });

  it("refuses unknown geometry or missing steps", () => {
    expect(
      selectCableLoad(20, { ...irregularShared, geometryStatus: "unknown" }),
    ).toEqual({ status: "unavailable", reason: "geometry_unknown" });
    expect(
      selectCableLoad(20, { ...irregularShared, schedules: null }),
    ).toEqual({ status: "unavailable", reason: "stack_steps_unknown" });
  });

  it("rejects ambiguous topology, target counts, and invalid ratios", () => {
    expect(selectCableLoad([20, 20], irregularShared)).toEqual({
      status: "unavailable",
      reason: "invalid_configuration",
    });
    expect(
      selectCableLoad([20], {
        ...irregularShared,
        stackCount: 2,
        topology: "independent_per_stack",
        schedules: [
          { stackOrdinal: 1, steps: [10, 20].map((displayedLoad, stepIndex) => ({ stepIndex, displayedLoad, positionLabel: null })) },
          { stackOrdinal: 2, steps: [10, 20].map((displayedLoad, stepIndex) => ({ stepIndex, displayedLoad, positionLabel: null })) },
        ],
      }),
    ).toEqual({ status: "unavailable", reason: "invalid_configuration" });
    expect(
      selectCableLoad(20, {
        ...irregularShared,
        ratio: { status: "known", numerator: 1, denominator: 0 },
      }),
    ).toEqual({ status: "unavailable", reason: "invalid_configuration" });
  });

  it("normalizes duplicate and unsorted steps deterministically", () => {
    const forward = selectCableLoad(17, {
      ...irregularShared,
      schedules: [{ stackOrdinal: 0, steps: [
        { stepIndex: 0, displayedLoad: 30, positionLabel: "Pin 0" },
        { stepIndex: 1, displayedLoad: 20, positionLabel: "Pin 1" },
        { stepIndex: 2, displayedLoad: 10, positionLabel: "Pin 2" },
        { stepIndex: 3, displayedLoad: 20, positionLabel: "Pin 3" },
      ] }],
    });
    const reverse = selectCableLoad(17, {
      ...irregularShared,
      schedules: [{ stackOrdinal: 0, steps: [
        { stepIndex: 2, displayedLoad: 10, positionLabel: "Pin 2" },
        { stepIndex: 0, displayedLoad: 30, positionLabel: "Pin 0" },
        { stepIndex: 3, displayedLoad: 20, positionLabel: "Pin 3" },
        { stepIndex: 1, displayedLoad: 20, positionLabel: "Pin 1" },
      ] }],
    });
    expect(reverse).toEqual(forward);
    expect(forward).toMatchObject({
      selections: [
        {
          nearestBelow: { displayedLoad: 10 },
          nearestAbove: { displayedLoad: 20, stepIndex: 1 },
        },
      ],
    });
  });
});

describe("selectCombinedIndependentCableLoad", () => {
  const independent: CableLoadConfig = {
    geometryStatus: "known",
    stackCount: 2,
    topology: "independent_per_stack",
    unit: "lb",
    schedules: [
      { stackOrdinal: 1, steps: [10, 20, 30].map((displayedLoad, stepIndex) => ({ stepIndex, displayedLoad, positionLabel: `L${stepIndex}` })) },
      { stackOrdinal: 2, steps: [15, 25, 35].map((displayedLoad, stepIndex) => ({ stepIndex, displayedLoad, positionLabel: `R${stepIndex}` })) },
    ],
    ratio: { status: "known", numerator: 1, denominator: 2 },
  };

  function towers(...loads: number[][]): CableLoadConfig {
    return {
      ...independent,
      stackCount: loads.length,
      schedules: loads.map((values, index) => ({
        stackOrdinal: index + 1,
        steps: values.map((displayedLoad, stepIndex) => ({
          displayedLoad,
          stepIndex,
          positionLabel: `Stack ${index + 1} pin ${stepIndex}`,
        })),
      })),
    };
  }

  it("intersects irregular per-stack values and retains the original pin identities", () => {
    const config = towers([25, 10, 40, 25], [40, 25, 50], [10, 25, 40]);
    config.schedules!.reverse();
    const options = cableEntryOptions(config, "per_stack");
    expect(options.map(({ load }) => load)).toEqual([25, 40]);
    expect(options[0].selections).toEqual([
      { stackOrdinal: 1, step: { stepIndex: 0, displayedLoad: 25, positionLabel: "Stack 1 pin 0" } },
      { stackOrdinal: 2, step: { stepIndex: 1, displayedLoad: 25, positionLabel: "Stack 2 pin 1" } },
      { stackOrdinal: 3, step: { stepIndex: 1, displayedLoad: 25, positionLabel: "Stack 3 pin 1" } },
    ]);
    expect(cableEntryOptions(config, "displayed_stack")).toEqual([]);
    expect(cableEntryOptions(independent, "per_stack")).toEqual([]);
  });

  it("agrees with exact guidance on every reachable combined load and skips holes", () => {
    const config = towers([10, 20, 30], [10, 20, 30]);
    const options = cableEntryOptions(config, "combined_stacks");
    expect(options.map(({ load }) => load)).toEqual([20, 30, 40, 50, 60]);
    expect(options[2].selections.map(({ step }) => step.displayedLoad)).toEqual([20, 20]);
    for (const { load, selections } of options) {
      expect(selectCombinedIndependentCableLoad(load, config)).toMatchObject({
        status: "available", exact: { displayedTotal: load, selections },
      });
    }
    const irregular = towers([0, 1.01], [0.1, 0.2], [0.2]);
    expect(cableEntryOptions(irregular, "combined_stacks").map(({ load }) => load))
      .toEqual([0.3, 0.4, 1.31, 1.41]);
  });

  it("preserves the existing pin-key order when equal displayed values are impossible", () => {
    const config = towers([10, 20], [15, 25]);
    config.schedules![0].steps[0].stepIndex = 2;
    config.schedules![0].steps[1].stepIndex = 10;
    const options = cableEntryOptions(config, "combined_stacks");
    expect(options[1]).toMatchObject({
      load: 35, selections: [{ step: { stepIndex: 10 } }, { step: { stepIndex: 0 } }],
    });
    config.schedules!.reverse().forEach(({ steps }) => steps.reverse());
    expect(cableEntryOptions(config, "combined_stacks")).toEqual(options);
  });

  it("withholds live options on incomplete or invalid geometry, including conflicting pins", () => {
    const conflicting = towers([10, 20], [10, 20]);
    conflicting.schedules![0].steps[1].stepIndex = 0;
    const malformed: CableLoadConfig[] = [
      conflicting, towers([10.001], [10.001]), towers([10], []),
      { ...independent, geometryStatus: "partial" },
      { ...independent, geometryStatus: "unknown" },
      { ...independent, unit: null },
      { ...independent, schedules: null },
      { ...independent, ratio: { status: "known", numerator: 1, denominator: 0 } },
    ];
    for (const config of malformed) {
      expect(cableEntryOptions(config, "per_stack")).toEqual([]);
      expect(cableEntryOptions(config, "combined_stacks")).toEqual([]);
    }
    expect(selectCombinedIndependentCableLoad(30, conflicting)).toEqual({
      status: "unavailable", reason: "invalid_configuration",
    });
  });

  it("guards impossible stack and step counts before expanding the input", () => {
    const enormous = { ...independent, stackCount: Number.MAX_SAFE_INTEGER };
    const tooManySteps = towers([10], [10]);
    tooManySteps.schedules![1].steps.length = 1_000_000;
    for (const config of [enormous, tooManySteps]) {
      expect(selectCombinedIndependentCableLoad(30, config)).toEqual({
        status: "unavailable", reason: "invalid_configuration",
      });
      expect(selectCableLoad([10, 20], config)).toMatchObject({ status: "unavailable" });
      expect(cableEntryOptions(config, "combined_stacks")).toEqual([]);
    }
  });

  it("never offers partial guidance after exceeding either the sum or the work budget", () => {
    // Distinct, rapidly growing totals. The other case has few distinct
    // totals but would need over 250,000 combinations of recorded pins.
    const distinct = towers(...Array.from({ length: 16 }, (_, i) => [0, 2 ** i]));
    const steps = Array.from({ length: 500 }, (_, i) => i);
    const dense = towers(steps, steps);
    for (const config of [distinct, dense]) {
      expect(selectCombinedIndependentCableLoad(0, config)).toEqual({
        status: "unavailable", reason: "search_limit_exceeded",
      });
      expect(cableEntryOptions(config, "combined_stacks")).toEqual([]);
      expect(cableEntryOptions(config, "per_stack")[0].load).toBe(0);
    }
  });

  it.each([
    [100, "exact"],
    [99, "nearestAbove"],
    [101, "nearestBelow"],
  ] as const)("prefers 50 + 50 for target %i lb when 100 lb is %s", (target, field) => {
    const result = selectCombinedIndependentCableLoad(target, {
      ...towers([25, 50, 75], [25, 50, 75]),
      ratio: { status: "unknown" },
    });
    expect(result).toMatchObject({
      status: "available",
      enteredTarget: target,
      unit: "lb",
      [field]: {
        displayedTotal: 100,
        selections: [
          { stackOrdinal: 1, step: { displayedLoad: 50, stepIndex: 1, positionLabel: "Stack 1 pin 1" } },
          { stackOrdinal: 2, step: { displayedLoad: 50, stepIndex: 1, positionLabel: "Stack 2 pin 1" } },
        ],
        nominalHandleResistanceTotal: null,
      },
    });
    if (target !== 100) expect(result).toMatchObject({ exact: null });
  });

  it("uses the recorded pins for an equal split across irregular schedules", () => {
    const result = selectCombinedIndependentCableLoad(67.5, {
      ...towers([15, 22.5, 30], [15, 30, 22.5, 22.5], [22.5]),
      unit: "kg",
    });
    expect(result).toMatchObject({
      status: "available",
      unit: "kg",
      exact: {
        displayedTotal: 67.5,
        selections: [
          { stackOrdinal: 1, step: { displayedLoad: 22.5, stepIndex: 1 } },
          { stackOrdinal: 2, step: { displayedLoad: 22.5, stepIndex: 2 } },
          { stackOrdinal: 3, step: { displayedLoad: 22.5, stepIndex: 0 } },
        ],
        nominalHandleResistanceTotal: 33.75,
      },
    });
  });

  it("never rounds the split to pins whose sum would change the total", () => {
    const config = towers([50, 50.01], [50, 50.01]);
    expect(selectCombinedIndependentCableLoad(100.01, config)).toMatchObject({
      exact: {
        displayedTotal: 100.01,
        selections: [{ step: { displayedLoad: 50 } }, { step: { displayedLoad: 50.01 } }],
      },
    });
  });

  it("keeps the original tie-break when only a subtotal can split evenly", () => {
    const config = towers([10, 20, 30], [10, 20, 30], [30]);
    expect(selectCombinedIndependentCableLoad(70, config)).toMatchObject({
      exact: {
        displayedTotal: 70,
        selections: [
          { step: { displayedLoad: 10 } },
          { step: { displayedLoad: 30 } },
          { step: { displayedLoad: 30 } },
        ],
      },
    });
  });

  it("solves the entered value as one combined total and retains both pins", () => {
    expect(selectCombinedIndependentCableLoad(45, independent)).toMatchObject({
      status: "available",
      exact: {
        displayedTotal: 45,
        selections: [
          { stackOrdinal: 1, step: { displayedLoad: 10, positionLabel: "L0" } },
          { stackOrdinal: 2, step: { displayedLoad: 35, positionLabel: "R2" } },
        ],
        nominalHandleResistanceTotal: 22.5,
      },
    });
  });

  it("shows both neighbouring combined setups without treating the target as per-stack", () => {
    expect(selectCombinedIndependentCableLoad(42, independent)).toMatchObject({
      status: "available",
      exact: null,
      nearestBelow: { displayedTotal: 35 },
      nearestAbove: { displayedTotal: 45 },
    });
  });

  it("does not invent nominal resistance when the ratio is unknown", () => {
    expect(selectCombinedIndependentCableLoad(45, {
      ...independent,
      ratio: { status: "unknown" },
    })).toMatchObject({
      status: "available",
      exact: { displayedTotal: 45, nominalHandleResistanceTotal: null },
    });
  });

  it("refuses shared topology and malformed independent geometry", () => {
    expect(selectCombinedIndependentCableLoad(30, irregularShared)).toEqual({
      status: "unavailable",
      reason: "invalid_configuration",
    });
    expect(selectCombinedIndependentCableLoad(30, {
      ...independent,
      schedules: independent.schedules?.slice(0, 1) ?? null,
    })).toEqual({ status: "unavailable", reason: "invalid_configuration" });
  });
});
