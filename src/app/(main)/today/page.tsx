import { DayMuscleSummary } from "@/components/muscle-map/day-muscle-summary";
import { programMuscleWork } from "@/lib/muscle-coverage";
import { templatePresentationSource } from "@/services/program-presentation";
import { randomUUID } from "node:crypto";
import Link from "next/link";
import { redirect } from "next/navigation";
import {
  AlertCircle,
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Play,
} from "lucide-react";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/user";
import { getTodayPageData, type TodayData } from "@/services/today";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
} from "@/components/ui/card";
import { formatRecordedLocalDate, formatRelativeLocalDate } from "@/lib/dates";
import { localDateDifference } from "@/lib/workout-calendar";
import { ExerciseFamilyIcon } from "@/components/exercises/exercise-family-icon";
import { FroggyFormDemoProvider, FroggyFormDemoTrigger } from "@/components/exercises/froggy-form-demo";
import { WorkoutStartForm } from "@/components/session/workout-start-form";
import { hasProgrammedWarmupActions } from "@/lib/warmup";
import { ActiveWorkoutDiscard } from "@/components/session/active-workout-actions";
import { ResumeWorkoutStatus } from "@/components/dashboard/resume-workout-status";
import { occurrenceTitle, occurrencePrescription, resumeUpNext } from "@/lib/resume-workout-position";
import { nextActionableOccurrence } from "@/lib/session-occurrences";
import { ScheduledEventActions } from "@/components/program/scheduled-event-actions";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@/components/ui/alert";
import { acceptanceWorkoutNow } from "@/lib/acceptance-workout-clock";
import { WorkoutEquipmentPreflight } from "@/components/dashboard/workout-equipment-preflight";
import { resolveTemplatePreparationEquipmentProjection } from "@/services/session-equipment-requirements";
import { TodayAddMenu } from "@/components/dashboard/today-add-menu";
import { TodayQuickLog } from "@/components/dashboard/today-quick-log";
import { AthleteInsight } from "@/components/insights/athlete-insight";
import {
  buildPendingDecisionInsight,
  selectAthleteInsight,
  type AthleteInsightCandidate,
} from "@/lib/athlete-insights";

const primaryActionClass =
  "h-auto min-h-12 w-full whitespace-normal bg-action py-3 text-center text-base font-bold leading-tight text-action-foreground hover:bg-action/90";

function ScheduleDate({ date, today }: { date: string; today: string }) {
  const relative = formatRelativeLocalDate(date, today);
  const nearby = Math.abs(localDateDifference(date, today)) < 7;
  return (
    <time dateTime={date} className="font-medium text-foreground">
      {nearby ? `${relative} · ${formatRecordedLocalDate(date)}` : relative}
    </time>
  );
}

function scheduledEventDescription(event: NonNullable<TodayData["schedule"]>["nextEvent"]) {
  if (!event) return "";
  if (event.kind === "cardio" && event.intentSnapshot.kind === "cardio") {
    const duration = event.intentSnapshot.durationMinutes.min === event.intentSnapshot.durationMinutes.max
      ? `${event.intentSnapshot.durationMinutes.min} minutes`
      : `${event.intentSnapshot.durationMinutes.min}–${event.intentSnapshot.durationMinutes.max} minutes`;
    return [event.intentSnapshot.modality, duration, event.intentSnapshot.intensity]
      .filter(Boolean)
      .join(" · ");
  }
  return event.kind === "recovery"
    ? "Intentional recovery day"
    : event.kind === "rest"
      ? "Intentional rest day"
      : "Scheduled resistance workout";
}

function ProgramDecisionStatus({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <Link
      href="/coach"
      aria-label={`Program decision status: ${count} change${
        count === 1 ? "" : "s"
      } need${count === 1 ? "s" : ""} review. Open Review and decisions.`}
      className="flex min-h-11 items-center gap-2 rounded-xl border bg-muted/35 px-3 py-2 outline-none hover:bg-muted/65 focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <AlertCircle className="size-4 shrink-0 text-amber-700 dark:text-amber-400" />
      <span className="min-w-0 flex-1 text-xs font-medium leading-snug">
        {count} Program change{count === 1 ? "" : "s"} pending
      </span>
    </Link>
  );
}

function TodayDecisionSignal({
  insight,
  pendingCount,
}: {
  insight: AthleteInsightCandidate | null;
  pendingCount: number;
}) {
  return insight ? (
    <AthleteInsight insight={insight} compact />
  ) : (
    <ProgramDecisionStatus count={pendingCount} />
  );
}

