import { cloneElement, type PropsWithChildren, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { previewWorkoutChoices, WorkoutRehearsal } from "@/components/session/workout-rehearsal";
import type { SessionEquipmentSetup } from "@/components/session/types";
import { projectSessionGuidance } from "@/lib/session-guidance";
import type { WorkoutRehearsalInput } from "@/lib/workout-rehearsal";
import { SET_ROW_STATE_FIXTURES } from "../fixtures/active-workout-north-star";

// Keep dialog content inline for server rendering. The preview and workout
// projections run unchanged, including the owner's equipment grouping.
vi.mock("@/components/ui/dialog", () => {
  const Wrapper = ({ children }: PropsWithChildren) => <div>{children}</div>;
  return {
    Dialog: Wrapper, DialogContent: Wrapper, DialogHeader: Wrapper,
    DialogDescription: Wrapper, DialogTitle: Wrapper,
    DialogClose: ({ children, render }: PropsWithChildren<{ render: ReactElement }>) =>
      cloneElement(render, {}, children),
  };
});

type PreviewInput = Omit<WorkoutRehearsalInput, "minutes" | "busyExerciseIds">;

function workout(sets = 2): PreviewInput {
  const base = SET_ROW_STATE_FIXTURES.current_editable.input;
  const exercise = { ...base.exercise, targetSets: sets };
  const exercises = [exercise];
  const occurrences = Array.from({ length: sets }, (_, i) => ({
    ...base.occurrences[0],
    id: `work-set-${i}`,
    sequenceIdx: i,
    kindOrdinal: i,
    plannedRestSec: i < sets - 1 ? 120 : 0,
  }));
  const equipmentSetups: Record<string, SessionEquipmentSetup> = {
    [exercise.id]: {
      sourceExerciseId: exercise.exerciseId, sourceTargetLoad: exercise.targetLoad,
      sourceTargetLoadUnit: exercise.targetLoadUnit, exact: true, decisionState: "ready",
      status: "available", selectionRequired: false, currentSnapshotId: "setup",
      currentEquipmentLabel: "Rack", currentAttachmentLabel: null,
      currentGuidance: null, currentGuidanceByLoadEntryMeaning: {},
      currentSelectionAvailable: true, loadEntryMeaning: "total_system",
      loadEntryMeaningChoices: [], options: [],
    },
  };
  return {
    exercises, occurrences, equipmentSetups,
    guidance: projectSessionGuidance({ exercises, occurrences, equipmentSetups, exerciseGroups: [] }),
    intents: { [exercise.id]: {
      priority: "could", minimumSets: 1, protectedOrder: false,
      omissionPolicy: "if_minimum_met", anchor: false,
    } },
    holdExerciseIds: [], restRemainingSec: 30, pendingSave: false, failedSave: false,
  };
}

function render(input: PreviewInput, stale = false) {
  return renderToStaticMarkup(<WorkoutRehearsal open onOpenChange={vi.fn()}
    triggerRef={{ current: null }} input={input} stale={stale} />);
}

describe("read-only workout rehearsal", () => {
  it("keeps the preview local with one exit and visible time assumptions", () => {
    const input = workout();
    const before = structuredClone(input);
    const html = render(input);
    expect(input).toEqual(before);
    expect(html).toContain("Preview a shorter workout");
    expect(html).toContain("Minutes left");
    expect(html).toContain('value="15"');
    for (const minutes of [5, 15, 30, 45]) {
      expect(html).toContain(`aria-label="${minutes} minutes"`);
    }
    expect(html).toContain('data-status="fits"');
    expect(html).toContain("Remaining · 2 sets");
    expect(html).toContain("Rest in progress");
    expect(html).toContain("30 sec");
    expect(html).toContain("Planned rest");
    expect(html).toContain("2 min");
    expect(html).toContain("How time is estimated");
    expect(html).toContain("This exercise only");
    expect(html.match(/Return to workout/g)).toHaveLength(1);
    expect(html.match(/<button\b/g)).toHaveLength(5);
    expect(html).not.toMatch(/<form|href=|type="submit"|Log set|Apply|Skip set/);
  });

  it("separates what stays from the exact omitted sets", () => {
    const html = render(workout(8));
    expect(html).toContain('data-status="shorter"');
    expect(html).toContain("Before shortening · 8 sets");
    expect(html).toContain("What stays · 5 sets");
    expect(html).toContain("Left out · 3 sets");
    const [kept, omitted] = html.split("Left out ·");
    expect(kept).toContain("Barbell Back Squat · Set 5");
    expect(kept).not.toContain("Barbell Back Squat · Set 6");
    expect(omitted).toContain("Barbell Back Squat · Set 6");
    expect(omitted).toContain("Barbell Back Squat · Set 8");
  });

  it("shows only current order when priorities are missing and refuses to cut protected work", () => {
    const input = workout(8);
    const html = render({ ...input, intents: {} });
    expect(html).toContain('data-status="remaining_only"');
    expect(html).toContain("Time covers up to");
    expect(html).toContain('data-code="missing_intent"');
    expect(html).not.toContain("Left out");
    const id = input.exercises[0].id;
    const protectedHtml = render({ ...input, intents: { [id]: { ...input.intents[id], priority: "must" } } });
    expect(protectedHtml).toContain("No option fits");
    expect(protectedHtml).toContain('data-code="protected_work"');
    expect(protectedHtml).not.toContain("Left out");
  });

  it("discards obsolete options and identifies changes, holds, failed saves and unknown time", () => {
    const input = workout(8);
    const stale = render(input, true);
    expect(stale).toContain('role="alert"');
    expect(stale).toContain('data-status="stale"');
    expect(stale).toContain("Return to workout");
    expect(stale).not.toMatch(/Left out|Minutes left|Busy equipment|What stays/);
    for (const [patch, code] of [
      [{ pendingSave: true }, "save_pending"],
      [{ failedSave: true }, "save_failed"],
      [{ holdExerciseIds: [input.exercises[0].id] }, "hold"],
      [{ restRemainingSec: null }, "timing_unknown"],
    ] as const) {
      const html = render({ ...input, ...patch });
      expect(html).toContain(`data-code="${code}"`);
      expect(html).not.toMatch(/Left out|What stays|No work left/);
    }
  });

  it("groups by equipment identity and leaves equal display names separate without proof", () => {
    const input = workout(1);
    const exercise = input.exercises[0];
    const second = { ...exercise, id: "second", name: "Front squat" };
    const exercises = [exercise, second];
    const equipmentSetups = { ...input.equipmentSetups, second: input.equipmentSetups[exercise.id] };
    const occurrences = [...input.occurrences, {
      ...input.occurrences[0], id: "second-set", sessionExerciseId: second.id, sequenceIdx: 1,
    }];
    const pair = {
      ...input, exercises, occurrences, equipmentSetups,
      guidance: projectSessionGuidance({ exercises, occurrences, equipmentSetups, exerciseGroups: [] }),
    };
    expect(render(pair).match(/type="checkbox"/g)).toHaveLength(2);
    const shared = { ...pair, equipmentItemBySessionExerciseId: { [exercise.id]: "station", second: "station" } };
    const html = render(shared);
    expect(html.match(/type="checkbox"/g)).toHaveLength(1);
    expect(html).toContain("Rack · Barbell Back Squat, Front squat");
    expect(html).not.toContain("This exercise only");
    const [station] = previewWorkoutChoices(shared, "15", []).equipment;
    expect(station.sessionExerciseIds).toEqual([exercise.id, second.id]);
    expect(previewWorkoutChoices(shared, "15", [station.id]).result?.diagnostics)
      .toContainEqual(expect.objectContaining({ code: "busy" }));
  });

  it("never estimates a partial or out-of-range budget", () => {
    const input = workout();
    for (const invalid of ["", " ", "-5", "4", "15.5", "1e2", "601", "6001", "20m"]) {
      expect(previewWorkoutChoices(input, invalid, []).result).toBeNull();
    }
    for (const valid of ["5", "15", "30", "45", "600"]) {
      expect(previewWorkoutChoices(input, valid, []).result?.status).toBe("fits");
    }
  });
});
