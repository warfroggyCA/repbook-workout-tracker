import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CoachAnswerCard } from "@/components/coach/coach-insights";
import { coachReviewStatus, hasReviewableTraining } from "@/lib/coach-review-status";
import { TRAINING_CADENCE_ALGORITHM_VERSION } from "@/lib/training-cadence";
import { PRESCRIPTION_OUTCOME_ALGORITHM_VERSION } from "@/lib/set-metric-semantics";
const now = new Date("2026-09-29T14:00:00.000Z");
const digest = {
  generatedAt: "2026-09-29T12:00:00.000Z",
  windowDays: 84,
  sinceLocalDate: "2026-07-07",
  cadenceAlgorithmVersion: TRAINING_CADENCE_ALGORITHM_VERSION,
  prescriptionOutcomeAlgorithmVersion: PRESCRIPTION_OUTCOME_ALGORITHM_VERSION,
  sourceEvidenceRevision: "10",
  untilLocalDate: "2026-09-29",
};
describe("saved Coach review freshness", () => {
  it("requires current algorithms, evidence revision and calendar window", () => {
    expect(coachReviewStatus(digest, "10", now, "UTC").current).toBe(true);
    expect(coachReviewStatus({ ...digest, schemaVersion: "2" }, "10", now, "UTC").current).toBe(true);
    expect(coachReviewStatus(digest, "11", now, "UTC").current).toBe(false);
    expect(coachReviewStatus(digest, "10", new Date("2026-09-30T00:00:00Z"), "UTC").current).toBe(false);
  });
  it("checks both local dates against the writer's elapsed-time window across DST", () => {
    const generated = new Date("2026-03-10T04:30:00.000Z");
    const review = {
      ...digest,
      generatedAt: generated.toISOString(),
      sinceLocalDate: "2025-12-15",
      untilLocalDate: "2026-03-10",
    };
    expect(coachReviewStatus(review, "10", generated, "America/Toronto").current).toBe(true);
    expect(coachReviewStatus(review, "10", generated, "UTC").current).toBe(false);
    expect(coachReviewStatus(review, "10", generated, "Invalid/Timezone").current).toBe(false);
  });
  it("never treats legacy, malformed, or unversioned prose as current advice", () => {
    for (const value of [
      null,
      [],
      "text",
      {},
      { ...digest, cadenceAlgorithmVersion: "old" },
      { ...digest, sourceEvidenceRevision: undefined },
      { ...digest, schemaVersion: "future" },
      { ...digest, windowDays: "84" },
      { ...digest, windowDays: 28 },
      { ...digest, generatedAt: "2026-09-29T15:00:00.000Z" },
      { ...digest, generatedAt: "invalid" },
      { ...digest, sinceLocalDate: "2026-02-30" },
      { ...digest, sinceLocalDate: undefined },
      { ...digest, untilLocalDate: "2026-09-28" },
    ]) {
      expect(coachReviewStatus(value, "10", now, "UTC").current).toBe(false);
    }
    for (const revision of ["", "unknown", "-1", "03", "10000000000000000"]) {
      const review = { ...digest, sourceEvidenceRevision: revision };
      expect(coachReviewStatus(review, revision, now, "UTC").current).toBe(false);
    }
  });
  it("flags historical answers without changing saved wording", () => {
    const render = (historical: boolean, question: string | null = "How did I do?") => renderToStaticMarkup(createElement(CoachAnswerCard, {
      historical,
      createdAt: now,
      timezone: "UTC",
      question,
      answer: { answer: "Saved wording.", evidence: [], dataGaps: [], safetyNote: null },
    }));
    expect(render(true)).toContain("This saved answer may be out of date");
    expect(render(true)).toContain("Saved wording.");
    expect(render(false)).not.toContain("out of date");
    const missing = render(false, null);
    expect(missing).toContain("The original question is unavailable");
    expect(missing).toContain("This saved answer may be out of date");
    expect(missing).toContain("Saved wording.");
  });
});

it("allows reviews of interrupted-only training without treating empty history as training", () => {
  expect(hasReviewableTraining({ completedSessions: 0, abandonedSessions: 1 }, 0)).toBe(true);
  expect(hasReviewableTraining({ completedSessions: 0, abandonedSessions: 0 }, 0)).toBe(false);
  expect(hasReviewableTraining({ completedSessions: 1, abandonedSessions: 0 }, 0)).toBe(true);
  expect(hasReviewableTraining({ completedSessions: 0, abandonedSessions: 0 }, 1)).toBe(true);
});
