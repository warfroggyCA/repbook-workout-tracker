/** Deterministic selection over explicit cable-stack positions. */

import { MAX_STORED_LOAD } from "@/lib/units";

export type CableGeometryStatus = "known" | "partial" | "unknown";
export type CableStackTopology =
  | "shared_selection"
  | "independent_per_stack";

export type CableStackSchedule = {
  /** Shared schedules use 0; independent schedules use 1..stackCount. */
  stackOrdinal: number;
  steps: CableStackStep[];
};

export type CableStackStep = {
  stepIndex: number;
  displayedLoad: number;
  positionLabel: string | null;
};

export type CableLoadConfig = {
  geometryStatus: CableGeometryStatus;
  stackCount: number | null;
  topology: CableStackTopology | null;
  unit: "lb" | "kg" | null;
  schedules: CableStackSchedule[] | null;
  ratio:
    | { status: "unknown" }
    | { status: "known"; numerator: number; denominator: number };
};

export type CableStackSelection = {
  stackOrdinal: number;
  enteredTarget: number;
  exact: CableStackStep | null;
  nearestBelow: CableStackStep | null;
  nearestAbove: CableStackStep | null;
};

export type CableLoadSelectionResult =
  | {
      status: "unavailable";
      reason:
        | "geometry_unknown"
        | "stack_count_unknown"
        | "topology_unknown"
        | "unit_unknown"
        | "stack_steps_unknown"
        | "invalid_configuration"
        | "invalid_target"
        | "search_limit_exceeded";
    }
  | {
      status: "available";
      unit: "lb" | "kg";
      topology: CableStackTopology;
      selections: CableStackSelection[];
      ratio: CableLoadConfig["ratio"];
      nominalHandleResistance: number[] | null;
    };

export type CombinedCableSetup = {
  displayedTotal: number;
  selections: Array<{
    stackOrdinal: number;
    step: CableStackStep;
  }>;
  nominalHandleResistanceTotal: number | null;
};

export type CombinedCableLoadSelectionResult =
  | Extract<CableLoadSelectionResult, { status: "unavailable" }>
  | {
      status: "available";
      unit: "lb" | "kg";
      enteredTarget: number;
      exact: CombinedCableSetup | null;
      nearestBelow: CombinedCableSetup | null;
      nearestAbove: CombinedCableSetup | null;
      ratio: CableLoadConfig["ratio"];
    };

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function uniqueSortedSteps(steps: CableStackStep[]): CableStackStep[] {
  const byLoad = new Map<number, CableStackStep>();
  for (const step of steps) {
    const displayedLoad = round2(step.displayedLoad);
    const candidate = { ...step, displayedLoad };
    const current = byLoad.get(displayedLoad);
    if (
      current == null ||
      candidate.stepIndex < current.stepIndex ||
      (candidate.stepIndex === current.stepIndex &&
        (candidate.positionLabel ?? "").localeCompare(current.positionLabel ?? "") < 0)
    ) {
      byLoad.set(displayedLoad, candidate);
    }
  }
  return [...byLoad.values()].sort(
    (left, right) =>
      left.displayedLoad - right.displayedLoad || left.stepIndex - right.stepIndex,
  );
}

function selectOne(
  stackOrdinal: number,
  enteredTarget: number,
  steps: CableStackStep[],
): CableStackSelection {
  return {
    stackOrdinal,
    enteredTarget,
    exact:
      steps.find((step) => Math.abs(step.displayedLoad - enteredTarget) < 1e-9) ?? null,
    nearestBelow:
      steps.filter((step) => step.displayedLoad < enteredTarget - 1e-9).at(-1) ?? null,
    nearestAbove:
      steps.find((step) => step.displayedLoad > enteredTarget + 1e-9) ?? null,
  };
}

type ValidatedSchedules =
  | Extract<CableLoadSelectionResult, { status: "unavailable" }>
  | {
      status: "available";
      topology: CableStackTopology;
      unit: "lb" | "kg";
      schedules: CableStackSchedule[];
    };

