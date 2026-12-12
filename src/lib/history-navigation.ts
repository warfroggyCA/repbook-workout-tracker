export const HISTORY_CALENDAR_VIEWS = ["month", "week", "year"] as const;
export const HISTORY_VIEWS = ["calendar", "insights", "exercises"] as const;
export const HISTORY_INSIGHT_LENSES = [
  "overview",
  "progress",
  "program-fit",
  "pain-constraints",
  "work-capacity",
  "records",
] as const;
export const HISTORY_EXERCISE_EVIDENCE_TIERS = [
  "all",
  "native",
  "manual",
  "imported",
  "corrected",
  "legacy",
  "unsupported",
] as const;

export type HistoryCalendarView = (typeof HISTORY_CALENDAR_VIEWS)[number];
export type HistoryView = (typeof HISTORY_VIEWS)[number];
export type HistoryInsightLens = (typeof HISTORY_INSIGHT_LENSES)[number];
export type HistoryExerciseEvidenceTier =
  (typeof HISTORY_EXERCISE_EVIDENCE_TIERS)[number];
export type SearchParamValue = string | string[] | undefined;
export type HistoryEvidencePage = `${"older" | "newer"}.${string}`;

function dateKey(date: Date) {
  return date.toISOString().slice(0, 10);
}

function utcDate(key: string) {
  return new Date(`${key}T12:00:00.000Z`);
}

function addUtcDays(date: Date, days: number) {
  const next = new Date(date);
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

/** Exact date span rendered by the calendar. */
export function historyCalendarWindow(
  view: HistoryCalendarView,
  anchorKey: string,
) {
  const anchor = utcDate(anchorKey);
  if (view === "year") {
    return {
      start: `${anchor.getUTCFullYear()}-01-01`,
      end: `${anchor.getUTCFullYear()}-12-31`,
    };
  }

  const first =
    view === "month"
      ? new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth(), 1, 12))
      : anchor;
  // The History grid runs Sunday through Saturday, including adjacent months.
  const start = addUtcDays(first, -first.getUTCDay());
  return {
    start: dateKey(start),
    end: dateKey(addUtcDays(start, view === "month" ? 41 : 6)),
  };
}

export function firstSearchParam(value: SearchParamValue): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export function parseHistoryCalendarView(
  value: SearchParamValue,
): HistoryCalendarView {
  const candidate = firstSearchParam(value);
  return HISTORY_CALENDAR_VIEWS.some((view) => view === candidate)
    ? (candidate as HistoryCalendarView)
    : "month";
}

export function parseHistoryView(value: SearchParamValue): HistoryView {
  const candidate = firstSearchParam(value);
  return HISTORY_VIEWS.some((view) => view === candidate)
    ? (candidate as HistoryView)
    : "calendar";
}

export function parseHistoryInsightLens(
  value: SearchParamValue,
): HistoryInsightLens {
  const candidate = firstSearchParam(value);
  return HISTORY_INSIGHT_LENSES.some((lens) => lens === candidate)
    ? (candidate as HistoryInsightLens)
    : "overview";
}

export function parseHistoryExerciseEvidenceTier(
  value: SearchParamValue,
): HistoryExerciseEvidenceTier {
  const candidate = firstSearchParam(value);
  return HISTORY_EXERCISE_EVIDENCE_TIERS.some((tier) => tier === candidate)
    ? (candidate as HistoryExerciseEvidenceTier)
    : "all";
}

export function parseHistoryExerciseId(value: SearchParamValue): string | null {
  const candidate = firstSearchParam(value);
  return candidate &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      candidate,
    )
    ? candidate.toLowerCase()
    : null;
}

/** A page is relative to one saved set. Its sort keys are resolved by the owner-scoped read. */
export function parseHistoryEvidencePage(value: SearchParamValue): HistoryEvidencePage | null {
  const candidate = firstSearchParam(value);
  if (!candidate || candidate.length !== 42) return null;
  const direction = candidate.slice(0, 5);
  const id = parseHistoryExerciseId(candidate.slice(6));
  return (direction === "older" || direction === "newer") && candidate[5] === "." && id
    ? `${direction}.${id}`
    : null;
}

export function parseHistoryCalendarDate(
  value: SearchParamValue,
): string | null {
  const candidate = firstSearchParam(value);
  if (!candidate || !/^\d{4}-\d{2}-\d{2}$/.test(candidate)) return null;

  const [year, month, day] = candidate.split("-").map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
    ? candidate
    : null;
}

