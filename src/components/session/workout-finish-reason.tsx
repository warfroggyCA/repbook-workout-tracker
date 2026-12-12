import {
  INCOMPLETE_SESSION_REASONS,
  INCOMPLETE_SESSION_REASON_LABELS,
  type IncompleteSessionReason,
} from "@/lib/session-completion-semantics";

export function WorkoutFinishReason({
  remaining,
  reason,
  retained,
  saving,
  equipmentReasonAvailable,
  onChange,
}: {
  remaining: number;
  reason: IncompleteSessionReason | null;
  retained: boolean;
  saving: boolean;
  equipmentReasonAvailable: boolean;
  onChange: (reason: IncompleteSessionReason | null) => void;
}) {
  if (remaining === 0) return null;

  const choices = INCOMPLETE_SESSION_REASONS.filter((choice) =>
    choice !== "equipment_unavailable_incompatible" ||
    equipmentReasonAvailable ||
    (retained && reason === choice)
  );

  return (
    <div className="min-w-0 rounded-lg border bg-background p-3">
      <label htmlFor="completion-reason" className="block text-sm font-semibold">
        {retained ? "Reason on this device" : "Why are you finishing this workout early?"}
      </label>
      {!retained && (
        <p id="completion-reason-scope" className="mt-1 text-sm text-muted-foreground">
          {remaining === 1
            ? "Saving marks 1 remaining planned item as not completed."
            : `Saving marks all ${remaining} remaining planned items as not completed for this reason.`}
        </p>
      )}
      <select
        id="completion-reason"
        aria-describedby={retained ? undefined : "completion-reason-scope"}
        aria-required="true"
        className="mt-2 min-h-11 w-full min-w-0 rounded-md border border-input bg-background px-2 py-2 text-sm shadow-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
        value={reason ?? ""}
        disabled={retained || saving}
        onChange={(event) => {
          onChange(choices.find((choice) => choice === event.target.value) ?? null);
        }}
      >
        <option value="">{retained ? "No reason recorded" : "Choose a reason"}</option>
        {choices.map((choice) => (
          <option key={choice} value={choice}>
            {INCOMPLETE_SESSION_REASON_LABELS[choice]}
          </option>
        ))}
      </select>
    </div>
  );
}
