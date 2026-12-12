"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Archive, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { archiveAIHistoryAction } from "@/app/actions/ai-privacy";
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
} from "@/components/ui/dialog";
import type { AIHistoryArchivePreview } from "@/services/ai-privacy";

export function AIHistoryControls({
  preview,
}: {
  preview: AIHistoryArchivePreview;
}) {
  const router = useRouter();
  const [reviewed, setReviewed] = useState<AIHistoryArchivePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const submitting = useRef(false);
  const hasHistory = preview.coachingInsights + preview.parsingInputs > 0;
  const changed = reviewed !== null && (
    reviewed.membershipDigest !== preview.membershipDigest ||
    preview.liveCoachBusy
  );

  async function restore(operationId: string) {
    try {
      const result = await restoreArchiveOperation(operationId);
      if (result.ok) toast.success("Coach history restored");
      else toast.error(result.reason);
    } catch {
      toast.error("Could not confirm the restore. Check Archive.");
      router.refresh();
    }
  }

  function archiveHistory() {
    if (!reviewed || changed || pending || submitting.current) return;
    submitting.current = true;
    setError(null);
    startTransition(async () => {
      try {
        const result = await archiveAIHistoryAction(reviewed);
        if (!result.ok) {
          setError(result.reason);
          router.refresh();
          return;
        }
        setReviewed(null);
        const operationId = result.operationId;
        if (operationId) {
          toast.success("AI and Coach history cleared", {
            description: reviewed.parsingInputs
              ? "Only Coach history can be restored. Stored AI inputs were permanently cleared."
              : "You can restore Coach history from Archive.",
            action: {
              label: "Restore Coach history",
              onClick: () => restore(operationId),
            },
          });
        } else {
          toast.success("Stored AI inputs permanently cleared");
        }
      } catch {
        setError("Could not confirm the result. Check Settings and Archive before trying again.");
        router.refresh();
      } finally {
        submitting.current = false;
      }
    });
  }

  return (
    <div className="flex flex-col items-start gap-2">
      <Button
        variant="outline"
        size="touch"
        className="max-w-full justify-start text-left text-destructive"
        disabled={!hasHistory || preview.liveCoachBusy}
        onClick={() => setReviewed(preview)}
      >
        <Archive className="size-4" /> Clear AI and Coach history
      </Button>
      {preview.liveCoachBusy ? (
        <p className="text-xs text-muted-foreground" role="status">
          Live Coach is answering a question. Wait for the reply, then{" "}
          <button className="underline" onClick={() => router.refresh()}>refresh Settings</button>.
        </p>
      ) : !hasHistory && (
        <p className="text-xs text-muted-foreground">
          No Coach messages, reviews or saved AI inputs to clear.
        </p>
      )}

      <Dialog
        open={reviewed !== null}
        onOpenChange={(next) => {
          if (!next && !pending && !submitting.current) {
            setReviewed(null);
            setError(null);
          }
        }}
      >
        <DialogContent showCloseButton={false} className="max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain">
          <DialogHeader>
            <DialogTitle>Clear AI and Coach history?</DialogTitle>
            <DialogDescription>
              Your workouts, activities, Program, imported analyses and Review
              proposals will stay in place.
            </DialogDescription>
          </DialogHeader>
          {reviewed && (
            <div className="space-y-2 rounded-xl bg-muted/60 p-3 text-sm">
              <p className="flex items-center gap-2 font-medium">
                <ShieldCheck className="size-4" /> Repbook verifies a safety copy first
              </p>
              {reviewed.coachingInsights > 0 && (
                <p>
                  {reviewed.coachingInsights} Coach record{reviewed.coachingInsights === 1 ? "" : "s"}{" "}
                  will move to Archive. You can restore messages, answers and reviews.
                </p>
              )}
              {reviewed.parsingInputs > 0 && (
                <p>
                  {reviewed.parsingInputs} saved AI input{reviewed.parsingInputs === 1 ? "" : "s"}{" "}
                  and the related results will be permanently cleared. The safety copy
                  cannot restore them. Finish any unsaved Quick Log, setup or import first.
                </p>
              )}
            </div>
          )}
          {(changed || error) && (
            <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {changed ? "History changed. Close this window and review the new list." : error}
            </p>
          )}
          <DialogFooter>
            <DialogClose render={<Button size="touch" variant="outline" />} disabled={pending}>
              Cancel
            </DialogClose>
            <Button size="touch" variant="destructive" disabled={pending || changed} onClick={archiveHistory}>
              {pending ? "Protecting and clearing…" : "Create safety copy and clear"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
