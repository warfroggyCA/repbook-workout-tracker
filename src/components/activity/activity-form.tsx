"use client";

import Link from "next/link";
import {
  useMemo,
  useState,
  useSyncExternalStore,
  useEffect,
  useRef,
} from "react";
import { createClientUuid } from "@/lib/client-uuid";
import { withDocumentActionDeadline } from "@/lib/deployment-recovery";
import { ActivityConflict } from "./activity-conflict";
import { useRouter } from "next/navigation";
import { createActivity, updateActivity } from "@/app/actions/activities";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RepeatedTimeChoice } from "@/components/ui/repeated-time-choice";
import { Textarea } from "@/components/ui/textarea";
import {
  ACTIVITY_INTENSITIES,
  ACTIVITY_TYPES,
  activityUsesSpeed,
  resolveActivityStart,
  formatActivityPace,
  formatActivitySpeed,
  formatDateTimeLocalInZone,
  parseActivityDurationParts,
  type ActivityFields,
  type ActivityReview,
  type ActivityIntensity,
  type ActivityType,
  type DistanceUnit,
  type ElevationUnit,
} from "@/lib/activities";
import {
  buildActivityHistoryHref,
  type HistoryContext,
} from "@/lib/history-navigation";
import type { RecentActivityPreset } from "@/services/activities";

type ActivityFormProps = {
  initialCalendarDate?: string;
  recentPresets?: RecentActivityPreset[];
  newActivityHistoryContext?: HistoryContext;
  successHref?: string;
  cancelHref?: string;
} & ({ activityId: string; review: ActivityReview } | { activityId?: never; review?: never });

type Draft = { review: ActivityReview; values: ActivityFields; reconciled?: boolean };
type Submission = { input: ActivityFields; key: string };

function nowForDateTimeInput() {
  return formatDateTimeLocalInZone(
    new Date(),
    Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
  );
}

function optionalNumber(value: string) {
  return value.trim() ? Number(value) : null;
}

const selectClassName =
  "h-9 w-full rounded-lg border border-input bg-background px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";
const subscribeToHydration = () => () => undefined;
const getClientHydrationSnapshot = () => true;
const getServerHydrationSnapshot = () => false;

export function ActivityForm(props: ActivityFormProps) {
  // A route refresh must never give older form fields a newer revision.
  const [draft, setDraft] = useState<Draft | undefined>(() => props.review
    ? { review: props.review, values: props.review.values }
    : undefined);
  const hydrated = useSyncExternalStore(
    subscribeToHydration,
    getClientHydrationSnapshot,
    getServerHydrationSnapshot
  );

  if (!hydrated) {
    return (
      <div className="flex min-h-96 items-center justify-center text-sm text-muted-foreground">
        Preparing activity form…
      </div>
    );
  }

  return (
    <ActivityFormFields
      key={draft?.review.revision}
      {...props}
      draft={draft}
      onReview={setDraft}
    />
  );
}

