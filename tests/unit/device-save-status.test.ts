import { describe, expect, it } from "vitest";
import { deviceSaveDetails, deviceSaveState } from "@/lib/device-save-status";
import type { WorkoutCommand } from "@/lib/workout-command-queue";
import type { WorkoutSetOrderBlocker } from "@/lib/workout-set-outbox";
import { workoutHashTarget } from "@/lib/workout-recovery";

const id = (n: number) => "10000000-0000-4000-8000-" + String(n).padStart(12, "0");
const sessionId = id(1);
const sessionExerciseId = id(2);
const workout = "/session/" + sessionId;
const exercise = workout + "#exercise-" + sessionExerciseId;
const privateText = "Private synthetic note";
const base = {
  ownerId: id(3), createdAtISO: "2026-06-10T12:00:00Z",
  status: "queued" as const, attemptCount: 0, nextAttemptAtISO: null,
  lastAttemptAtISO: null, lastError: null,
};
const set = {
  kind: "set",
  entry: {
    ...base, clientKey: id(4), sessionId, sessionExerciseId,
    occurrenceId: id(5), expectedOccurrenceRevision: 2, performedExerciseId: id(6),
    performedSemanticsVersion: 1, performedLoadType: "barbell", performedLoadSemantics: "total",
    workoutName: "Day A", exerciseName: "Bench press", setNo: 2,
    metricType: "weight_reps", weight: 125, weightUnit: "lb", reps: 8,
    distanceKm: null, durationSeconds: null, rpe: null, rir: 2, techniqueIssue: null,
    limitationCause: null, pain: null, note: privateText, equipmentSnapshotId: id(7),
    loadEntryMeaning: "total_system", observedCompletedAtISO: base.createdAtISO,
  },
} satisfies WorkoutCommand;
const selection = {
  kind: "selection",
  entry: {
    ...base, clientKey: id(8), sessionId, sessionExerciseId, operation: "select",
    equipmentItemId: id(9), attachmentItemId: id(10), expectedCurrentSnapshotId: null,
    predecessorSelectionClientKey: null, provenance: "user_selected",
    equipmentLabel: "Station 4", attachmentLabel: "Rope",
  },
} satisfies WorkoutCommand;
const occurrence = {
  kind: "occurrence",
  entry: {
    ...base, clientKey: id(11), sessionId, occurrenceId: id(12), label: "Warm-up",
    operation: "skip", expectedRevision: 1, reason: "Synthetic reason", note: privateText,
  },
} satisfies WorkoutCommand;
const note = {
  kind: "note",
  entry: {
    ...base, clientKey: id(13), syncStartedAtISO: null, payloadHash: "sha256:" + "a".repeat(64),
    payload: {
      clientKey: id(13), attachmentKind: "general", body: privateText,
      recordedAt: base.createdAtISO, capturedContext: { schemaVersion: 1, destination: "today" },
      inputMode: "typed",
    },
  },
} satisfies WorkoutCommand;
const coach = {
  kind: "coach",
  entry: {
    ...base, clientKey: id(14), sessionId, sessionExerciseId, messageKind: "question",
    exerciseName: "Bench press", completedSetId: null, inputMode: "text",
    content: privateText, activeRestTimerSeconds: null,
  },
} satisfies WorkoutCommand;

