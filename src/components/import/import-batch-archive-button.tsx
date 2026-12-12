"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Archive } from "lucide-react";
import { toast } from "sonner";
import { previewHevyHistoryImportArchive, removeHevyHistoryImport } from "@/app/actions/hevy-import";
import { restoreArchiveOperation } from "@/app/actions/archive";
import type { ImportBatchArchivePreview } from "@/services/archive";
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

export function ImportBatchArchiveButton({
  batchId,
  filename,
}: {
  batchId: string;
  filename: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<ImportBatchArchivePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const request = useRef(0);
  const archiving = useRef(false);

  async function loadPreview() {
    const attempt = ++request.current;
    setPreview(null);
    setError(null);
    try {
      const result = await previewHevyHistoryImportArchive(batchId);
      if (attempt !== request.current) return;
      if (result.ok) setPreview(result.preview);
      else setError(result.reason);
    } catch {
      if (attempt === request.current) {
        setError("Repbook could not load the preview. Check your connection and try again.");
      }
    }
  }

  function changeOpen(nextOpen: boolean) {
    if (archiving.current) return;
    setOpen(nextOpen);
    if (nextOpen) {
      void loadPreview();
    } else {
      request.current += 1;
      setPreview(null);
      setError(null);
    }
  }

  async function archive() {
    if (archiving.current || !open || !preview) return;
    archiving.current = true;
    setPending(true);
    try {
      const result = await removeHevyHistoryImport(batchId, preview);
      if (!result.ok) {
        setPreview(null);
        setError(result.reason);
        return;
      }
      setOpen(false);
      setPreview(null);
      router.refresh();
      toast.success("Import batch archived", {
        description: "Exercise matches and review decisions are kept for recovery.",
        action: {
          label: "Undo",
          onClick: async () => {
            try {
              const restored = await restoreArchiveOperation(result.operationId);
              if (restored.ok) {
                toast.success("Import batch restored");
                router.refresh();
              } else {
                toast.error(restored.reason);
              }
            } catch {
              toast.error("Repbook could not confirm the restore. Check History and Archive.");
            }
          },
        },
      });
    } catch {
      setPreview(null);
      setError("Repbook could not confirm the archive. Check Archive before trying again.");
    } finally {
      archiving.current = false;
      setPending(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger render={<Button size="touch" variant="outline" />}>
        <Archive className="size-3.5" /> Archive import
      </DialogTrigger>
      <DialogContent showCloseButton={!pending} className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader className="min-w-0 pr-5">
          <DialogTitle className="[overflow-wrap:anywhere]">Archive {filename}?</DialogTitle>
          <DialogDescription>
            If you confirm, Repbook will verify a backup and then hide these records from
            History, Coach, progress and exports. You can restore them later.
          </DialogDescription>
        </DialogHeader>
        {!preview && !error && <p role="status">Checking this import…</p>}
        {preview && (
          <div className="rounded-lg border bg-muted/30 p-3 text-sm">
            <p className="font-medium">Records to archive</p>
            <p className="mt-1 leading-relaxed text-muted-foreground">
              {preview.importBatches} import batch · {preview.workouts} workouts ·{" "}
              {preview.sessionExerciseGroups} exercise groups ·{" "}
              {preview.exerciseOccurrences} exercises · {preview.sessionOccurrences} planned sets and warm-ups ·{" "}
              {preview.sessionOccurrenceMutations} save confirmations · {preview.sets} sets ·{" "}
              {preview.notes} notes · {preview.contextualNotes} contextual notes ·{" "}
              {preview.painLogs} pain logs · {preview.fatigueLogs} fatigue logs ·{" "}
              {preview.coachingMessages} Coach messages · {preview.recommendations} recommendations
            </p>
            <p className="mt-2 text-xs text-muted-foreground">
              Kept for recovery · {preview.importFiles} import file records ·{" "}
              {preview.reviewDecisions} review decisions · {preview.reviewedMappings} exercise matches ·{" "}
              {preview.customExercises} custom exercises · {preview.warnings} warnings.
            </p>
            {preview.previouslyArchivedWorkouts > 0 && (
              <p className="mt-2 text-xs text-muted-foreground">
                Already archived separately · {preview.previouslyArchivedWorkouts} workouts.
                Those workouts stay with their earlier archive.
              </p>
            )}
          </div>
        )}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <DialogClose disabled={pending} render={<Button size="touch" variant="outline" />}>
            Cancel
          </DialogClose>
          {error ? (
            <Button size="touch" variant="outline" onClick={() => void loadPreview()}>Retry preview</Button>
          ) : (
            <Button size="touch" variant="destructive" disabled={!preview || pending} onClick={() => void archive()}>
              {pending ? "Protecting and archiving…" : "Create snapshot and archive"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