function ActivityFormFields({
  activityId,
  draft,
  onReview,
  initialCalendarDate,
  recentPresets = [],
  newActivityHistoryContext,
  successHref,
  cancelHref = "/history",
}: ActivityFormProps & { draft?: Draft; onReview: (draft: Draft) => void }) {
  const router = useRouter();
  const initialValues = draft?.values;
  const [activityType, setActivityType] = useState<ActivityType>(
    initialValues?.activityType ?? "walk"
  );
  const [title, setTitle] = useState(initialValues?.title ?? "");
  const [initialStartedAtLocal] = useState(() => initialValues
    ? formatDateTimeLocalInZone(
        new Date(initialValues.startedAtISO),
        initialValues.timezone,
      )
    : nowForDateTimeInput());
  const [startedDate, setStartedDate] = useState(
    initialCalendarDate ?? initialStartedAtLocal.slice(0, 10),
  );
  const [startedTime, setStartedTime] = useState(
    initialCalendarDate && !initialValues
      ? ""
      : initialStartedAtLocal.slice(11),
  );
  const [timezone] = useState(() =>
    initialValues?.timezone ?? (Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"),
  );
  const [offsetChoice, setOffsetChoice] = useState<"earlier" | "later" | null>(null);
  const start = useMemo(() => resolveActivityStart(
    `${startedDate}T${startedTime}`,
    timezone,
    initialValues?.startedAtISO,
  ), [startedDate, startedTime, timezone, initialValues?.startedAtISO]);
  const [durationMinutes, setDurationMinutes] = useState(() =>
    initialValues
      ? String(Math.floor(initialValues.durationSeconds / 60))
      : "",
  );
  const [durationSecondsPart, setDurationSecondsPart] = useState(() =>
    initialValues
      ? String(initialValues.durationSeconds % 60)
      : "",
  );
  const [distanceValue, setDistanceValue] = useState(
    initialValues?.distanceValue == null
      ? ""
      : String(initialValues.distanceValue)
  );
  const [distanceUnit, setDistanceUnit] = useState<DistanceUnit>(
    initialValues?.distanceUnit ?? "km"
  );
  const [intensity, setIntensity] = useState<ActivityIntensity | "">(
    initialValues?.intensity ?? ""
  );
  const [elevationValue, setElevationValue] = useState(
    initialValues?.elevationValue == null
      ? ""
      : String(initialValues.elevationValue)
  );
  const [elevationUnit, setElevationUnit] = useState<ElevationUnit>(
    initialValues?.elevationUnit ?? "m"
  );
  const [heartRate, setHeartRate] = useState(
    initialValues?.averageHeartRateBpm == null
      ? ""
      : String(initialValues.averageHeartRateBpm)
  );
  const [energy, setEnergy] = useState(
    initialValues?.energyKcal == null
      ? ""
      : String(initialValues.energyKcal)
  );
  const [notes, setNotes] = useState(initialValues?.notes ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [savedHref, setSavedHref] = useState<string | null>(null);
  const [retry, setRetry] = useState<Submission | null>(null);
  const [conflict, setConflict] = useState<Draft | null>(null);
  const inFlight = useRef(false);
  const notice = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    notice.current?.focus({ preventScroll: true });
    notice.current?.scrollIntoView({ block: "center" });
  }, [error]);

  const pacePreview = useMemo(() => {
    const durationSeconds = parseActivityDurationParts(
      durationMinutes,
      durationSecondsPart,
    );
    const distance = Number(distanceValue);
    if (durationSeconds == null || !(distance > 0)) return null;
    const distanceKm = distanceUnit === "mi" ? distance * 1.609344 : distance;
    const secondsPerKm = durationSeconds / distanceKm;
    return activityUsesSpeed(activityType)
      ? formatActivitySpeed(secondsPerKm)
      : formatActivityPace(secondsPerKm);
  }, [
    activityType,
    distanceUnit,
    distanceValue,
    durationMinutes,
    durationSecondsPart,
  ]);

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || conflict || savedHref) return;
    setError(null);
    if (retry) {
      void save(retry);
      return;
    }
    if (!start) {
      setError("Choose a valid activity date and time.");
      return;
    }
    if (start.outcome === "nonexistent") {
      setError(`This time does not exist in ${timezone}. Choose another start time.`);
      return;
    }
    const startedAt = start.outcome === "unique" ? start.instant : offsetChoice && start[offsetChoice];
    if (!startedAt) {
      setError("Choose the earlier or later start time.");
      return;
    }
    const durationSeconds = parseActivityDurationParts(
      durationMinutes,
      durationSecondsPart,
    );
    if (durationSeconds == null) {
      setError(
        "Enter a duration between 1 second and 7 days. Seconds must be from 0 to 59.",
      );
      return;
    }

    const input: ActivityFields = {
      activityType,
      title: title.trim() || null,
      startedAtISO: startedAt.toISOString(),
      timezone,
      durationSeconds,
      distanceValue: optionalNumber(distanceValue),
      distanceUnit,
      intensity: intensity || null,
      elevationValue: optionalNumber(elevationValue),
      elevationUnit,
      averageHeartRateBpm: optionalNumber(heartRate),
      energyKcal: optionalNumber(energy),
      notes: notes.trim() || null,
    };

    try {
      void save({ input, key: createClientUuid() });
    } catch {
      setError("This browser couldn’t start a secure save. Try again in a secure browser window.");
    }
  }

  async function save(attempt: Submission) {
    if (activityId && !draft) {
      setError("Reopen this activity to check the latest details before editing.");
      return;
    }
    inFlight.current = true;
    setPending(true);
    try {
      const result = await withDocumentActionDeadline(
        activityId && draft
          ? updateActivity(activityId, attempt.input, {
              expectedRevision: draft.review.revision, clientMutationId: attempt.key,
            })
          : createActivity(attempt.input, attempt.key),
      );
      if (!result.ok) {
        setRetry(result.uncertain ? attempt : null);
        if (result.conflict) {
          setConflict({ review: result.conflict, values: attempt.input });
        } else {
          setError(result.reason);
        }
        return;
      }
      const href = successHref ?? (newActivityHistoryContext
        ? buildActivityHistoryHref(result.id, newActivityHistoryContext)
        : `/activity/${result.id}`);
      setSavedHref(href);
      router.push(href);
      router.refresh();
    } catch {
      setRetry(attempt);
      setError("We couldn’t confirm the save. Retrying keeps the same details.");
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  if (savedHref) {
    return (
      <p role="status">
        Activity saved. <Link href={savedHref} className="underline">Open activity</Link>
      </p>
    );
  }

  const fields = (
    <fieldset disabled={pending || !!retry || !!conflict} className="flex min-w-0 flex-col gap-6">
      {recentPresets.length > 0 && !activityId && (
        <section aria-labelledby="recent-activity-presets-heading">
          <p id="recent-activity-presets-heading" className="text-sm font-medium">
            Start from a recent activity
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {recentPresets.map((preset) => (
              <Button
                key={`${preset.activityType}:${preset.title.toLocaleLowerCase()}`}
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setActivityType(preset.activityType);
                  setTitle(preset.title);
                }}
              >
                {preset.title}
              </Button>
            ))}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            A shortcut copies only the activity type and title. Enter the date,
            time, duration, and measurements for this activity.
          </p>
        </section>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-2">
          <Label htmlFor="activity-type">Activity type</Label>
          <select
            id="activity-type"
            className={selectClassName}
            value={activityType}
            onChange={(event) => setActivityType(event.target.value as ActivityType)}
          >
            {ACTIVITY_TYPES.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="activity-title">Title (optional)</Label>
          <Input
            id="activity-title"
            value={title}
            maxLength={120}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Power walk, waterfront route…"
          />
        </div>
        <fieldset className="flex min-w-0 flex-col gap-2">
          <legend className="text-sm font-medium">Date and start time</legend>
          <div className="grid grid-cols-2 gap-2">
            <div className="flex min-w-0 flex-col gap-1.5">
              <Label htmlFor="activity-started-date">Date</Label>
              <Input
                id="activity-started-date"
                type="date"
                required
                value={startedDate}
                onChange={(event) => {
                  setStartedDate(event.target.value);
                  setOffsetChoice(null);
                  setError(null);
                }}
              />
            </div>
            <div className="flex min-w-0 flex-col gap-1.5">
              <Label htmlFor="activity-started-time">Start time</Label>
              <Input
                id="activity-started-time"
                type="time"
                required
                value={startedTime}
                onChange={(event) => {
                  setStartedTime(event.target.value);
                  setOffsetChoice(null);
                  setError(null);
                }}
              />
            </div>
          </div>
          <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
            {initialCalendarDate && !initialValues && "Enter the start time for the selected date. "}
            {initialValues ? "Recorded time zone" : "Time zone"} · {timezone}
          </p>
          {start?.outcome === "ambiguous" && (
            <RepeatedTimeChoice
              label="Activity start time"
              value={offsetChoice}
              onChange={(choice) => {
                setOffsetChoice(choice);
                setError(null);
              }}
            />
          )}
        </fieldset>
        <fieldset className="flex min-w-0 flex-col gap-2">
          <legend className="text-sm font-medium">Duration</legend>
          <div className="grid grid-cols-2 gap-2">
            <div className="flex min-w-0 flex-col gap-1.5">
              <Label htmlFor="activity-duration-minutes">Minutes</Label>
              <Input
                id="activity-duration-minutes"
                type="text"
                inputMode="numeric"
                maxLength={5}
                pattern="[0-9]*"
                required
                aria-describedby="activity-duration-help"
                value={durationMinutes}
                onChange={(event) => setDurationMinutes(event.target.value)}
                placeholder="42"
              />
            </div>
            <div className="flex min-w-0 flex-col gap-1.5">
              <Label htmlFor="activity-duration-seconds">Seconds</Label>
              <Input
                id="activity-duration-seconds"
                type="text"
                inputMode="numeric"
                maxLength={2}
                pattern="[0-9]*"
                aria-describedby="activity-duration-help"
                value={durationSecondsPart}
                onChange={(event) => setDurationSecondsPart(event.target.value)}
                placeholder="30"
              />
            </div>
          </div>
          <p id="activity-duration-help" className="text-xs text-muted-foreground">
            Enter minutes and seconds separately. Leave seconds blank for whole minutes.
          </p>
        </fieldset>
        <div className="flex flex-col gap-2">
          <Label htmlFor="activity-distance">Distance (optional)</Label>
          <div className="flex gap-2">
            <Input
              id="activity-distance"
              type="number"
              inputMode="decimal"
              min={0.01}
              max={10_000}
              step="any"
              value={distanceValue}
              onChange={(event) => setDistanceValue(event.target.value)}
              placeholder="3.5"
            />
            <select
              aria-label="Distance unit"
              className={`${selectClassName} w-24`}
              value={distanceUnit}
              onChange={(event) => setDistanceUnit(event.target.value as DistanceUnit)}
            >
              <option value="km">km</option>
              <option value="mi">mi</option>
            </select>
          </div>
          {pacePreview && (
            <p className="text-xs font-medium text-primary">
              Average {activityUsesSpeed(activityType) ? "speed" : "pace"}: {pacePreview}
            </p>
          )}
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="activity-intensity">Intensity (optional)</Label>
          <select
            id="activity-intensity"
            className={selectClassName}
            value={intensity}
            onChange={(event) =>
              setIntensity(event.target.value as ActivityIntensity | "")
            }
          >
            <option value="">Not recorded</option>
            {ACTIVITY_INTENSITIES.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="activity-elevation">Elevation gain (optional)</Label>
          <div className="flex gap-2">
            <Input
              id="activity-elevation"
              type="number"
              inputMode="decimal"
              min={0}
              max={100_000}
              step="any"
              value={elevationValue}
              onChange={(event) => setElevationValue(event.target.value)}
              placeholder="120"
            />
            <select
              aria-label="Elevation unit"
              className={`${selectClassName} w-24`}
              value={elevationUnit}
              onChange={(event) => setElevationUnit(event.target.value as ElevationUnit)}
            >
              <option value="m">m</option>
              <option value="ft">ft</option>
            </select>
          </div>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="activity-heart-rate">Average heart rate (optional)</Label>
          <Input
            id="activity-heart-rate"
            type="number"
            inputMode="numeric"
            min={20}
            max={260}
            step={1}
            value={heartRate}
            onChange={(event) => setHeartRate(event.target.value)}
            placeholder="116 bpm"
          />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="activity-energy">Energy (optional)</Label>
          <div className="relative">
            <Input
              id="activity-energy"
              type="number"
              inputMode="decimal"
              min={0.1}
              max={100_000}
              step="any"
              className="pr-12"
              value={energy}
              onChange={(event) => setEnergy(event.target.value)}
              placeholder="280"
            />
            <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs text-muted-foreground">
              kcal
            </span>
          </div>
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <Label htmlFor="activity-notes">Notes (optional)</Label>
        <Textarea
          id="activity-notes"
          value={notes}
          maxLength={4_000}
          onChange={(event) => setNotes(event.target.value)}
          rows={4}
          placeholder="Route, weather, effort, how you felt…"
        />
      </div>
    </fieldset>
  );

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-6">
      {!error && draft?.reconciled && (
        <p tabIndex={-1} ref={notice} role="status" className="rounded-lg bg-muted p-3 text-sm">
          Your choices are in the form. Check the details, then save your changes.
        </p>
      )}
      {draft?.review.measurementWarning && (
        <p className="rounded-lg bg-muted p-3 text-sm">
          Some original measurements are missing or don’t match. Check the metric values shown.
          Only change a measurement if you want to replace it.
        </p>
      )}
      {fields}
      {conflict && draft && (
        <ActivityConflict
          original={draft.review.values}
          saved={conflict.review.values}
          draft={conflict.values}
          onReview={(values) => onReview({ review: conflict.review, values, reconciled: true })}
        />
      )}
      {error && (
        <p
          ref={notice}
          tabIndex={-1}
          role="alert"
          className={retry
            ? "rounded-lg border bg-muted px-3 py-2 text-sm"
            : "rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive"}
        >
          {error}
          {retry && (
            <Link className="mt-1 block py-2 font-medium underline" href="/history" target="_blank" rel="noopener">
              Open History in a new tab
            </Link>
          )}
        </p>
      )}

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        {retry && (
          <Button
            type="button"
            className="min-h-11"
            variant="outline"
            disabled={pending}
            onClick={() => {
              setRetry(null);
              setError("Your draft is editable again. Check History before saving a new copy.");
            }}
          >
            Edit draft after checking History
          </Button>
        )}
        <Button
          render={<Link href={cancelHref} />}
          nativeButton={false}
          type="button"
          variant="outline"
        >
          Cancel
        </Button>
        {!conflict && (
          <Button type="submit" className="min-h-11" disabled={pending}>
            {pending ? "Saving…" : retry ? "Retry save" : activityId ? "Save changes" : "Record activity"}
          </Button>
        )}
      </div>
    </form>
  );
}
