import { targetAttainmentConclusion, type TargetOutcome } from "@/lib/training-report";
import type { LoadUnit } from "@/lib/units";

export type LoadComparisonSide = {
  sessions: number;
  plannedSets: number;
  measuredSets: number;
  targetsMet: number;
  missedSets: number;
  unmeasuredSets: number;
  sources: { sessionId: string; localDate: string }[];
};

export type ReviewedLoadComparison = {
  recommendationId: string;
  exerciseName: string;
  decisionStatus: "Accepted" | "Edited";
  appliedAt: Date;
  fromLoad: number;
  toLoad: number;
  unit: LoadUnit;
  before: LoadComparisonSide;
  after: LoadComparisonSide;
  status: "ready" | "insufficient" | "incompatible" | "unavailable";
  explanation: string;
};

/** One row per original planned set, including missed and unrecorded work. */
export type LoadComparisonObservation = {
  side: "before" | "after";
  sessionId: string;
  localDate: string;
  completePlan: boolean;
  compatible: boolean;
  setup: string | null;
  outcome: TargetOutcome;
};

function summarize(rows: LoadComparisonObservation[]) {
  const sessions = new Map(rows.map((row) => [row.sessionId, row.localDate]));
  const measured = rows.filter((row) => row.completePlan && row.compatible &&
    row.setup && row.outcome !== "unknown");
  const missedSets = measured.filter((row) => row.outcome === "below").length;
  const side: LoadComparisonSide = {
    sessions: sessions.size,
    plannedSets: rows.length,
    measuredSets: measured.length,
    targetsMet: measured.length - missedSets,
    missedSets,
    unmeasuredSets: rows.length - measured.length,
    sources: Array.from(sessions, ([sessionId, localDate]) => ({ sessionId, localDate })),
  };
  const conclusion = targetAttainmentConclusion({
    planned: rows.length,
    measured: measured.length,
    evaluableSessions: new Set(measured.map((row) => row.sessionId)).size,
    denominatorComplete: rows.every((row) => row.completePlan),
  });
  return { side, conclusion };
}

export function compareReviewedLoad(
  change: Omit<ReviewedLoadComparison, "before" | "after" | "status" | "explanation">,
  rows: LoadComparisonObservation[],
): ReviewedLoadComparison {
  const before = summarize(rows.filter((row) => row.side === "before"));
  const after = summarize(rows.filter((row) => row.side === "after"));
  const evidence = { ...change, before: before.side, after: after.side };
  const setups = new Set(rows.flatMap((row) => row.setup ?? []));
  if (rows.some((row) => !row.compatible || (row.outcome !== "unknown" && !row.setup)) ||
      setups.size > 1) {
    return {
      ...evidence, status: "incompatible",
      explanation: "The exercise, targets, equipment or way of recording sets changed or could not be verified. These results cannot be compared.",
    };
  }
  if (!before.conclusion.denominatorComplete || !after.conclusion.denominatorComplete) {
    return {
      ...evidence, status: "unavailable",
      explanation: "Some planned sets could not be verified. Open the workouts to check what was recorded.",
    };
  }
  if (!before.conclusion.eligible || !after.conclusion.eligible) {
    const gate = before.conclusion;
    return {
      ...evidence, status: "insufficient",
      explanation: `Each group of up to four workouts needs ${gate.minimumEvaluableOutcomes} measurable sets across at least ${gate.minimumSessions} workouts. These must cover ${gate.minimumCoveragePercentage}% or more of the planned sets.`,
    };
  }
  return {
    ...evidence, status: "ready",
    explanation: "Each set is checked against its own weight and rep targets. These results alone cannot show what caused a difference.",
  };
}
