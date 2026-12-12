import { sql } from "drizzle-orm";
import type { Db } from "@/db";
import { resultRows } from "@/db/result";
import { isValidIanaTimezone, workoutLocalDate } from "@/lib/workout-calendar";
import type { CanonicalSnapshotPayload } from "@/services/snapshot-capture";

export const WORKOUT_CALENDAR_UNAVAILABLE =
  "We couldn’t verify the workout date. Check your timezone and try again later.";

export class WorkoutCalendarError extends Error {
  constructor() {
    super(WORKOUT_CALENDAR_UNAVAILABLE);
    this.name = "WorkoutCalendarError";
  }
}

// A timezone rule change can reach the app and PostgreSQL at different times.
// Compare the exact instant being inserted with the rule used by backup and restore.
export function workoutCalendarAgreesSql(instant: string, timezone: string | null) {
  if (!timezone || !isValidIanaTimezone(timezone)) return sql<boolean>`false`;
  const localDate = workoutLocalDate(new Date(instant), timezone);
  return sql<boolean>`timezone(${timezone}::text, ${instant}::timestamptz)::date = ${localDate}::date`;
}

// Run after validateSnapshotPayload checks the app's calendar. PostgreSQL does
// not recheck stored rows when its timezone rules change, but restore inserts do.
export async function assertSnapshotWorkoutCalendars(
  db: Db,
  ...payloads: CanonicalSnapshotPayload[]
) {
  const calendars = payloads.flatMap(({ tables }) =>
    tables.workout_sessions.map((row) => {
      const { started_at, timezone, local_date } = row as Record<string, unknown>;
      if (
        typeof started_at !== "string" ||
        typeof timezone !== "string" ||
        typeof local_date !== "string"
      ) throw new WorkoutCalendarError();
      return { started_at, timezone, local_date };
    })
  );
  if (calendars.length === 0) return;

  // Keep the exact timestamp precision and offset. Never send full workout
  // records or surface driver errors that could include query parameters.
  try {
    const result = await db.execute(sql`
      SELECT bool_and((w.local_date = timezone(w.timezone, w.started_at)::date) IS TRUE) AS agrees
      FROM jsonb_to_recordset(${JSON.stringify(calendars)}::jsonb)
        AS w(started_at timestamptz, timezone text, local_date date)
    `);
    if (resultRows(result)[0]?.agrees === true) return;
  } catch {
    // An unrecognized zone or failed query also leaves the date unverified.
  }
  throw new WorkoutCalendarError();
}
