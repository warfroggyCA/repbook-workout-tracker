import { cableEntryOptions, type CableEntryOption, type CableLoadConfig } from "@/engine/cable-load-selection";
import type { SessionEquipmentGeometrySnapshot } from "@/lib/session-equipment-snapshot-contract";
import type { SetLoadEntryMeaning } from "@/lib/set-metric-semantics";
import type { LoadUnit } from "@/lib/units";

// Both current and historical settings come from the frozen geometry.
export function cableConfigFromSnapshot(
  geometry: Extract<SessionEquipmentGeometrySnapshot, { kind: "cable_machine" }>,
): CableLoadConfig {
  const stackIndexes = [...new Set(geometry.stackSteps.map((step) => step.stackIndex))]
    .sort((left, right) => left - right);
  return {
    geometryStatus: geometry.geometryCertainty,
    stackCount: geometry.stackCount,
    topology: geometry.topology,
    unit: geometry.displayedUnit,
    schedules: stackIndexes.map((stackOrdinal) => ({
      stackOrdinal,
      steps: geometry.stackSteps
        .filter((step) => step.stackIndex === stackOrdinal)
        .map((step) => ({
          stepIndex: step.stepIndex,
          displayedLoad: step.displayedLoad,
          positionLabel: step.positionLabel,
        })),
    })),
    ratio: geometry.ratioStatus === "known" &&
      geometry.ratioNumerator != null && geometry.ratioDenominator != null
      ? {
          status: "known",
          numerator: geometry.ratioNumerator,
          denominator: geometry.ratioDenominator,
        }
      : { status: "unknown" },
  };
}

export type CableEntryGuide = {
  meaning: "displayed_stack" | "per_stack" | "combined_stacks";
  unit: LoadUnit;
  options: CableEntryOption[];
};

// The displayed setting and the number entered must agree. Never infer a
// pin from handle resistance, a conversion rounded for display, or a name.
export function buildCableEntryGuide(
  config: CableLoadConfig | null | undefined,
  meaning: SetLoadEntryMeaning | null,
  unit: LoadUnit,
): CableEntryGuide | null {
  if (!config || config.unit !== unit ||
      (meaning !== "displayed_stack" && meaning !== "per_stack" && meaning !== "combined_stacks")) return null;
  const options = cableEntryOptions(config, meaning).filter(({ load }) => load <= 2000);
  return options.length ? { meaning, unit, options } : null;
}

// Return the adjacent setting only. A blank field can start at the first
// recorded pin. No wraparound at the end of a stack.
export function adjacentCableWeight(
  guide: CableEntryGuide,
  weight: number | null,
  direction: 1 | -1,
): number | null {
  if (weight == null) return direction > 0 ? guide.options[0]?.load ?? null : null;
  const values = guide.options;
  let left = 0;
  let right = values.length;
  while (left < right) {
    const mid = (left + right) >>> 1;
    if (values[mid].load < weight || (direction === 1 && values[mid].load === weight)) left = mid + 1;
    else right = mid;
  }
  return values[direction > 0 ? left : left - 1]?.load ?? null;
}

export function cableEntryHint(guide: CableEntryGuide, weight: number | null) {
  if (weight == null || !Number.isFinite(weight) || weight < 0) return null;
  const { unit, meaning } = guide;
  const option = guide.options.find(({ load }) => load === weight);
  if (!option) {
    const neighbours = [adjacentCableWeight(guide, weight, -1), adjacentCableWeight(guide, weight, 1)]
      .filter((value) => value != null).map((value) => `${value} ${unit}`);
    const label = meaning === "combined_stacks" ? "total" : "setting";
    return `Closest ${label}${neighbours.length > 1 ? "s" : ""} · ${neighbours.join(" or ")}`;
  }
  const pins = option.selections;
  if (pins.every(({ step }) => !step.positionLabel)) {
    if (meaning !== "combined_stacks") return null;
    if (pins.length > 1 && pins.every(({ step }) => step.displayedLoad === pins[0].step.displayedLoad)) {
      return `One option · ${pins[0].step.displayedLoad} ${unit} on each stack`;
    }
  }
  const settings = pins.map(({ stackOrdinal, step }) => {
    const label = stackOrdinal === 0 ? "Stack" : `Stack ${stackOrdinal}`;
    const pin = step.positionLabel ? ` (${step.positionLabel})` : "";
    return `${label} · ${step.displayedLoad} ${unit}${pin}`;
  });
  return `One option · ${settings.join(" + ")}`;
}
