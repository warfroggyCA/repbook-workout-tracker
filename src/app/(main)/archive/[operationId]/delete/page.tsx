import Link from "next/link";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { ArrowLeft, Ban, ShieldAlert, Trash2 } from "lucide-react";
import { getDb } from "@/db";
import { getCurrentUser, readCurrentSession } from "@/lib/user";
import { isValidIanaTimezone } from "@/lib/workout-calendar";
import { PERMANENT_DELETE_COOKIE } from "@/lib/permanent-delete-cookie";
import {
  getPermanentDeletePreview,
  getValidPermanentDeleteGrant,
  permanentDeleteReviewKey,
  recordedPermanentDeletion,
} from "@/services/permanent-delete";
import { PermanentDeleteIdentity } from "@/components/archive/permanent-delete-identity";
import { PermanentDeleteForm } from "@/components/archive/permanent-delete-form";
import { archiveCountLabel } from "@/lib/archive-labels";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export default async function PermanentDeletePage({
  params,
  searchParams,
}: {
  params: Promise<{ operationId: string }>;
  searchParams: Promise<{ reauth?: string }>;
}) {
  const { operationId } = await params;
  const { reauth } = await searchParams;
  const user = await getCurrentUser();
  const db = await getDb();
  const preview = await getPermanentDeletePreview(db, user.id, operationId);
  if (!preview) {
    const deletedAt = await recordedPermanentDeletion(db, user.id, operationId);
    if (!deletedAt) notFound();
    const timezone = user.profile.timezone;
    const when = isValidIanaTimezone(timezone)
      ? deletedAt.toLocaleString("en-CA", {
          timeZone: timezone, dateStyle: "medium", timeStyle: "long",
        })
      : deletedAt.toISOString();
    return (
      <main aria-labelledby="deletion-receipt" className="mx-auto flex max-w-3xl flex-col gap-4 p-4 sm:p-6 lg:p-8">
        <h1 id="deletion-receipt" className="text-2xl font-semibold tracking-tight sm:text-3xl">
          Deletion recorded
        </h1>
        <p>
          Repbook permanently deleted this selection on{" "}
          <time dateTime={deletedAt.toISOString()}>{when}</time>.
        </p>
        <p className="text-sm text-muted-foreground">
          You can check Recovery for saved copies.
        </p>
        <div className="flex flex-wrap gap-3">
          <Button render={<Link href="/archive" />} nativeButton={false} size="touch">
            Back to Archive
          </Button>
          <Button render={<Link href="/recovery" />} nativeButton={false} size="touch" variant="outline">
            Open Recovery
          </Button>
        </div>
      </main>
    );
  }
  const token = (await cookies()).get(PERMANENT_DELETE_COOKIE)?.value ?? null;
  const grant = reauth === "failed" ? null : await getValidPermanentDeleteGrant(
    db,
    user.id,
    operationId,
    token,
    await readCurrentSession()
  );
  const reviewKey = grant && permanentDeleteReviewKey(grant.id, preview);
  const { archiveMembership, auditRecords } = preview.preservedCounts;
  const deleteCounts = Object.entries(preview.deleteCounts).filter(
    ([, count]) => count > 0
  );

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-5 p-4 sm:p-6 lg:p-8">
      <Button
        render={<Link href="/archive" />}
        nativeButton={false}
        variant="ghost"
        size="touch"
        className="self-start"
      >
        <ArrowLeft className="size-4" /> Back to Archive
      </Button>
      <header>
        <div className="flex items-center gap-2">
          <Trash2 className="size-6 text-destructive" />
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
            Delete permanently
          </h1>
        </div>
        <p className="mt-2 text-sm text-muted-foreground">{preview.summary}</p>
      </header>

      {reauth === "failed" ? (
        <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
          We couldn’t verify your identity for this selection. Check the records
          below before starting another identity check.
        </div>
      ) : null}

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle>Records selected for deletion</CardTitle>
            <Badge variant="destructive">Irreversible in Archive</Badge>
          </div>
          <CardDescription>
            {preview.blockers.length > 0
              ? "Deletion is blocked. Your records are still in Archive."
              : "Review these records. Repbook checks the selection again before deleting anything."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <ul className="grid gap-2 sm:grid-cols-2">
            {deleteCounts.map(([key, count]) => (
              <li key={key} className="rounded-lg border bg-muted/30 px-3 py-2 text-sm">
                <span className="font-medium">{count}</span>{" "}
                <span className="text-muted-foreground">{archiveCountLabel(key, count)}</span>
              </li>
            ))}
          </ul>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Repbook keeps {archiveMembership} Archive {archiveMembership === 1 ? "entry" : "entries"}
            {" "}and {auditRecords} audit {auditRecords === 1 ? "record" : "records"}.
            It also keeps verified backups, including the copy made before deletion.
          </p>
        </CardContent>
      </Card>

      {preview.blockers.length > 0 ? (
        <Card className="border-amber-300">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Ban className="size-5" /> Deletion is blocked
            </CardTitle>
            <CardDescription>
              The records below are linked to this selection. You can leave the
              selection in Archive or go back to restore it.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="list-disc space-y-2 pl-5 text-sm">
              {preview.blockers.map((blocker) => (
                <li key={blocker.key}>
                  {blocker.message} ({blocker.count})
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>
              {reviewKey ? "Confirm permanent deletion" : "Verify identity"}
            </CardTitle>
            <CardDescription>
              {reviewKey
                ? "This check applies once to the selection above and expires in a few minutes."
                : "Verify your identity again to continue."}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {reviewKey ? (
              <PermanentDeleteForm
                key={reviewKey}
                reviewKey={reviewKey}
                operationId={operationId}
                summary={preview.summary}
              />
            ) : (
              <PermanentDeleteIdentity
                operationId={operationId}
                devMode={process.env.NODE_ENV === "development"}
                ownerEmail={user.email}
              />
            )}
          </CardContent>
        </Card>
      )}

      <div className="flex gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-100">
        <ShieldAlert className="mt-0.5 size-4 shrink-0" />
        Permanent deletion removes the selected records from Repbook and
        Archive. Older copies can remain in backups and encrypted snapshots
        until those copies expire.
      </div>
    </main>
  );
}
