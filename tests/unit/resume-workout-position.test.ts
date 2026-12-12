import { describe, expect, it } from "vitest";
import { occurrencePrescription, resumeUpNext } from "@/lib/resume-workout-position";
import type { TodayData } from "@/services/today";

const occurrence: TodayData["inProgressOccurrences"][number] = {
  id: "set-1", sequenceIdx: 0, kind: "working_set", outcome: "pending",
  label: null, plannedExerciseId: "squat", plannedExerciseName: "Barbell squat",
  currentExerciseId: "squat", currentExerciseName: "Barbell squat", origin: "planned", workingSetLabel: "set 2",
  plannedRepsMin: 6, plannedRepsMax: 8, plannedLoad: 95, plannedLoadUnit: "lb",
  plannedLoadPercent: null, plannedLoadText: null, plannedRestSec: 90,
  groupRound: null, groupMemberOrderIdx: null,
};

describe("Resume saved position", () => {
  it("shows the original movement's frozen targets when identity still matches", () => {
    expect(resumeUpNext(occurrence)).toEqual({
      title: "Barbell squat · set 2", detail: "Plan · 6–8 reps · 95 lb",
    });
  });
  it("keeps workout-only targets separate from planned work", () => {
    const added = { ...occurrence, origin: "ad_hoc" };
    expect(occurrencePrescription(added)).not.toContain("95 lb");
    expect(resumeUpNext(added)).toEqual({
      title: "Barbell squat · set 2", detail: "Added to this workout",
    });
  });
  it.each(["legacy", "imported", "unknown"])("does not infer a target from %s evidence", (origin) => {
    expect(resumeUpNext({ ...occurrence, origin }).detail).toBeNull();
  });
  it("does not invent a group position or a second rep", () => {
    expect(resumeUpNext({
      ...occurrence, plannedRepsMin: 1, plannedRepsMax: 1, groupRound: 2,
    }).detail).toBe("Plan · 1 rep · 95 lb · group round 2");
  });
  it("names the accepted replacement without borrowing the original targets", () => {
    expect(resumeUpNext({ ...occurrence, currentExerciseId: "press", currentExerciseName: "Leg press" })).toEqual({
      title: "Leg press · set 2", detail: null,
    });
    expect(occurrence.plannedLoad).toBe(95);
  });
  it("does not claim targets when the current exercise cannot be resolved", () => {
    expect(resumeUpNext({ ...occurrence, currentExerciseId: null, currentExerciseName: null }).detail).toBeNull();
    expect(resumeUpNext({ ...occurrence, currentExerciseId: null, plannedExerciseId: null }).detail).toBeNull();
  });
  it("retains a day warm-up label and its exercise-independent prescription", () => {
    expect(resumeUpNext({ ...occurrence, kind: "day_warmup", label: "Easy movement", currentExerciseId: null, plannedExerciseId: null, plannedLoad: null, plannedLoadUnit: null })).toEqual({
      title: "Easy movement", detail: "Plan · 6–8 reps",
    });
  });
});
