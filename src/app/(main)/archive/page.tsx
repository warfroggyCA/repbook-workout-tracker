import Link from "next/link";
import {
  Archive,
  Database,
  Dumbbell,
  Footprints,
  Sparkles,
  Layers3,
  Trash2,
} from "lucide-react";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/user";
import { archiveCountLabel, archiveTypeLabel } from "@/lib/archive-labels";
import { activityDateKey } from "@/lib/activities";
import { isValidIanaTimezone, localDateToUtcDate } from "@/lib/wall-time";
import { getArchiveList, type ArchiveRootEntityType } from "@/services/archive";
import { ArchiveRestoreButton } from "@/components/archive/archive-restore-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

const filters = [
  { key: "all", label: "All", entityTypes: undefined, icon: Layers3 },
  {
    key: "workouts",
    label: "Workouts",
    entityTypes: ["workout_session", "sample_history"] as ArchiveRootEntityType[],
    icon: Dumbbell,
  },
  {
    key: "activities",
    label: "Activities",
    entityTypes: ["health_activity", "activity_history"] as ArchiveRootEntityType[],
    icon: Footprints,
  },
  {
    key: "sets",
    label: "Sets",
    entityTypes: ["completed_set"] as ArchiveRootEntityType[],
    icon: Archive,
  },
  {
    key: "imports",
    label: "Imports",
    entityTypes: ["history_import_batch"] as ArchiveRootEntityType[],
    icon: Database,
  },
  {
    key: "ai",
    label: "AI & Coach",
    entityTypes: ["ai_history"] as ArchiveRootEntityType[],
    icon: Sparkles,
  },
];

function countsText(counts: Record<string, number>) {
  return Object.entries(counts)
    .filter(([, count]) => count > 0)
    .map(([key, count]) => `${count} ${archiveCountLabel(key, count)}`)
    .join(" · ");
}

const DAY_MS = 86_400_000;
type ArchiveQuery = Partial<Record<"type" | "from" | "to", string | string[]>>;

function archiveDate(value: ArchiveQuery["from"]) {
  if (value === undefined || value === "") return undefined;
  if (typeof value !== "string" || value.startsWith("0000-")) return null;
  try {
    return { key: value, utc: localDateToUtcDate(value).getTime() };
  } catch {
    return null;
  }
}

function paddedBound(utc: number, days: number) {
  const bound = new Date(utc + days * DAY_MS);
  // At the calendar limits the padded year would be 0000 or +010000.
  // Omit only that outer bound, which PostgreSQL cannot parse as ISO.
  const year = bound.getUTCFullYear();
  return year >= 1 && year <= 9999 ? bound : undefined;
}