describe("Device saves", () => {
  it("flags ambiguous copies even if one was previously queued", () => {
    expect(deviceSaveState({ ...note, ambiguous: true })).toBe("Needs attention");
    expect(deviceSaveState({ ...coach, ambiguous: true })).toBe("Needs attention");
  });
  it.each([set, selection, occurrence, note, coach])(
    "never confirms $kind from a device entry or a failed attempt",
    (command) => {
      expect(deviceSaveState(command)).toBe("On this device");
      const failed = structuredClone<WorkoutCommand>(command);
      failed.entry.status = "needs_attention";
      failed.entry.lastError = "Saved elsewhere? " + privateText;
      expect(deviceSaveState(failed)).toBe("Needs attention");
      expect(deviceSaveState(failed, true)).toBe("Needs attention");
      const { title, href } = deviceSaveDetails(failed);
      expect(title).not.toContain(privateText);
      expect(href ?? "").not.toContain(privateText);
    },
  );

  it("distinguishes an observed send from an interrupted note awaiting confirmation", () => {
    expect(deviceSaveState(set, true)).toBe("Sending");
    expect(deviceSaveState({
      kind: "note",
      entry: { ...note.entry, status: "syncing", syncStartedAtISO: base.createdAtISO },
    })).toBe("Awaiting confirmation");
  });

  it("keeps the recorded units, effort and note in review and points to the retained copy on failure", () => {
    const details = deviceSaveDetails(set);
    expect(details).toMatchObject({ title: "Bench press · Set 2", href: exercise, first: null });
    expect(details.detail).toContain("Day A");
    expect(details.detail).toContain("125 lb × 8 reps · RIR 2");
    expect(details.detail).toContain(privateText);
    const failed = { ...set.entry, status: "needs_attention" as const };
    const link = workout + "#retained-set-" + failed.clientKey;
    expect(deviceSaveDetails({ kind: "set", entry: failed })).toMatchObject({ href: link, first: null });
    const stale = deviceSaveDetails({
      kind: "set", entry: { ...failed, reviewRequired: "stale_occurrence" },
    });
    expect(stale.href).toBe(link);
    expect(stale.first).toContain("Check the workout");
  });

  it.each([
    ["day_warmup", false, "warmup-occurrence-"],
    ["exercise_warmup", false, "warmup-occurrence-"],
    ["working_set", false, "set-entry-" + id(15) + "-"],
    ["working_set", true, "added-set-entry-" + id(15) + "-"],
    [undefined, false, "set-entry-" + id(15) + "-"],
  ] as const)("jumps to the exact %s blocker (added %s) before a retained set", (kind, isAddedSet, prefix) => {
    const orderBlocker: WorkoutSetOrderBlocker = {
      kind, isAddedSet, sessionExerciseId: kind === "day_warmup" ? null : id(15),
      occurrenceId: id(16), occurrenceRevision: 3, exerciseName: "Row",
      setNo: kind === "day_warmup" || kind === "exercise_warmup" ? 0 : 1,
      groupRound: null, origin: isAddedSet ? "added" : "planned", label: "Prior step",
    };
    const details = deviceSaveDetails({
      kind: "set", entry: { ...set.entry, status: "needs_attention", orderBlocker },
    });
    const target = prefix + orderBlocker.occurrenceId;
    expect(details.href).toBe(workout + "#" + target);
    expect(workoutHashTarget(new URL(details.href!, "https://example.test").hash)).toBe(target);
    expect(details.first).toBe("Complete or skip Prior step first.");
  });

  it("shows equipment and attachment together and handles clearing without inventing a setup", () => {
    expect(deviceSaveDetails(selection)).toMatchObject({
      title: "Equipment choice", detail: "Station 4 · Rope", href: exercise,
    });
    expect(deviceSaveDetails({
      kind: "selection",
      entry: {
        ...selection.entry, operation: "clear", equipmentLabel: null, attachmentLabel: null,
        equipmentItemId: null, attachmentItemId: null, provenance: null,
      },
    })).toMatchObject({
      title: "Clear equipment choice", detail: "Check the setup in the workout.", href: exercise,
    });
  });

  it.each([
    ["skip", "Skip", "Synthetic reason", privateText, "Synthetic reason\n" + privateText],
    ["restore", "Restore", null, null, ""],
    ["complete", "Complete", null, null, ""],
    ["note", "Note for", null, privateText, privateText],
  ] as const)("labels the %s change without exposing the reason or note in its title", (operation, verb, reason, note, detail) => {
    expect(deviceSaveDetails({
      kind: "occurrence", entry: { ...occurrence.entry, operation, reason, note },
    })).toMatchObject({
      title: verb + " Warm-up", detail, href: workout,
    });
  });

  it.each([
    ["pain_discomfort", "Pain or discomfort"],
    [null, "Pain or discomfort"],
    ["My own explanation", "My own explanation"],
  ] as const)("keeps the selected skip reason readable and private with reason %s", (reason, detail) => {
    const details = deviceSaveDetails({
      kind: "occurrence",
      entry: { ...occurrence.entry, reason, reasonCode: "pain_discomfort" },
    });
    expect(details.title).toBe("Skip Warm-up");
    expect(details.detail).toContain(detail);
    expect(details.detail).toContain(privateText);
    expect(details.detail).not.toContain("pain_discomfort");
  });

  it("keeps note bodies in review and links only to a real attachment", () => {
    const payload = note.entry.payload;
    expect(deviceSaveDetails(note)).toMatchObject({ title: "General note", detail: privateText, href: null });
    expect(deviceSaveDetails({
      kind: "note",
      entry: { ...note.entry, payload: { ...payload, attachmentKind: "workout", sessionId } },
    })).toMatchObject({ title: "Workout note", detail: privateText, href: workout });
    expect(deviceSaveDetails({
      kind: "note",
      entry: { ...note.entry, payload: {
        ...payload, attachmentKind: "program", programId: id(17), programVersionId: id(18),
      } },
    })).toMatchObject({ title: "Program note", detail: privateText, href: "/program" });
  });

  it("distinguishes a Coach question from a workout observation without exposing content", () => {
    expect(deviceSaveDetails(coach)).toMatchObject({
      title: "Question for Coach", detail: "Bench press\n" + privateText, href: exercise,
    });
    expect(deviceSaveDetails({
      kind: "coach",
      entry: { ...coach.entry, messageKind: "observation", sessionExerciseId: null, exerciseName: null },
    })).toMatchObject({ title: "Workout observation", detail: privateText, href: workout });
  });
});
