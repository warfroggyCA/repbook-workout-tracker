import { activityDateKey } from "@/lib/activities";
import { isValidIanaTimezone, localDateToUtcDate } from "@/lib/wall-time";

export { isValidIanaTimezone, localDateToUtcDate };

export function workoutLocalDate(startedAt: Date, timezone: string): string {
  if (!isValidIanaTimezone(timezone)) {
    throw new Error("Choose a valid workout timezone.");
  }
  return activityDateKey(startedAt, timezone);
}

export function localWeekStart(value: string): string {
  const date = localDateToUtcDate(value);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
}

export function addLocalDays(value: string, days: number): string {
  const date = localDateToUtcDate(value);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function localDateDifference(later: string, earlier: string): number {
  return Math.floor(
    (localDateToUtcDate(later).getTime() - localDateToUtcDate(earlier).getTime()) /
      86_400_000
  );
}
