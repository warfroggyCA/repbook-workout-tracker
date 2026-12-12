import { describe, expect, it } from "vitest";
import {
  buildWorkoutSummaryViewModel,
  describePlannedWork,
  type WorkoutSummaryInput,
} from "@/lib/workout-summary";

function input(
  overrides: Partial<WorkoutSummaryInput> = {},
): WorkoutSummaryInput {
  return {
    terminalState: "completed",
    terminalLabel: "Completed workout",
    performedExerciseCount: 3,
    workingSetCount: 9,
    warmupCount: 0,
    durationSummary: "Active 45m · wall clock 50m",
    durationExcluded: false,
    targetOutcomes: {
      below: 0,
      at: 3,
      above: 0,
      unknown: 0,
      supported: 3,
    },
    targetDenominatorComplete: true,
    positivePainEvidenceCount: 0,
    setExceptionEvidenceCount: 0,
    explicitNoIssueEvidenceCount: 1,
    painEvidenceUnknown: false,
    correctionLabel: "Original record",
    hasCorrections: false,
    provenanceLabel: "Recorded in Repbook",
    showProvenance: false,
    programLinkLabel: null,
    hasMixedWeightUnits: false,
    pendingDecisionCount: 0,
    incompleteReasonLabel: null,
    timingCanBeReviewed: true,
    ...overrides,
  };
}

describe("WorkoutSummaryViewModel", () => {
  it("keeps unassessed targets, unfinished work and unclear pain separate", () => {
    const base = {
      kind: "working_set", origin: "planned", outcome: "skipped",
      resolutionSemanticsVersion: 1, resolutionReasonCode: "fatigue", completedSetId: null,
    };
    const plannedWork = describePlannedWork([
      base, base,
      { ...base, outcome: "abandoned", resolutionReasonCode: "interruption" },
      { ...base, outcome: "legacy_unrecorded", resolutionSemanticsVersion: null },
      { ...base, outcome: "completed", completedSetId: "timed" },
      { ...base, origin: "ad_hoc" },
      { ...base, kind: "day_warmup" },
    ], new Set(["timed"]), 5);
    const summary = buildWorkoutSummaryViewModel(input({
      plannedWork,
      targetOutcomes: { below: 0, at: 0, above: 0, unknown: 5, supported: 0 },
      painEvidenceUnknown: true, hasUnclearPainEntry: true,
    }));
    expect(summary.happened.detail).toContain("2 skipped (Fatigue) · 1 unfinished (Interruption) · 1 outcome unknown");
    expect(summary.changed.detail).toContain("1 planned set could not be assessed");
    expect(summary.notable.value).toBe("Pain status unknown");
    expect(summary.notable.detail).toContain("could not be interpreted");
  });

  it("answers the four post-workout questions from supported completed evidence", () => {
    const summary = buildWorkoutSummaryViewModel(
      input({
        targetOutcomes: {
          below: 0,
          at: 2,
          above: 1,
          unknown: 0,
          supported: 3,
        },
      }),
    );

    expect(summary.happened).toMatchObject({
      value: "Completed workout",
      tone: "positive",
    });
    expect(summary.happened.detail).toContain("3 exercises · 9 working sets");
    expect(summary.changed.value).toBe("Some sets were above target");
    expect(summary.changed.detail).toBe("1 above target · 2 at target.");
    expect(summary.notable.value).toBe("No notable issue was recorded");
    expect(summary.next.value).toBe("Nothing needs a decision");
  });

  it("keeps incomplete-work meaning and the owner-selected reason prominent", () => {
    const summary = buildWorkoutSummaryViewModel(
      input({
        terminalState: "completed_with_remaining_work",
        terminalLabel: "Completed with planned work remaining",
        incompleteReasonLabel: "Session time limit reached",
      }),
    );

    expect(summary.happened.tone).toBe("neutral");
    expect(summary.notable).toMatchObject({
      value: "Planned work remained",
      detail: "Recorded finish reason: Session time limit reached.",
      tone: "attention",
    });
  });

  it("does not turn abandoned evidence into a completed comparison", () => {
    const summary = buildWorkoutSummaryViewModel(
      input({
        terminalState: "abandoned",
        terminalLabel: "Abandoned workout",
      }),
    );

    expect(summary.happened.tone).toBe("attention");
    expect(summary.changed.value).toBe("Workout not completed");
    expect(summary.notable.value).toBe("The workout was abandoned");
  });

  it("makes no-comparable and unknown target evidence explicit", () => {
    const summary = buildWorkoutSummaryViewModel(
      input({
        targetOutcomes: {
          below: 0,
          at: 0,
          above: 0,
          unknown: 4,
          supported: 0,
        },
        targetDenominatorComplete: false,
        explicitNoIssueEvidenceCount: 0,
        painEvidenceUnknown: true,
      }),
    );

    expect(summary.changed).toMatchObject({
      value: "Not enough detail to compare",
      detail: "4 planned sets could not be compared because details are missing.",
    });
    expect(summary.notable.detail).toBe("No pain details were recorded.");
    expect(summary.notable.value).not.toMatch(/pain.free|no pain/i);
  });

  it("keeps imported, corrected, mixed-unit, and unknown-duration context visible", () => {
    const summary = buildWorkoutSummaryViewModel(
      input({
        durationSummary: "Time and duration unknown",
        durationExcluded: true,
        correctionLabel: "Restored from recovery snapshot",
        hasCorrections: true,
        provenanceLabel: "Imported records",
        showProvenance: true,
        hasMixedWeightUnits: true,
      }),
    );

    expect(summary.happened.detail).toContain("Time and duration unknown");
    expect(summary.notable.value).toBe("Active time is unavailable");
    expect(summary.recordContext).toEqual([
      "Imported records",
      "Restored from recovery snapshot",
      "Mixed recorded load units remain separate",
    ]);
  });

  it("surfaces pain evidence while keeping Program decisions user-controlled", () => {
    const summary = buildWorkoutSummaryViewModel(
      input({ positivePainEvidenceCount: 2, pendingDecisionCount: 1 }),
    );

    expect(summary.notable).toMatchObject({
      value: "Pain or limitation was recorded",
      href: "#pain-evidence",
    });
    expect(summary.next).toMatchObject({
      value: "1 Program decision needs review",
      detail: "Nothing changes unless you approve it.",
      href: "/coach",
    });
  });

  it("does not claim no notable issue when a performed set retained exception context", () => {
    const summary = buildWorkoutSummaryViewModel(
      input({
        setExceptionEvidenceCount: 2,
        explicitNoIssueEvidenceCount: 0,
        painEvidenceUnknown: true,
      }),
    );

    expect(summary.notable).toMatchObject({
      value: "Technique or limitation was recorded",
      detail:
        "Retained technique or limitation context is attached to 2 performed sets.",
      tone: "attention",
      href: "#technical-record",
    });
  });

  it("uses a plural decision summary when multiple recommendations need review", () => {
    const summary = buildWorkoutSummaryViewModel(
      input({ pendingDecisionCount: 2 }),
    );

    expect(summary.next.value).toBe("2 Program decisions need review");
  });
});
