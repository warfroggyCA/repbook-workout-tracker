import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ReviewOutcomes } from "@/components/coach/review-outcomes";
import {
  compareReviewedLoad,
  type LoadComparisonObservation,
  type ReviewedLoadComparison,
} from "@/lib/reviewed-load-comparison";
import { summarizePrescriptionOutcomes } from "@/lib/set-metric-semantics";
import type { OutcomeReadyDecision } from "@/services/review-decisions";

const recommendationId = "aa111111-1111-4111-8111-111111111111";
const followup: OutcomeReadyDecision = {
  recommendationId,
  exerciseName: "Barbell Back Squat",
  decisionStatus: "Edited",
  changeSummary: "Change weight to 105 lb",
  decidedAt: new Date("2026-07-02T01:00:00Z"),
  followupSessions: 2,
  latestSessionId: "aa222222-2222-4222-8222-222222222222",
  latestSessionName: "Leg day",
  latestLocalDate: "2026-07-14",
  workingSets: 6,
  measurableSets: 6,
  targetsMet: 6,
  targetOutcomes: summarizePrescriptionOutcomes(["at", "at", "at", "at", "at", "at"]),
  averageRpe: 7.5,
  rpeCount: 5,
  positivePainReports: 1,
  maxPainSeverity: 4,
  evidenceLimited: true,
};
const change = {
  recommendationId,
  exerciseName: followup.exerciseName,
  decisionStatus: followup.decisionStatus,
  appliedAt: followup.decidedAt,
  fromLoad: 100,
  toLoad: 105,
  unit: "lb" as const,
};
function observations(side: "before" | "after"): LoadComparisonObservation[] {
  return Array.from({ length: 10 }, (_, index) => ({
    side,
    sessionId: side + "-" + Math.floor(index / 5),
    localDate: side === "before" ? "2026-06-14" : "2026-07-14",
    completePlan: true,
    compatible: true,
    setup: "same-bar",
    outcome: index >= 8 ? "unknown" : index < (side === "before" ? 6 : 7) ? "at" : "below",
  }));
}
const ready = compareReviewedLoad(change, [...observations("before"), ...observations("after")]);

function render(comparisons: ReviewedLoadComparison[] | null, outcomes: OutcomeReadyDecision[] = []) {
  return renderToStaticMarkup(
    <ReviewOutcomes comparisons={comparisons} outcomes={outcomes}
      acceptedDecisionCount={1} outcomeSupportedDecisionCount={1} timezone="America/Toronto" />,
  );
}

describe("Coach follow-up after a reviewed load change", () => {
  it("keeps separate measured, below-target and unmeasured counts on both sides without advice", () => {
    const html = render([ready]);
    expect(html).toContain("Comparable workouts");
    expect(html).toContain("Before · 100 lb target");
    expect(html).toContain("After · 105 lb target");
    expect(html).toContain("6 of 8");
    expect(html).toContain("7 of 8");
    expect(html).toContain("2 below target");
    expect(html).toContain("1 below target");
    expect(html.match(/2 sets without a verified result/g)).toHaveLength(2);
    expect(html.match(/2 workouts · 10 planned sets/g)).toHaveLength(2);
    expect(html).toContain("both weight and reps");
    expect(html).toContain("can’t tell you what caused a change");
    expect(html.replace(/<[^>]+>/g, " ")).not.toMatch(/improved|helped|declined|increase your|%/i);
    expect(html).not.toMatch(/<button|<form/);
  });

  it("links same-day workouts separately and keeps recorded dates distinct from the local decision date", () => {
    const html = render([ready]);
    const date = new Date("2026-07-01T12:00:00Z").toLocaleDateString("en-CA", {
      timeZone: "UTC", dateStyle: "medium",
    });
    expect(html).toContain("Edited · " + date);
    expect(html).toContain("View 4 workouts in History");
    for (const source of [...ready.before.sources, ...ready.after.sources]) {
      expect(html).toContain("/history/" + source.sessionId + "?range=12w&amp;returnTo=review&amp;recommendationId=" + recommendationId);
      expect(html).toContain('dateTime="' + source.localDate + '"');
    }
    expect(html.match(/ · workout 2/g)).toHaveLength(2);
  });

  it("distinguishes a failed comparison from missing history", () => {
    expect(render(null)).toContain("The weight comparison couldn’t load");
    expect(render(null)).not.toContain("No outcomes are ready");
    expect(render(null, [followup])).toContain("1 positive report");
  });

  it("keeps a matched exact-weight follow-up and its pain and effort data under one decision", () => {
    const html = render([ready], [followup]);
    expect(html.match(/<li /g)).toHaveLength(1);
    expect(html).toContain('id="recommendation-' + recommendationId + '"');
    expect(html).toContain("Effort and pain in follow-up workouts · 1 pain report");
    expect(html).toContain("Effort covers sets at 105 lb");
    expect(html).toContain("Pain reports can refer to the whole exercise.");
    expect(html).toContain("2 workouts · 6 sets");
    expect(html).toContain("6/6 met");
    expect(html).toContain("7.5 avg. RPE · 5/6 recorded");
    expect(html).toContain("1 positive report · max 4/10");
    expect(html).toContain("Some results or effort ratings are missing");
    expect(html).toContain("/history/" + followup.latestSessionId);
    expect(html).not.toContain("Ready to assess");
  });

  it("keeps sparse results visible without labeling them comparable or inventing a result", () => {
    const html = render([compareReviewedLoad(change, observations("before"))]);
    expect(html).toContain("Not enough results to compare");
    expect(html).toContain("8 measurable sets");
    expect(html).toContain("6 of 8");
    expect(html).toContain("No matching workouts");
    expect(html).toContain("View 2 workouts in History");
    expect(html).not.toMatch(/Comparable workouts|0 of 0|0 below target|0% met/);
  });

  it.each([
    { issue: "different setup", patch: { setup: "other-bar" }, status: "incompatible" },
    { issue: "unverified plan", patch: { completePlan: false }, status: "unavailable" },
  ])("explains $issue and links existing evidence without a readiness claim", ({ patch, status }) => {
    const comparison = compareReviewedLoad(change, [
      ...observations("before"), ...observations("after").map((row) => ({ ...row, ...patch })),
    ]);
    expect(comparison.status).toBe(status);
    const html = render([comparison]);
    expect(html).toContain(comparison.explanation);
    expect(html).toContain("View 4 workouts in History");
    expect(html).not.toMatch(/Comparable workouts|Ready to assess|0 of 0/);
  });

  it("keeps legacy cards and missing-data wording when no comparison exists", () => {
    const legacy = {
      ...followup, recommendationId: "other", averageRpe: null, rpeCount: 0,
      positivePainReports: 0, maxPainSeverity: null,
    };
    const html = render([], [legacy]);
    expect(html).toContain("Outcomes ready to assess");
    expect(html).toContain("Ready to assess");
    expect(html).toContain("Not recorded");
    expect(html).toContain("No positive pain reports found");
    expect(html).not.toContain("pain free");
    expect(render([ready], [legacy]).match(/<li /g)).toHaveLength(2);
    expect(render([], [])).toContain("No outcomes are ready yet");
  });

  it("keeps malformed calendar dates from breaking the History links", () => {
    const html = render([compareReviewedLoad({
      ...change, exerciseName: "<script>", unit: "kg",
    }, observations("before").map((row) => ({ ...row, localDate: "2026-02-30" })))]);
    expect(html).toContain("Before · 100 kg");
    expect(html).toContain("Date unavailable");
    expect(html).toContain("/history/before-0");
    expect(html).not.toContain("<script>");
  });
});