export type HistoryContext = {
  range: string;
  view?: HistoryView;
  lens?: HistoryInsightLens;
  calendarView?: HistoryCalendarView;
  calendarDate?: string | null;
  exerciseId?: string | null;
  evidenceTier?: HistoryExerciseEvidenceTier;
  evidencePage?: HistoryEvidencePage | null;
};

function contextParams({
  range,
  view = "calendar",
  lens = "overview",
  calendarView,
  calendarDate,
  exerciseId,
  evidenceTier = "all",
  evidencePage,
}: HistoryContext) {
  const params = new URLSearchParams({ range });
  if (view !== "calendar") params.set("view", view);
  if (view === "insights" && lens !== "overview") params.set("lens", lens);
  if (calendarView) params.set("calendarView", calendarView);
  if (calendarDate) params.set("calendarDate", calendarDate);
  if (view === "exercises" && exerciseId) params.set("exerciseId", exerciseId);
  if (view === "exercises" && evidenceTier !== "all") {
    params.set("evidenceTier", evidenceTier);
  }
  if (view === "exercises" && evidencePage) params.set("evidencePage", evidencePage);
  return params;
}

const REVIEW_RECOMMENDATION_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function reviewDecisionAnchor(id: string | null | undefined) {
  return id && REVIEW_RECOMMENDATION_ID.test(id) ? "recommendation-" + id.toLowerCase() : null;
}

/** Accept only fragments owned by the exercise workspace, never a redirect. */
export function historyRecordAnchor(value: SearchParamValue) {
  const match = /^history-(set|trend|best|comparison)-([a-f0-9-]{36})$/i.exec(
    firstSearchParam(value) ?? "",
  );
  return match && parseHistoryExerciseId(match[2]) ? match[0].toLowerCase() : null;
}

export function buildHistoryHref(
  context: HistoryContext,
  options: { focusCalendar?: boolean; returnRow?: SearchParamValue } = {},
) {
  const row = context.view === "exercises" && historyRecordAnchor(options.returnRow);
  const hash = options.focusCalendar ? "#history-calendar" : row ? `#${row}` : "";
  return `/history?${contextParams(context).toString()}${hash}`;
}

export function buildWorkoutHistoryHref(
  workoutId: string,
  context: HistoryContext,
  returnRow?: string,
) {
  const params = contextParams(context);
  const row = context.view === "exercises" && historyRecordAnchor(returnRow);
  if (row) params.set("returnRow", row);
  const hash = row && row.startsWith("history-set-")
    ? `#performed-set-${row.slice("history-set-".length)}`
    : "";
  return `/history/${encodeURIComponent(workoutId)}?${params.toString()}${hash}`;
}

export function buildActivityHistoryHref(
  activityId: string,
  context: HistoryContext,
) {
  return `/activity/${encodeURIComponent(activityId)}?${contextParams(context).toString()}`;
}

export function buildActivityEditHref(
  activityId: string,
  context: HistoryContext,
) {
  return `/activity/${encodeURIComponent(activityId)}/edit?${contextParams(context).toString()}`;
}

export function buildRetrospectiveWorkoutHref(
  localDate: string,
  context: HistoryContext,
) {
  const params = contextParams(context);
  params.set("date", localDate);
  return `/history/record?${params.toString()}`;
}

export function buildNewActivityHref(
  localDate: string,
  context: HistoryContext,
) {
  const params = contextParams(context);
  params.set("date", localDate);
  return `/activity/new?${params.toString()}`;
}

/** Rebuild a History-only return path; never trust a caller-supplied redirect. */
export function historyReturnContext(value: unknown): HistoryContext {
  const fallback: HistoryContext = { range: "12w", view: "calendar" };
  if (
    typeof value !== "string" ||
    value.length > 1000 ||
    !value.startsWith("/history?")
  )
    return fallback;
  const query = new URLSearchParams(value.slice("/history?".length).split("#", 1)[0]);
  const range = query.get("range") ?? "12w";
  return {
    range: ["4w", "12w", "6m", "1y", "all"].includes(range) ? range : "12w",
    view: parseHistoryView(query.get("view") ?? undefined),
    lens: parseHistoryInsightLens(query.get("lens") ?? undefined),
    calendarView: parseHistoryCalendarView(
      query.get("calendarView") ?? undefined,
    ),
    calendarDate: parseHistoryCalendarDate(
      query.get("calendarDate") ?? undefined,
    ),
    exerciseId: parseHistoryExerciseId(query.get("exerciseId") ?? undefined),
    evidenceTier: parseHistoryExerciseEvidenceTier(
      query.get("evidenceTier") ?? undefined,
    ),
    evidencePage: parseHistoryEvidencePage(query.get("evidencePage") ?? undefined),
  };
}
