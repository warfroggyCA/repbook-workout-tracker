import { formatNonLoadQuantity, type CountingBasis } from "@/lib/training-report";

export type HistorySetMeasurement = {
  metricType: string;
  weight: number | null;
  weightUnit: string | null;
  reps: number | null;
  distanceKm?: number | null;
  durationSeconds?: number | null;
};

/** Display only the measured fields. Never substitute a target or preferred unit. */
export function formatHistorySetMeasurement(
  set: HistorySetMeasurement,
  {
    countingBasis = "unknown",
    loadSemantics = null,
    compact = false,
  }: {
    countingBasis?: CountingBasis;
    loadSemantics?: string | null;
    compact?: boolean;
  } = {},
) {
  const parts: string[] = [];
  const load = set.weight == null
    ? null
    : `${set.weight} ${set.weightUnit ?? "(unit unknown)"}`;
  if (set.distanceKm != null) parts.push(`${set.distanceKm} km`);
  if (set.metricType === "weight_duration_per_side") {
    parts.push(load ?? "Load unknown", set.durationSeconds == null
      ? "Time per side unknown"
      : `${set.durationSeconds} sec/side (both sides)`);
  } else if (set.durationSeconds != null) {
    parts.push(set.metricType === "duration" && Number.isFinite(set.durationSeconds) && set.durationSeconds >= 0
      ? formatNonLoadQuantity({ measurementKind: "duration", value: set.durationSeconds, countingBasis })
      : `${set.durationSeconds} sec`);
  }
  const reps = set.reps;
  const count = reps == null
    ? null
    : !Number.isInteger(reps) || reps < 0
      ? "Repetition count unknown"
      : formatNonLoadQuantity({
          measurementKind: load == null && loadSemantics === "bodyweight"
            ? "bodyweight_repetitions"
            : "repetitions",
          value: reps,
          countingBasis,
        });
  if (set.metricType === "assisted_reps") {
    parts.push(load == null ? "Assistance unknown" : `Assistance: ${load}`);
    if (count != null) parts.push(count.replace("(counting basis unknown)", "(repetition counting basis unknown)"));
  } else if (load != null && set.metricType !== "weight_duration_per_side") {
    if (count == null) parts.push(load);
    else if (compact && countingBasis === "not_applicable") parts.push(`${load} × ${reps}`);
    else parts.push(`${load} × ${count.replace("(counting basis unknown)", "(repetition counting basis unknown)")}`);
  } else if (count != null) {
    parts.push(count);
  }
  return parts.join(" · ") || (set.metricType === "activity" ? "Completed" : "Measurement unavailable");
}

/** The aggregate reader returns the original load next to a separate score. */
export function formatHistoryComparison(performance: {
  setMetric?: string;
  weight: number | null;
  weightUnit?: string | null;
  reps: number;
}, legacyReportUnit: string) {
  return formatHistorySetMeasurement({
    ...performance,
    metricType: performance.setMetric ?? (performance.weight == null ? "reps" : "weight_reps"),
    // Older callers supply an already-normalized figure, not a recorded unit.
    weightUnit: performance.weightUnit === undefined ? legacyReportUnit : performance.weightUnit,
  }, { countingBasis: "not_applicable", compact: true });
}
