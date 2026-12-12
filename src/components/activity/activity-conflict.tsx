"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  activityIntensityLabel, activityTypeLabel, formatActivityDuration,
  formatDateTimeLocalInZone, type ActivityFields,
} from "@/lib/activities";

type Group = {
  label: string;
  fields: (keyof ActivityFields)[];
  display: (value: ActivityFields) => string | null;
};

// Compare and copy each measurement with its unit, and each instant with its zone.
const groups: Group[] = [
  { label: "Activity type", fields: ["activityType"], display: v => activityTypeLabel(v.activityType) },
  { label: "Title", fields: ["title"], display: v => v.title },
  {
    label: "Start", fields: ["startedAtISO", "timezone"],
    display: v => new Intl.DateTimeFormat("en", {
      timeZone: v.timezone, hour: "numeric", minute: "2-digit", second: "2-digit",
      timeZoneName: "longOffset",
    }).format(new Date(v.startedAtISO)) + " · " +
      formatDateTimeLocalInZone(new Date(v.startedAtISO), v.timezone).slice(0, 10) + " · " + v.timezone,
  },
  { label: "Duration", fields: ["durationSeconds"], display: v => formatActivityDuration(v.durationSeconds) },
  {
    label: "Distance", fields: ["distanceValue", "distanceUnit"],
    display: v => v.distanceValue == null ? null : `${v.distanceValue} ${v.distanceUnit}`,
  },
  { label: "Intensity", fields: ["intensity"], display: v => activityIntensityLabel(v.intensity) },
  {
    label: "Elevation gain", fields: ["elevationValue", "elevationUnit"],
    display: v => v.elevationValue == null ? null : `${v.elevationValue} ${v.elevationUnit}`,
  },
  {
    label: "Average heart rate", fields: ["averageHeartRateBpm"],
    display: v => v.averageHeartRateBpm == null ? null : `${v.averageHeartRateBpm} bpm`,
  },
  { label: "Energy", fields: ["energyKcal"], display: v => v.energyKcal == null ? null : `${v.energyKcal} kcal` },
  { label: "Notes", fields: ["notes"], display: v => v.notes },
];

export function ActivityConflict({ original, saved, draft, onReview }: {
  original: ActivityFields;
  saved: ActivityFields;
  draft: ActivityFields;
  onReview: (values: ActivityFields) => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: "start" });
  }, []);
  const [choices, setChoices] = useState<Record<string, "saved" | "draft">>({});
  const changes = groups.filter(({ fields }) =>
    fields.some(key => original[key] !== saved[key]) &&
    fields.some(key => draft[key] !== saved[key]));
  function choice({ fields, label }: Group) {
    return choices[label] ?? (fields.every(key => draft[key] === original[key]) ? "saved" : null);
  }
  function review() {
    const next = { ...draft };
    for (const group of changes) {
      if (choice(group) === "saved") {
        for (const key of group.fields) Object.assign(next, { [key]: saved[key] });
      }
    }
    onReview(next);
  }

  return (
    <section aria-labelledby="activity-conflict" className="-mx-2 flex flex-col gap-2 rounded-xl border p-2 sm:mx-0 sm:gap-4 sm:p-4">
      <div>
        <h2 id="activity-conflict" ref={heading} tabIndex={-1} className="scroll-mt-6 font-semibold">
          This activity changed while you were editing
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {changes.length ? "Choose which values to keep. " : "There are no competing edits. "}
          You can review all your edits before saving.
        </p>
      </div>
      {changes.map(group => (
        <fieldset key={group.label} className="min-w-0">
          <legend className="mb-1 text-sm font-medium">{group.label}</legend>
          <div className={group.fields.includes("notes") || group.fields.includes("startedAtISO")
            ? "grid gap-2 sm:grid-cols-2" : "grid grid-cols-2 gap-2"}>
            {(["saved", "draft"] as const).map(source => (
              <label key={source} className="grid min-h-12 min-w-0 cursor-pointer content-start grid-cols-[auto_minmax(0,1fr)] items-center gap-x-1.5 rounded-lg border p-2 sm:p-3 has-checked:border-primary has-checked:bg-muted">
                <input
                  className="size-4 accent-primary"
                  type="radio" name={group.label} checked={choice(group) === source}
                  onChange={() => setChoices({ ...choices, [group.label]: source })}
                />
                <span className="text-xs text-muted-foreground">
                  {source === "saved" ? "Saved" : "Your draft"}
                </span>
                <span className="col-span-full min-w-0 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {group.display(source === "saved" ? saved : draft) ?? "Blank"}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      ))}
      <Button type="button" className="min-h-11 scroll-mb-24" disabled={changes.some(g => !choice(g))} onClick={review}>
        Review in form
      </Button>
    </section>
  );
}
