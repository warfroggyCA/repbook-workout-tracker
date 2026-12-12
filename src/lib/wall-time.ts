const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidIanaTimezone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value }).format();
    return true;
  } catch {
    return false;
  }
}

export function localDateToUtcDate(value: string): Date {
  if (!LOCAL_DATE.test(value)) throw new Error("Invalid local calendar date.");
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new Error("Invalid local calendar date.");
  }
  return date;
}

export type WallTimeResolution =
  | { outcome: "nonexistent" }
  | { outcome: "unique"; instant: Date }
  | { outcome: "ambiguous"; earlier: Date; later: Date };

function wallFormatter(timezone: string) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
}

function wallParts(instant: Date, formatter: Intl.DateTimeFormat) {
  const parts = formatter.formatToParts(instant);
  return Object.fromEntries(
    parts
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value]),
  );
}

/**
 * Resolve a reviewed local wall time without guessing across DST transitions.
 * The bounded scan covers modern quarter-hour UTC offsets and both sides of an offset
 * transition while retaining exact second precision.
 */
export function resolveWallTime(input: {
  localDate: string;
  localTime: string;
  timezone: string;
}): WallTimeResolution {
  localDateToUtcDate(input.localDate);
  if (!isValidIanaTimezone(input.timezone)) {
    throw new Error("Choose a valid workout timezone.");
  }
  const match = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(input.localTime);
  if (!match) throw new Error("Choose a valid local time.");
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = Number(match[3] ?? "0");
  if (hour > 23 || minute > 59 || second > 59) {
    throw new Error("Choose a valid local time.");
  }
  const naive = Date.parse(`${input.localDate}T${match[1]}:${match[2]}:${String(second).padStart(2, "0")}.000Z`);
  const wanted = {
    year: input.localDate.slice(0, 4),
    month: input.localDate.slice(5, 7),
    day: input.localDate.slice(8, 10),
    hour: match[1],
    minute: match[2],
    second: String(second).padStart(2, "0"),
  };
  const formatter = wallFormatter(input.timezone);
  const matches: Date[] = [];
  for (let offsetMinutes = -14 * 60; offsetMinutes <= 14 * 60; offsetMinutes += 15) {
    const candidate = new Date(naive - offsetMinutes * 60_000);
    const parts = wallParts(candidate, formatter);
    if (
      parts.year === wanted.year &&
      parts.month === wanted.month &&
      parts.day === wanted.day &&
      parts.hour === wanted.hour &&
      parts.minute === wanted.minute &&
      parts.second === wanted.second
    ) {
      matches.push(candidate);
    }
  }
  const unique = [...new Map(matches.map((date) => [date.getTime(), date])).values()]
    .sort((left, right) => left.getTime() - right.getTime());
  if (unique.length === 0) return { outcome: "nonexistent" };
  if (unique.length === 1) return { outcome: "unique", instant: unique[0] };
  return { outcome: "ambiguous", earlier: unique[0], later: unique.at(-1)! };
}
