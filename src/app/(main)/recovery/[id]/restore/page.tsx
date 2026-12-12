import Link from "next/link";
import { ArrowLeft, Check, ShieldAlert } from "lucide-react";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/user";
import { getSnapshotRestorePreview, type SnapshotRestoreScope } from "@/services/snapshot-restore";
import { SnapshotReceiptConflict } from "@/services/snapshot-retained-workouts";
import { runExpensiveOperation } from "@/services/expensive-operations";
import { SnapshotRestoreForm } from "@/components/recovery/snapshot-restore-form";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function scopeFrom(value: string | string[] | undefined): SnapshotRestoreScope {
  return value === "full" ? "full" : "history";
}

export default async function SnapshotRestorePage(
  props: {
    params: Promise<{ id: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
  }
) {
  const [{ id }, searchParams] = await Promise.all([props.params, props.searchParams]);
  const scope = scopeFrom(searchParams.scope);
  const user = await getCurrentUser();
  const controlled = await getDb()
    .then((db) =>
      runExpensiveOperation(db, user.id, "snapshot", () =>
        getSnapshotRestorePreview(db, user.id, id, scope)
      )
    )
    .catch((error: unknown) => ({
      ok: false as const,
      conflict: error instanceof SnapshotReceiptConflict,
      reason: error instanceof SnapshotReceiptConflict
        ? error.message
        : "We couldn’t verify this snapshot. Try again or run recovery checks.",
    }));
  if (!controlled.ok) {
    const conflict = "conflict" in controlled && controlled.conflict;
    return (
      <main className="mx-auto flex max-w-3xl flex-col gap-4 p-4 sm:p-6 lg:p-8">
        <Link
          href="/recovery"
          className={buttonVariants({ size: "touch", variant: "ghost", className: "-ml-2 self-start" })}
        >
          <ArrowLeft className="size-4" /> Back to Recovery
        </Link>
        <Card>
          <CardHeader>
            <CardTitle>
              {"retryAfterSeconds" in controlled
                ? "Another snapshot operation is still running"
                : "Preview unavailable"}
            </CardTitle>
            <CardDescription>{controlled.reason}</CardDescription>
          </CardHeader>
          <CardContent>
            <Link
              href={conflict ? "/recovery" : `/recovery/${id}/restore?scope=${scope}`}
              className={buttonVariants({ size: "touch" })}
            >
              {conflict ? "Choose another backup" : "Try preview again"}
            </Link>
          </CardContent>
        </Card>
      </main>
    );
  }
  const preview = controlled.value;
  const changedTables = preview.tables.filter(
    (table) => table.added + table.updated + table.removed > 0
  );
  const hasChanges = changedTables.length > 0;

  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-4 p-4 sm:p-6 lg:p-8">
      <header className="space-y-3">
        <Link
          href="/recovery"
          className={buttonVariants({ size: "touch", variant: "ghost", className: "-ml-2 self-start" })}
        >
          <ArrowLeft className="size-4" /> Back to Recovery
        </Link>
        <div>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Restore preview</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Read-only comparison for “{preview.snapshot.name}”. Nothing has changed yet.
          </p>
        </div>
      </header>

      <Card>
        <CardHeader>
          <CardTitle>Choose what to restore</CardTitle>
          <CardDescription>
            History-only is the safer option when setup and programs should stay as they are.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          <Link
            href={`/recovery/${id}/restore?scope=history`}
            aria-current={scope === "history" ? "page" : undefined}
            className={buttonVariants({ size: "touch", variant: scope === "history" ? "default" : "outline" })}
          >
            Workout & activity history
          </Link>
          <Link
            href={`/recovery/${id}/restore?scope=full`}
            aria-current={scope === "full" ? "page" : undefined}
            className={buttonVariants({ size: "touch", variant: scope === "full" ? "default" : "outline" })}
          >
            Full data restore
          </Link>
        </CardContent>
      </Card>

      {preview.requiresFullRestore && (
        <Card className="border-amber-300">
          <CardHeader>
            <CardTitle>History alone can’t restore these items</CardTitle>
            <CardDescription>
              The archived items have changed. Restoring history alone could leave them hidden.
              A full restore also replaces your Program and settings. Review the changes before deciding.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Link
              href={`/recovery/${id}/restore?scope=full`}
              className={buttonVariants({ size: "touch", variant: "outline" })}
            >
              Review full restore
            </Link>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <CardTitle>{scope === "full" ? "Full data restore" : "History-only restore"}</CardTitle>
              <CardDescription>
                {scope === "full"
                  ? "Replaces profile, setup, programs, custom exercises, imports, archive state, workouts, activities, and coaching records. Sign-in identity, snapshots, edit history, exports, and the audit trail are preserved."
                  : "Replaces workouts, sets, notes, pain, fatigue, activities, workout imports, recommendations, and coaching history. Current profile, equipment, constraints, programs, and custom exercises are preserved."}
              </CardDescription>
            </div>
            <Badge variant="outline">
              {preview.snapshot.createdAt.toLocaleString("en-CA", { timeZone: user.profile.timezone })}
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-4">
          <div className="rounded-lg border p-3"><p className="text-2xl font-semibold">{preview.totals.added}</p><p className="text-xs text-muted-foreground">Added</p></div>
          <div className="rounded-lg border p-3"><p className="text-2xl font-semibold">{preview.totals.updated}</p><p className="text-xs text-muted-foreground">Replaced</p></div>
          <div className="rounded-lg border p-3"><p className="text-2xl font-semibold">{preview.totals.removed}</p><p className="text-xs text-muted-foreground">Removed from current state</p></div>
          <div className="rounded-lg border p-3"><p className="text-2xl font-semibold">{preview.totals.unchanged}</p><p className="text-xs text-muted-foreground">Already matching</p></div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Exact changes</CardTitle>
          <CardDescription>
            Each count is calculated from the verified snapshot and a fresh read-only view of current data.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {changedTables.length === 0 ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Check className="size-4" /> All records in this scope already match.
            </p>
          ) : (
            <div className="overflow-x-auto rounded-lg border">
              <table className="w-full text-left text-sm">
                <thead className="bg-muted/50 text-xs text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 font-medium">Records</th>
                    <th className="px-3 py-2 font-medium">Current</th>
                    <th className="px-3 py-2 font-medium">Snapshot</th>
                    <th className="px-3 py-2 font-medium">Add</th>
                    <th className="px-3 py-2 font-medium">Replace</th>
                    <th className="px-3 py-2 font-medium">Remove</th>
                  </tr>
                </thead>
                <tbody>
                  {changedTables.map((table) => (
                    <tr key={table.table} className="border-t">
                      <td className="px-3 py-2 font-medium">{table.label}</td>
                      <td className="px-3 py-2">{table.current}</td>
                      <td className="px-3 py-2">{table.snapshot}</td>
                      <td className="px-3 py-2">{table.added}</td>
                      <td className="px-3 py-2">{table.updated}</td>
                      <td className="px-3 py-2">{table.removed}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Historical meaning consequences</CardTitle>
          <CardDescription>
            Some records were saved using older rules. Check the details before restoring. This check does not change your history or plan.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-4">
            <div className="rounded-lg border p-3"><p className="text-2xl font-semibold">{preview.consequences.counts.completedSets}</p><p className="text-xs text-muted-foreground">Sets with unknown meaning</p></div>
            <div className="rounded-lg border p-3"><p className="text-2xl font-semibold">{preview.consequences.counts.recommendations}</p><p className="text-xs text-muted-foreground">Advice records</p></div>
            <div className="rounded-lg border p-3"><p className="text-2xl font-semibold">{preview.consequences.counts.recommendationProgramVersions}</p><p className="text-xs text-muted-foreground">Published Program versions</p></div>
            <div className="rounded-lg border p-3"><p className="text-2xl font-semibold">{preview.consequences.counts.rollbackVersions}</p><p className="text-xs text-muted-foreground">Rollback versions</p></div>
          </div>
          <p className="text-sm text-muted-foreground">
            Your recorded measurements will be restored. Target comparisons will be recalculated where possible and marked unknown otherwise. Your plan will not change automatically.
          </p>
        </CardContent>
      </Card>

      {!preview.requiresFullRestore && (
        <Card className="border-amber-300">
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><ShieldAlert className="size-5" /> Final confirmation</CardTitle>
            <CardDescription>
              The preview is checked again inside the restore. If any affected record changed, the restore stops before replacing data.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {preview.bringsBackArchivedItems && (
              <p className="mb-3 text-sm">
                Archived items stay in the Archive. After a full restore, open the Archive to put them back in History.
              </p>
            )}
            <SnapshotRestoreForm
              key={`${preview.snapshot.id}:${scope}:${preview.fingerprint}`}
              snapshotId={preview.snapshot.id}
              snapshotName={preview.snapshot.name}
              scope={scope}
              previewFingerprint={preview.fingerprint}
              hasChanges={hasChanges}
            />
          </CardContent>
        </Card>
      )}
    </main>
  );
}
