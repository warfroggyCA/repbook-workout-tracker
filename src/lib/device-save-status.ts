import { INCOMPLETE_SESSION_REASON_LABELS } from "@/lib/session-completion-semantics";
import type { WorkoutCommand } from "@/lib/workout-command-queue";
import { formatRetainedContext, formatRetainedMeasurement } from "@/lib/workout-recovery";

function workoutLink(sessionId: string, target?: string) {
  return "/session/" + encodeURIComponent(sessionId) + (target ? "#" + encodeURIComponent(target) : "");
}

export function deviceSaveDetails(command: WorkoutCommand) {
  switch (command.kind) {
    case "set": {
      const set = command.entry;
      const prior = set.orderBlocker;
      const target = prior
        ? prior.kind === "day_warmup" || prior.kind === "exercise_warmup"
          ? "warmup-occurrence-" + prior.occurrenceId
          : (prior.isAddedSet ? "added-set-entry-" : "set-entry-") +
            prior.sessionExerciseId + "-" + prior.occurrenceId
        : set.status === "needs_attention" ? "retained-set-" + set.clientKey : "exercise-" + set.sessionExerciseId;
      return {
        title: set.exerciseName + " · Set " + set.setNo,
        detail: [set.workoutName, formatRetainedMeasurement(set) + formatRetainedContext(set), set.note]
          .filter(Boolean).join("\n"),
        href: workoutLink(set.sessionId, target),
        first: prior ? "Complete or skip " + prior.label + " first."
          : set.reviewRequired ? "This set changed. Check the workout before retrying." : null,
      };
    }
    case "selection": {
      const choice = command.entry;
      return {
        title: choice.operation === "clear" ? "Clear equipment choice" : "Equipment choice",
        detail: [choice.equipmentLabel, choice.attachmentLabel].filter(Boolean).join(" · ") ||
          "Check the setup in the workout.",
        href: workoutLink(choice.sessionId, "exercise-" + choice.sessionExerciseId),
      };
    }
    case "occurrence": {
      const step = command.entry;
      const reason = step.reasonCode && (!step.reason || step.reason === step.reasonCode)
        ? INCOMPLETE_SESSION_REASON_LABELS[step.reasonCode] : step.reason;
      const verb = { complete: "Complete", skip: "Skip", restore: "Restore", note: "Note for" }[step.operation];
      return {
        title: verb + " " + step.label,
        detail: [reason, step.note].filter(Boolean).join("\n"),
        href: workoutLink(step.sessionId),
      };
    }
    case "note": {
      const note = command.entry.payload;
      return {
        title: "sessionId" in note ? "Workout note" : "programId" in note ? "Program note" : "General note",
        detail: note.body,
        href: "sessionId" in note ? workoutLink(note.sessionId) : "programId" in note ? "/program" : null,
      };
    }
    case "coach": {
      const message = command.entry;
      return {
        title: message.messageKind === "question" ? "Question for Coach" : "Workout observation",
        detail: [message.exerciseName, message.content].filter(Boolean).join("\n"),
        href: workoutLink(message.sessionId, message.sessionExerciseId ? "exercise-" + message.sessionExerciseId : undefined),
      };
    }
  }
}

export function deviceSaveState(command: WorkoutCommand, sending = false) {
  if ("ambiguous" in command && command.ambiguous) return "Needs attention";
  if (command.entry.status === "needs_attention") return "Needs attention";
  if (command.entry.status === "syncing") return "Awaiting confirmation";
  if (sending) return "Sending";
  return "On this device";
}