function validateSchedules(config: CableLoadConfig): ValidatedSchedules {
  const invalid = { status: "unavailable", reason: "invalid_configuration" } as const;
  if (!config || config.geometryStatus === "unknown") {
    return { status: "unavailable", reason: "geometry_unknown" };
  }
  const { stackCount, topology, unit, ratio, schedules } = config;
  if (stackCount == null) return { status: "unavailable", reason: "stack_count_unknown" };
  if (topology == null) return { status: "unavailable", reason: "topology_unknown" };
  if (unit == null) return { status: "unavailable", reason: "unit_unknown" };
  if (schedules == null) return { status: "unavailable", reason: "stack_steps_unknown" };

  // Bound cardinality before allocating or sorting anything from the snapshot.
  if (
    (config.geometryStatus !== "known" && config.geometryStatus !== "partial") ||
    (topology !== "shared_selection" && topology !== "independent_per_stack") ||
    (unit !== "lb" && unit !== "kg") ||
    !Number.isInteger(stackCount) || stackCount < 1 || stackCount > 16 ||
    !Array.isArray(schedules) ||
    schedules.length !== (topology === "shared_selection" ? 1 : stackCount)
  ) return invalid;
  if (ratio?.status === "known") {
    if (![ratio.numerator, ratio.denominator].every(
      (part) => Number.isInteger(part) && part > 0 && part <= 10_000,
    )) return invalid;
  } else if (ratio?.status !== "unknown" || "numerator" in ratio || "denominator" in ratio) {
    return invalid;
  }

  const sorted: CableStackSchedule[] = [];
  const ordinals = new Set<number>();
  let count = 0;
  for (const schedule of schedules) {
    if (!schedule || !Array.isArray(schedule.steps)) return invalid;
    const { stackOrdinal, steps } = schedule;
    count += steps.length;
    if (!Number.isInteger(stackOrdinal) || ordinals.has(stackOrdinal) ||
        (topology === "shared_selection" ? stackOrdinal !== 0 : stackOrdinal < 1 || stackOrdinal > stackCount) ||
        !steps.length || count > 1_000) return invalid;
    ordinals.add(stackOrdinal);
    const indices = new Set<number>();
    for (const step of steps) {
      if (!step || !Number.isInteger(step.stepIndex) || step.stepIndex < 0 ||
          step.stepIndex > 500 || indices.has(step.stepIndex) ||
          !Number.isFinite(step.displayedLoad) || step.displayedLoad < 0 ||
          step.displayedLoad > MAX_STORED_LOAD || round2(step.displayedLoad) !== step.displayedLoad ||
          (step.positionLabel !== null && (typeof step.positionLabel !== "string" ||
            step.positionLabel.length > 80 || !step.positionLabel.trim()))) return invalid;
      indices.add(step.stepIndex);
    }
    sorted.push({ stackOrdinal, steps: uniqueSortedSteps(steps) });
  }
  sorted.sort((left, right) => left.stackOrdinal - right.stackOrdinal);
  return { status: "available", unit, topology, schedules: sorted };
}

/**
 * Shared topology accepts one target. Independent topology requires one target
 * per stack, retaining both selections instead of collapsing them to a sum.
 */
export function selectCableLoad(
  enteredTarget: number | readonly number[],
  config: CableLoadConfig,
): CableLoadSelectionResult {
  const checked = validateSchedules(config);
  if (checked.status === "unavailable") return checked;
  const { schedules } = checked;
  const targets = typeof enteredTarget === "number" ? [enteredTarget] : enteredTarget;
  if (!Array.isArray(targets) || targets.length !== schedules.length) {
    return { status: "unavailable", reason: "invalid_configuration" };
  }
  for (const target of targets) {
    if (!Number.isFinite(target) || target < 0) {
      return { status: "unavailable", reason: "invalid_target" };
    }
  }
  const selections = schedules.map((schedule, index) =>
    selectOne(schedule.stackOrdinal, targets[index], schedule.steps),
  );
  const nominalHandleResistance =
    config.ratio.status === "known" &&
    selections.every((selection) => selection.exact != null)
      ? selections.map((selection) =>
          round2(
            selection.exact!.displayedLoad *
              (config.ratio.status === "known"
                ? config.ratio.numerator / config.ratio.denominator
                : 1),
          ),
        )
      : null;

  return {
    status: "available",
    unit: checked.unit,
    topology: checked.topology,
    selections,
    ratio: config.ratio,
    nominalHandleResistance,
  };
}

export type CableEntryOption = {
  load: number;
  selections: CombinedCableSetup["selections"];
};