export default async function TodayPage({
  searchParams,
}: {
  searchParams: Promise<{
    program?: string;
    start?: string;
    compiler?: string;
    preview?: string;
  }>;
}) {
  const query = await searchParams;
  const user = await getCurrentUser();
  const db = await getDb();
  const now = acceptanceWorkoutNow("finish")?.() ?? new Date();
  const { today, pendingRecs } =
    await getTodayPageData(db, user.id, user.profile.timezone, now);

  if (!today) redirect("/setup");

  const muscleWork = programMuscleWork({
    days: today.allTemplates.map(templatePresentationSource),
  });

  // Server-issued identity keeps the HTML form, pre-hydration submission, and
  // hydrated retries on one exact Start intent.
  const startRequestKey = randomUUID();
  const previewTemplate = query.preview
    ? (today.allTemplates.find(
        ({ template }) => template.id === query.preview,
      ) ?? null)
    : null;
  const isAlternatePreview =
    previewTemplate != null &&
    previewTemplate.template.id !== today.nextTemplate?.template.id;
  const scheduledAlternateBlocked =
    isAlternatePreview && today.schedule != null;
  const selectedTemplate = previewTemplate ?? today.nextTemplate;
  const slots = selectedTemplate?.slots;
  const plannedSets = slots?.length && slots.every(({ prescription }) =>
    prescription != null && Number.isSafeInteger(prescription.sets) && prescription.sets > 0
  ) ? slots.reduce((total, { prescription }) => total + prescription!.sets, 0) : null;
  const lastDone = selectedTemplate
    ? today.lastDoneByTemplateId[selectedTemplate.template.id]
    : null;
  const gap = today.daysSinceLastSession;
  const alternateTemplates = today.allTemplates.filter(
    (template) => template.template.id !== today.nextTemplate?.template.id
  );
  const activeTimingNeedsReview =
    today.inProgressTiming?.reviewRequired ?? false;
  const equipmentPreflight =
    selectedTemplate &&
    !today.inProgressSessionId &&
    !scheduledAlternateBlocked
    ? await resolveTemplatePreparationEquipmentProjection(
        db,
        user.id,
        selectedTemplate.template.id,
      )
    : null;
  const todayInsight = selectAthleteInsight(
    pendingRecs.map((recommendation) =>
      buildPendingDecisionInsight({
        ...recommendation,
        exerciseName: recommendation.exercise?.name ?? null,
      }),
    ),
    { placement: "today" },
  );

  return (
    <main
      data-ui-core-surface="today"
      className="athlete-workflow one-next-today mx-auto flex max-w-5xl flex-col gap-3 px-4 py-0 sm:gap-4 sm:p-6 lg:p-8"
    >
      <header className="one-next-arrive">
        <div className="one-next-arrive-meta"><h1 className="ui-page-title">Today</h1><time dateTime={today.currentLocalDate}>{new Intl.DateTimeFormat("en", { weekday: "short", day: "numeric", month: "short", timeZone: user.profile.timezone }).format(now)}</time></div>
      </header>

      {query.program === "updated" && (
        <Alert>
          <AlertCircle className="size-4" />
          <AlertTitle>Your Program was updated</AlertTitle>
          <AlertDescription>
            Today has refreshed to the current version. Review the workout below
            before starting.
          </AlertDescription>
        </Alert>
      )}
      {query.compiler === "active" && (
        <Alert>
          <AlertCircle className="size-4" />
          <AlertTitle>A workout is already active</AlertTitle>
          <AlertDescription>
            The reviewed proposal was not started. Resume or finish the active workout first.
          </AlertDescription>
        </Alert>
      )}

      {query.preview && !previewTemplate && (
        <Alert>
          <AlertCircle className="size-4" />
          <AlertTitle>That Program day is no longer available</AlertTitle>
          <AlertDescription>
            Your current Program is shown below. Choose another day again if
            you still want a different workout.
          </AlertDescription>
        </Alert>
      )}

      {query.start === "retry" && (
        <Alert>
          <AlertCircle className="size-4" />
          <AlertTitle>Workout not started</AlertTitle>
          <AlertDescription>
            The workout could not be created completely. Nothing was saved — try
            again.
          </AlertDescription>
        </Alert>
      )}

      {query.start === "active" && (
        <Alert>
          <AlertCircle className="size-4" />
          <AlertTitle>A workout is already active</AlertTitle>
          <AlertDescription>
            The workout you requested was not started. Resume or finish the
            active workout first.
          </AlertDescription>
        </Alert>
      )}

      <section aria-label="Today’s current decision">
        {today.inProgressSessionId ? (
          <Card
            data-testid="today-decision"
            size="sm"
            className="ui-surface shadow-none"
            data-ui-surface={activeTimingNeedsReview ? "attention" : "selected"}
          >
            <CardHeader className="gap-1 sm:gap-1.5">
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <p className={
                  activeTimingNeedsReview
                    ? "ui-metadata text-amber-800 dark:text-amber-300"
                    : "ui-metadata hidden text-primary sm:block"
                }>
                  {activeTimingNeedsReview
                    ? "Workout needs attention"
                    : "Active workout"}
                </p>
                <span
                  data-testid="today-program-label"
                  className={activeTimingNeedsReview
                    ? "max-w-full break-words rounded-full bg-muted px-2.5 py-1 text-xs font-medium leading-tight text-muted-foreground"
                    : "max-w-full break-words text-xs font-medium leading-tight text-muted-foreground"}
                >
                  {today.programName}
                </span>
              </div>
              <h2 className="ui-section-title">
                {today.inProgressSessionName ?? "Workout in progress"}
              </h2>
              <CardDescription className="text-xs leading-snug sm:text-sm sm:leading-relaxed">
                {today.inProgressSessionStartedAtISO && (
                  <span className="hidden sm:inline">
                    {`Started ${new Intl.DateTimeFormat("en-CA", {
                      dateStyle: "medium",
                      timeStyle: "short",
                      timeZone: user.profile.timezone,
                    })
                      .format(new Date(today.inProgressSessionStartedAtISO))
                      .replace(/\.$/, "")}. `}
                  </span>
                )}
                <span className="sm:hidden">
                  Your saved sets and notes are kept.
                </span>
                <span className="hidden sm:inline">
                  You can return to an unfinished workout. Your saved sets and notes will still be here.
                </span>
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-2 sm:gap-3">
              {activeTimingNeedsReview && today.inProgressTiming && (
                <div
                  role="status"
                  data-testid="stale-workout-timing"
                  className="ui-state px-3 py-2.5 text-sm"
                  data-ui-state="attention"
                >
                  <p className="font-medium">
                    Timing needs review · wall clock {today.inProgressTiming.wallClockLabel}
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                    Check the interruption to see your active time. The original start time is saved.
                  </p>
                </div>
              )}
              <Button
                render={<Link href={`/session/${today.inProgressSessionId}`} />}
                nativeButton={false}
                size="lg"
                className={primaryActionClass}
                data-ui-primary-action="true"
              >
                <Play className="size-4" /> Resume workout
              </Button>
              <ResumeWorkoutStatus
                ownerId={user.id}
                positionVersion={randomUUID()}
                sessionId={today.inProgressSessionId}
                upNext={(() => {
                  const next = nextActionableOccurrence(
                    today.inProgressOccurrences,
                  );
                  return next ? resumeUpNext(next) : null;
                })()}
              />
              {activeTimingNeedsReview && (
                <Button
                  render={
                    <Link
                      href={`/session/${today.inProgressSessionId}?reviewTiming=1`}
                    />
                  }
                  nativeButton={false}
                  variant="outline"
                  size="lg"
                  className="h-auto min-h-12 w-full whitespace-normal py-3 text-center text-base leading-tight"
                >
                  Review timing &amp; finish
                </Button>
              )}
              <ProgramDecisionStatus count={pendingRecs.length} />
              <ActiveWorkoutDiscard
                ownerId={user.id}
                sessionId={today.inProgressSessionId}
                sessionName={today.inProgressSessionName ?? "this workout"}
              />
              {today.inProgressOccurrences.length > 0 && (
                <details className="rounded-xl border bg-muted/25">
                  <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 rounded-xl px-3 py-2 text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
                    <span>
                      Workout steps · {today.inProgressOccurrences.filter(
                        (occurrence) => occurrence.outcome !== "pending",
                      ).length}
                      /{today.inProgressOccurrences.length} resolved
                    </span>
                    <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
                  </summary>
                  <ol className="max-h-72 space-y-2 overflow-y-auto border-t p-3">
                    {today.inProgressOccurrences.map((occurrence) => {
                      const prescription = occurrencePrescription(occurrence);
                      return (
                        <li
                          key={occurrence.id}
                          className="rounded-lg border bg-background px-3 py-2 text-sm"
                        >
                          <div className="flex items-start justify-between gap-3">
                            <span className="font-medium">
                              {occurrenceTitle(occurrence)}
                            </span>
                            <span className="shrink-0 capitalize text-muted-foreground">
                              {occurrence.outcome.replaceAll("_", " ")}
                            </span>
                          </div>
                          {prescription && (
                            <p className="mt-1 text-xs text-muted-foreground">
                              {prescription}
                            </p>
                          )}
                        </li>
                      );
                    })}
                  </ol>
                </details>
              )}
            </CardContent>
          </Card>
        ) : selectedTemplate ? (
          <div className="flex flex-col gap-3">
            <Card
              data-testid="today-decision"
              size="sm"
              className="ui-surface shadow-none"
              data-ui-surface="selected"
            >
              <CardHeader className="min-w-0 gap-3">
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                  <p className="ui-metadata [overflow-wrap:anywhere] text-primary">
                    {isAlternatePreview
                      ? "Workout preview"
                      : today.schedule?.nextEvent
                        ? `Scheduled · ${today.schedule.nextEvent.phaseName}`
                        : "Next in your Program"}
                  </p>
                  <span
                    data-testid="today-program-label"
                    className="max-w-full text-xs font-medium leading-snug text-muted-foreground [overflow-wrap:anywhere]"
                  >
                    {today.programName}
                  </span>
                </div>
                <div className="flex min-w-0 items-center gap-3">
                  <DayMuscleSummary
                    dayId={selectedTemplate.template.lineageId}
                    dayName={selectedTemplate.template.name}
                    work={muscleWork}
                  />
                  <div className="min-w-0 flex-1">
                    <h2 className="ui-section-title [overflow-wrap:anywhere]">
                      {selectedTemplate.template.name}
                    </h2>
                    <CardDescription className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-sm tabular-nums">
                      <span>{selectedTemplate.slots.length} exercise{selectedTemplate.slots.length === 1 ? "" : "s"}</span>
                      {plannedSets != null && (
                        <span>{plannedSets} working set{plannedSets === 1 ? "" : "s"}</span>
                      )}
                    </CardDescription>
                  </div>
                </div>
                {!isAlternatePreview && today.schedule?.nextEvent && (
                  <p className="text-sm text-muted-foreground">
                    Scheduled for <ScheduleDate date={today.schedule.nextEvent.currentLocalDate} today={today.currentLocalDate} />
                  </p>
                )}
                {lastDone && (
                  <p className="text-sm text-muted-foreground">
                    Last completed {formatRelativeLocalDate(lastDone, today.currentLocalDate)}
                  </p>
                )}
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                {isAlternatePreview && !scheduledAlternateBlocked && (
                  <p className="text-sm text-muted-foreground">
                    Nothing starts until you choose Start workout.
                  </p>
                )}
                {scheduledAlternateBlocked && (
                  <p className="rounded-lg border bg-muted/35 px-3 py-2.5 text-sm text-muted-foreground">
                    This Program is following a schedule. Change or skip the
                    scheduled event before starting a different routine.
                  </p>
                )}
                {gap != null && gap >= 7 && (
                  <p className="rounded-lg bg-muted px-3 py-2.5 text-sm text-muted-foreground">
                    {gap} days since your last workout. Start around 10% lighter
                    than usual and settle back into the movements.
                  </p>
                )}
                {!scheduledAlternateBlocked && (
                  <WorkoutEquipmentPreflight projection={equipmentPreflight} />
                )}
                {!scheduledAlternateBlocked && (
                  <WorkoutStartForm
                    templateId={selectedTemplate.template.id}
                    startRequestKey={startRequestKey}
                    fallbackTimezone={user.profile.timezone}
                    retryLabel={selectedTemplate.template.name}
                    hasProgrammedWarmups={hasProgrammedWarmupActions({
                      dayWarmupItems: selectedTemplate.template.warmupItems,
                      exerciseWarmupSets: selectedTemplate.slots.map(
                        ({ slot }) => slot.warmupSets,
                      ),
                    })}
                    buttonClassName={primaryActionClass}
                    scheduledStart={
                      !isAlternatePreview && today.schedule?.nextEvent?.kind === "resistance"
                        ? {
                            scheduledProgramEventId: today.schedule.nextEvent.id,
                            expectedEventRevision: today.schedule.nextEvent.revision,
                            programScheduleVersionId: today.schedule.scheduleVersionId,
                            programScheduleVersionHash: today.schedule.scheduleVersionHash,
                          }
                        : undefined
                    }
                  >
                    <Play className="size-4" />
                    {isAlternatePreview ? "Start workout" : "Train as planned"}
                  </WorkoutStartForm>
                )}
                {isAlternatePreview && (
                  <Button
                    render={<Link href="/today" />}
                    nativeButton={false}
                    variant="outline"
                    className="min-h-11 w-full"
                  >
                    <ArrowLeft className="size-4" /> Back to today&apos;s plan
                  </Button>
                )}
                <TodayDecisionSignal
                  insight={todayInsight}
                  pendingCount={pendingRecs.length}
                />
                {!isAlternatePreview && today.schedule?.nextEvent && (
                  <details className="rounded-xl border bg-muted/20 p-3">
                    <summary className="min-h-11 cursor-pointer text-sm font-medium">Change this scheduled event</summary>
                    <div className="mt-3">
                      <ScheduledEventActions
                        key={`${today.schedule.nextEvent.id}/${today.schedule.nextEvent.revision}`}
                        eventId={today.schedule.nextEvent.id}
                        revision={today.schedule.nextEvent.revision}
                        eventKind={today.schedule.nextEvent.kind}
                        scheduleKind={today.schedule.nextEvent.scheduleKind}
                        currentLocalDate={today.schedule.nextEvent.currentLocalDate}
                        allowComplete={false}
                      />
                    </div>
                  </details>
                )}
                <details
                  open={isAlternatePreview}
                  data-testid="planned-exercise-preview"
                  className="group/preview border-t pt-1"
                >
                  <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 rounded-lg px-1 text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
                    {isAlternatePreview
                      ? "Planned exercises"
                      : "Preview planned exercises"}{" "}
                    ({selectedTemplate.slots.length})
                    <ChevronDown className="size-4 shrink-0 text-muted-foreground group-open/preview:rotate-180" />
                  </summary>
                  <ul className="mt-1 flex flex-col divide-y">
                    {selectedTemplate.slots.map(
                      ({ slot, exercise, prescription }) => (
                        <li
                          key={slot.id}
                          className="flex min-w-0 items-center gap-3 py-2.5"
                        >
                          <FroggyFormDemoProvider
                            demo={exercise.formDemo}
                            exerciseId={exercise.id}
                            presentation="dialog"
                          >
                            <FroggyFormDemoTrigger>
                              <ExerciseFamilyIcon
                                family={exercise.family}
                                exerciseName={exercise.name}
                                movementPattern={exercise.movementPattern}
                                className="size-11 rounded-full bg-muted/65 text-muted-foreground"
                              />
                            </FroggyFormDemoTrigger>
                          </FroggyFormDemoProvider>
                          <div className="flex min-w-0 flex-1 flex-col gap-0.5 [overflow-wrap:anywhere] sm:flex-row sm:flex-wrap sm:items-baseline sm:justify-between sm:gap-x-4">
                            <span className="font-medium">{exercise.name}</span>
                            {prescription ? (
                              <span className="text-sm tabular-nums text-muted-foreground">
                                {prescription.sets} × {prescription.timedPrescription
                                  ? `${prescription.timedPrescription.minSeconds}–${prescription.timedPrescription.maxSeconds} sec/side`
                                  : `${prescription.repRangeMin}–${prescription.repRangeMax}`}
                                {prescription.targetLoad != null
                                  ? ` · ${prescription.targetLoad} ${prescription.targetLoadUnit ?? "unit missing"}`
                                  : ""}
                              </span>
                            ) : (
                              <span className="text-sm text-muted-foreground">Target unavailable</span>
                            )}
                          </div>
                        </li>
                      ),
                    )}
                  </ul>
                </details>
              </CardContent>
            </Card>

            {!isAlternatePreview && alternateTemplates.length > 0 && (
              <details
                data-testid="alternate-program-days"
                data-ui-surface="inset"
                className="ui-surface group/days"
              >
                <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 rounded-2xl px-4 py-3 font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
                  <span>
                    {today.schedule
                      ? "Preview another Program day"
                      : "Choose another Program day"}
                    <span className="mt-0.5 block text-xs font-normal text-muted-foreground">
                      {today.schedule
                        ? "Preview only while this schedule is active"
                        : `${alternateTemplates.length} other routine${alternateTemplates.length === 1 ? "" : "s"}`}
                    </span>
                  </span>
                  <ChevronDown className="size-4 shrink-0 text-muted-foreground group-open/days:rotate-180" />
                </summary>
                <div className="grid gap-2 border-t p-3 sm:grid-cols-2">
                  {alternateTemplates.map((template) => (
                    <div
                      key={template.template.id}
                      className="flex min-w-0 items-center gap-2"
                    >
                      <DayMuscleSummary
                        dayId={template.template.lineageId}
                        dayName={template.template.name}
                        work={muscleWork}
                      />
                      <Button
                        render={
                          <Link
                            href={{
                              pathname: "/today",
                              query: { preview: template.template.id },
                            }}
                          />
                        }
                        nativeButton={false}
                        variant="outline"
                        className="h-auto min-h-12 min-w-0 flex-1 justify-between whitespace-normal bg-card px-3 py-2 text-left"
                      >
                        <span className="min-w-0">
                          <span className="block [overflow-wrap:anywhere]">
                            {template.template.name}
                          </span>
                          <span className="block text-xs font-normal text-muted-foreground">
                            {today.lastDoneByTemplateId[template.template.id]
                              ? `Last completed ${formatRelativeLocalDate(
                                  today.lastDoneByTemplateId[template.template.id],
                                  today.currentLocalDate
                                )}`
                              : "Not completed yet"}
                          </span>
                        </span>
                        <ChevronRight className="size-4" />
                      </Button>
                    </div>
                  ))}
                </div>
              </details>
            )}
          </div>
        ) : (
          <Card
            data-testid="today-decision"
            size="sm"
            className="ui-surface shadow-none"
            data-ui-surface="selected"
          >
            <CardHeader className="gap-1">
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <p className="ui-metadata text-primary">
                  {today.schedule?.complete ? "Program schedule complete" : `Scheduled · ${today.schedule?.nextEvent?.phaseName ?? "Program"}`}
                </p>
                <span
                  data-testid="today-program-label"
                  className="max-w-full break-words rounded-full bg-muted px-2.5 py-1 text-xs font-medium leading-tight text-muted-foreground"
                >
                  {today.programName}
                </span>
              </div>
              <h2 className="ui-section-title">
                {today.schedule?.complete
                  ? "Ready for another cycle?"
                  : !today.schedule?.nextEvent
                    ? "Check your schedule"
                  : today.schedule?.nextEvent?.routineUnavailable
                    ? "Scheduled routine unavailable"
                    : today.schedule?.nextEvent?.kind === "cardio"
                      ? "Cardio"
                      : today.schedule?.nextEvent?.kind === "recovery"
                        ? "Recovery"
                        : "Rest"}
              </h2>
              {today.schedule?.nextEvent && (
                <CardDescription>
                  {scheduledEventDescription(today.schedule.nextEvent)} · <ScheduleDate date={today.schedule.nextEvent.currentLocalDate} today={today.currentLocalDate} />
                </CardDescription>
              )}
            </CardHeader>
            <CardContent className="space-y-3">
              {today.schedule?.nextEvent?.routineUnavailable ? (
                <Alert>
                  <AlertCircle className="size-4" />
                  <AlertTitle>The routine changed</AlertTitle>
                  <AlertDescription>This scheduled routine is not present in the active Program version. Nothing was substituted. Review the Program and schedule before training.</AlertDescription>
                </Alert>
              ) : today.schedule?.nextEvent ? (
                <ScheduledEventActions
                  key={`${today.schedule.nextEvent.id}/${today.schedule.nextEvent.revision}`}
                  eventId={today.schedule.nextEvent.id}
                  revision={today.schedule.nextEvent.revision}
                  eventKind={today.schedule.nextEvent.kind}
                  scheduleKind={today.schedule.nextEvent.scheduleKind}
                  currentLocalDate={today.schedule.nextEvent.currentLocalDate}
                  allowComplete
                />
              ) : (
                <>
                  <p className="text-sm leading-6 text-muted-foreground">
                    {today.schedule?.complete
                      ? "Choose a start date and review the next cycle. Your past workouts stay in History."
                      : "There’s no next day to show. Check your schedule before continuing."}
                  </p>
                  <Link
                    href="/program/schedule"
                    className={buttonVariants({ size: "touch", className: "w-full" })}
                  >
                    {today.schedule?.complete ? "Plan next cycle" : "View schedule"}
                  </Link>
                </>
              )}
              <TodayDecisionSignal
                insight={todayInsight}
                pendingCount={pendingRecs.length}
              />
            </CardContent>
          </Card>
        )}
      </section>

      <section
        aria-label="Add supporting training"
        className="grid gap-2 pt-1 sm:grid-cols-2"
      >
        <TodayQuickLog />
        <TodayAddMenu />
      </section>
    </main>
  );
}