export default async function ArchivePage({
  searchParams,
}: {
  searchParams: Promise<ArchiveQuery>;
}) {
  const query = await searchParams;
  const selected = filters.find((item) => item.key === query.type) ?? filters[0];
  const user = await getCurrentUser();
  const timeZone = user.profile.timezone;
  const from = archiveDate(query.from);
  const to = archiveDate(query.to);
  const error = !timeZone || !isValidIanaTimezone(timeZone)
    ? "Check your time zone in Settings to see archived records."
    : from === null || to === null
      ? "Choose one valid date for each field, or leave it blank."
      : from && to && from.key > to.key
        ? "Choose an end date on or after the start date."
        : null;

  // Pad UTC bounds by a day for offset changes and keep the indexed query
  // bounded. The exact test uses the same time zone and clock rules as the
  // labels, including repeated hours and the final fraction of a second.
  const candidates = error ? [] : await getArchiveList(
    await getDb(),
    user.id,
    selected.entityTypes,
    from ? paddedBound(from.utc, -1) : undefined,
    to ? paddedBound(to.utc, 2) : undefined,
  );
  const items = from || to ? candidates.filter((item) => {
    const day = activityDateKey(item.archivedAt, timeZone).padStart(10, "0");
    return (!from || day >= from.key) && (!to || day <= to.key);
  }) : candidates;

  function filterLink(key: string) {
    const params = new URLSearchParams();
    if (key !== "all") params.set("type", key);
    if (from) params.set("from", from.key);
    if (to) params.set("to", to.key);
    return params.size ? `/archive?${params}` : "/archive";
  }

  return (
    <main className="mx-auto flex max-w-4xl flex-col gap-5 p-4 sm:p-6 lg:p-8">
      <header>
        <div className="flex items-center gap-2">
          <Archive className="size-6 text-primary" />
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
            Archive
          </h1>
        </div>
        <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
          Archived records stay hidden from History and Coach until you restore them.
        </p>
      </header>

      <nav className="flex flex-wrap gap-2" aria-label="Archive record type">
        {filters.map(({ key, label, icon: Icon }) => (
          <Button
            key={key}
            render={<Link href={filterLink(key)} aria-current={selected.key === key ? "page" : undefined} />}
            nativeButton={false}
            size="sm"
            variant={selected.key === key ? "default" : "outline"}
          >
            <Icon className="size-4" /> {label}
          </Button>
        ))}
      </nav>

      <form
        key={filterLink(selected.key)}
        className="grid gap-3 rounded-xl border bg-card p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto_auto] sm:items-end"
      >
        {selected.key !== "all" && (
          <input type="hidden" name="type" value={selected.key} />
        )}
        <label className="text-sm font-medium">
          Archived from
          <input
            type="date"
            name="from"
            defaultValue={from?.key ?? ""}
            className="mt-1 h-10 w-full min-w-0 rounded-md border bg-background px-3 text-sm"
          />
        </label>
        <label className="text-sm font-medium">
          Archived through
          <input
            type="date"
            name="to"
            defaultValue={to?.key ?? ""}
            className="mt-1 h-10 w-full min-w-0 rounded-md border bg-background px-3 text-sm"
          />
        </label>
        <Button type="submit" size="sm">Apply dates</Button>
        <Button
          render={<Link href={selected.key === "all" ? "/archive" : `/archive?type=${selected.key}`} />}
          nativeButton={false}
          size="sm"
          variant="ghost"
        >
          Clear
        </Button>
      </form>

      {error ? (
        <p role="alert" className="text-sm text-destructive">{error}</p>
      ) : items.length === 0 ? (
        <Card className="border-dashed">
          <CardContent className="py-8 text-center">
            <Archive className="mx-auto size-6 text-muted-foreground" />
            <p className="mt-3 font-medium">Nothing archived here</p>
            <p className="mt-1 text-sm text-muted-foreground">
              Records you archive will remain available for inspection and restore.
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="flex flex-col gap-3">
          {items.map((item) => (
            <Card
              key={item.operationId}
              id={`operation-${item.operationId}`}
              className="scroll-mt-4"
            >
              <CardHeader className="min-w-0 [overflow-wrap:anywhere]">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <CardTitle>{item.summary}</CardTitle>
                      <Badge variant="secondary">
                        {archiveTypeLabel(item.rootType)}
                      </Badge>
                    </div>
                    <CardDescription>
                      Archived {item.archivedAt.toLocaleString("en-CA", { timeZone })}
                    </CardDescription>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <ArchiveRestoreButton operationId={item.operationId} />
                    <Button
                      render={
                        <Link href={`/archive/${item.operationId}/delete`} />
                      }
                      nativeButton={false}
                      size="sm"
                      variant="destructive"
                    >
                      <Trash2 className="size-3.5" /> Delete permanently
                    </Button>
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                <p className="rounded-lg bg-muted/60 px-3 py-2 text-sm text-muted-foreground empty:hidden">
                  {countsText(item.counts)}
                </p>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <p className="text-xs leading-relaxed text-muted-foreground">
        You can only delete records permanently here. You’ll need to verify your identity
        again, review all linked records and type a confirmation. Repbook creates and
        verifies a new encrypted safety copy before deleting anything.
      </p>
    </main>
  );
}