// A shared selection has one schedule. Independent per-stack entry requires
// the same displayed value to exist on every schedule, even for irregular pins.
function commonPins(schedules: CableStackSchedule[]): CableEntryOption[] {
  const indexed = schedules.map(({ stackOrdinal, steps }) => ({
    stackOrdinal,
    byLoad: new Map(steps.map((step) => [step.displayedLoad, step])),
  }));
  const options: CableEntryOption[] = [];
  for (const load of indexed[0].byLoad.keys()) {
    const selections: CableEntryOption["selections"] = [];
    for (const { stackOrdinal, byLoad } of indexed) {
      const step = byLoad.get(load);
      if (!step) break;
      selections.push({ stackOrdinal, step });
    }
    if (selections.length === schedules.length) options.push({ load, selections });
  }
  return options;
}

// Limit both the retained sums and the work spent on duplicate totals.
// An incomplete search cannot prove even the nearest available weight.
const MAX_CABLE_SUM_ENTRIES = 20_000;
export const MAX_CABLE_SUM_ATTEMPTS = 100_000;

function combinedOptions(schedules: CableStackSchedule[]): CableEntryOption[] | null {
  type Pins = CombinedCableSetup["selections"];
  let combinations = new Map<number, Pins>([[0, []]]);
  let attempts = 0;
  for (const { stackOrdinal, steps } of schedules) {
    attempts += combinations.size * steps.length;
    if (attempts > MAX_CABLE_SUM_ATTEMPTS) return null;
    // Each pin index is unique within its stack. Walking prefixes then pins
    // in the existing pin-key order makes the first path to a sum its winner.
    const pins = steps.map((step) => ({
      step,
      key: `${step.stepIndex}:${step.positionLabel ?? ""}`,
    })).sort((left, right) => left.key.localeCompare(right.key));
    const next = new Map<number, Pins>();
    for (const [sum, prefix] of combinations) {
      for (const { step } of pins) {
        const load = round2(sum + step.displayedLoad);
        if (next.has(load)) continue;
        if (next.size >= MAX_CABLE_SUM_ENTRIES) return null;
        next.set(load, [...prefix, { stackOrdinal, step }]);
      }
    }
    combinations = next;
  }

  // Prefer equal pins only after all stacks are represented. Doing this to
  // subtotals would change the fallback when a later stack cannot match.
  for (const { load, selections } of commonPins(schedules)) {
    const total = round2(load * schedules.length);
    if (combinations.has(total)) combinations.set(total, selections);
  }
  return Array.from(combinations, ([load, selections]) => ({ load, selections }))
    .sort((left, right) => left.load - right.load);
}

/** Exact entry choices in the machine's displayed unit. No ratio conversion. */
export function cableEntryOptions(
  config: CableLoadConfig,
  meaning: "displayed_stack" | "per_stack" | "combined_stacks",
): CableEntryOption[] {
  if (config?.geometryStatus !== "known") return [];
  const checked = validateSchedules(config);
  if (checked.status !== "available") return [];
  if (checked.topology === "shared_selection") {
    return meaning === "displayed_stack" ? commonPins(checked.schedules) : [];
  }
  if (meaning === "per_stack") return commonPins(checked.schedules);
  return meaning === "combined_stacks" ? combinedOptions(checked.schedules) ?? [] : [];
}

/** Solves a single combined target while retaining every selected pin. */
export function selectCombinedIndependentCableLoad(
  enteredTarget: number,
  config: CableLoadConfig,
): CombinedCableLoadSelectionResult {
  if (config?.topology !== "independent_per_stack") {
    return { status: "unavailable", reason: "invalid_configuration" };
  }
  const checked = validateSchedules(config);
  if (checked.status === "unavailable") return checked;
  if (!Number.isFinite(enteredTarget) || enteredTarget < 0) {
    return { status: "unavailable", reason: "invalid_target" };
  }
  const options = combinedOptions(checked.schedules);
  if (options == null) return { status: "unavailable", reason: "search_limit_exceeded" };
  function setup(option?: CableEntryOption): CombinedCableSetup | null {
    if (!option) return null;
    return {
      displayedTotal: option.load,
      selections: option.selections,
      nominalHandleResistanceTotal: config.ratio.status === "known"
        ? round2(option.load * config.ratio.numerator / config.ratio.denominator)
        : null,
    };
  }
  return {
    status: "available",
    unit: checked.unit,
    enteredTarget: round2(enteredTarget),
    exact: setup(options.find(({ load }) => Math.abs(load - enteredTarget) < 1e-9)),
    nearestBelow: setup(options.filter(({ load }) => load < enteredTarget - 1e-9).at(-1)),
    nearestAbove: setup(options.find(({ load }) => load > enteredTarget + 1e-9)),
    ratio: config.ratio,
  };
}
