import { describe, expect, it } from "vitest";
import { compareReviewedLoad, type LoadComparisonObservation } from "@/lib/reviewed-load-comparison";

const change = {
  recommendationId: "reviewed", exerciseName: "Squat", decisionStatus: "Accepted" as const,
  appliedAt: new Date("2026-03-05T12:00:00Z"), fromLoad: 100, toLoad: 105, unit: "lb" as const,
};

function side(side: LoadComparisonObservation["side"]): LoadComparisonObservation[] {
  return Array.from({ length: 10 }, (_, i) => ({
    side,
    sessionId: `${side}-${i % 2}`,
    localDate: `2026-03-${side === "before" ? "01" : "09"}`,
    completePlan: true,
    compatible: true,
    setup: i < 8 ? "barbell" : null,
    outcome: i < 4 ? "below" : i < 8 ? "above" : "unknown",
  }));
}

describe("reviewed load evidence gates", () => {
  it("keeps both limits inclusive without treating unresolved sets as misses", () => {
    const result = compareReviewedLoad(change, [...side("before"), ...side("after")]);
    expect(result.status).toBe("ready");
    expect(result.after).toMatchObject({
      sessions: 2, plannedSets: 10, measuredSets: 8, targetsMet: 4, missedSets: 4, unmeasuredSets: 2,
    });
  });

  it("requires a complete plan, eligible counts and multiple workouts on each side", () => {
    const before = side("before");
    const after = side("after");
    const status = () => compareReviewedLoad(change, [...before, ...after]).status;
    expect(compareReviewedLoad(change, before).status).toBe("insufficient");
    after[9].completePlan = false;
    expect(status()).toBe("unavailable");
    after[9].completePlan = true;
    after.push({ ...after[9] });
    expect(status()).toBe("insufficient");
    after.pop();
    for (const row of before) row.sessionId = "one-baseline";
    expect(status()).toBe("insufficient");
  });
});
