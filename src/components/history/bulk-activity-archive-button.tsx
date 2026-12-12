"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Archive } from "lucide-react";
import { toast } from "sonner";
import { resetActivityHistory } from "@/app/actions/activities";
import { restoreArchiveOperation } from "@/app/actions/archive";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import type { BulkActivityArchivePreview } from "@/services/archive";

export function BulkActivityArchiveButton({
  preview,
}: {
  preview: BulkActivityArchivePreview;
}) {
  const router = useRouter();
  const [review, setReview] = useState<BulkActivityArchivePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const submitting = useRef(false);
  if (preview.activities === 0 && !review) return null;
  // A background refresh must never replace the scope of an open confirmation.
  const displayed = review ?? preview;
  const changed = displayed.fingerprint !== preview.fingerprint ||
    displayed.activities !== preview.activities;
  const scope =
    `${displayed.activities} manual activit${displayed.activities === 1 ? "y" : "ies"}` +
    (displayed.earliest && displayed.latest
      ? ` · ${displayed.earliest} to ${displayed.latest}`
      : " · Some local dates are unavailable");

  function confirmArchive() {
    if (!review || changed || submitting.current) return;
    submitting.current = true;
    setError(null);
    startTransition(async () => {
      try {
        const result = await resetActivityHistory({
          activities: review.activities,
          fingerprint: review.fingerprint,
        });
        if (!result.ok) {
          setError(result.reason);
          router.refresh();
          return;
        }
        setReview(null);
        router.refresh();
        toast.success("Manual activities archived", {
          description: "You can restore them together from Archive.",
          action: {
            label: "Undo",
            onClick: async () => {
              try {
                const restored = await restoreArchiveOperation(result.operationId);
                if (restored.ok) {
                  toast.success("Activities restored");
                  router.refresh();
                } else {
                  toast.error(restored.reason);
                }
              } catch {
                toast.error("Couldn’t confirm the restore. Check History and Archive.");
              }
            },
          },
        });
      } catch {
        setError("Couldn’t confirm the archive. Check History and Archive before trying again.");
        router.refresh();
      } finally {
        submitting.current = false;
      }
    });
  }

  return (
    <Dialog
      open={review !== null}
      onOpenChange={(nextOpen) => {
        if (submitting.current) return;
        setReview(nextOpen ? preview : null);
        setError(null);
      }}
    >
      <DialogTrigger
        render={<Button size="sm" variant="outline" className="text-destructive" />}
      >
        <Archive className="size-4" /> Archive all manual activities
      </DialogTrigger>
      <DialogContent showCloseButton={!pending}>
        <DialogHeader>
          <DialogTitle>Archive every manual activity?</DialogTitle>
          <DialogDescription>
            This includes activities outside your current filters. We’ll verify a
            safety copy first. Manual activities will leave History, Coach, and
            standard exports. You can restore them together from Archive.
            Workouts and imported activities stay where they are.
          </DialogDescription>
        </DialogHeader>
        <div className="rounded-xl bg-muted/60 p-3 text-sm">
          <p className="font-medium">Activities to archive</p>
          <p className="mt-1 text-muted-foreground">{scope}</p>
        </div>
        {(changed || error) && (
          <p role="alert" className="text-sm text-destructive">
            {error ?? "The activities changed. Close this window and review History again."}
          </p>
        )}
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />} disabled={pending}>Cancel</DialogClose>
          <Button
            variant="destructive"
            disabled={pending || changed}
            onClick={confirmArchive}
          >
            {pending
              ? "Archiving…"
              : `Archive ${displayed.activities} activit${displayed.activities === 1 ? "y" : "ies"}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
