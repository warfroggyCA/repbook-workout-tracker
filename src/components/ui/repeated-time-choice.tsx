import { useId } from "react";

type Occurrence = "earlier" | "later";

export function RepeatedTimeChoice({ label, value, onChange }: {
  label: string;
  value: Occurrence | null;
  onChange: (value: Occurrence) => void;
}) {
  const name = useId();
  return (
    <fieldset className="min-w-0 rounded-lg border border-amber-500/35 bg-amber-500/5 p-3">
      <legend className="px-1 text-sm font-medium">{label} occurs twice</legend>
      <p className="mb-2 text-xs text-muted-foreground">
        The clocks went back. Choose the first or second time.
      </p>
      <div className="flex flex-wrap gap-x-4">
        {(["earlier", "later"] as const).map((choice) => (
          <label key={choice} className="flex min-h-11 items-center gap-2">
            <input type="radio" name={name} checked={value === choice} onChange={() => onChange(choice)} />
            {choice === "earlier" ? "Earlier time" : "Later time"}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
