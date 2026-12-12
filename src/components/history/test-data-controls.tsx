"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Archive, Database } from "lucide-react";
import { toast } from "sonner";
import { archiveWorkoutTestData, loadWorkoutTestData } from "@/app/actions/history";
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
import type { SampleHistoryArchivePreview } from "@/services/archive";

type Mode = "load" | "archive";

export function TestDataControls({
  testSessionCount,
  samplePreview,
}: {
  testSessionCount: number;
  samplePreview: SampleHistoryArchivePreview | null;
}) {
  const router = useRouter();
  const [mode, setMode] = useState<Mode | null>(null);
  const [reviewedDigest, setReviewedDigest] = useState<string | null>(null);
  const previewChanged =
    mode === "archive" && reviewedDigest !== samplePreview?.membershipDigest;
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function runLoad() {
    setError(null);
    setMessage(null);
    startTransition(async () => {
      try {
        const result = await loadWorkoutTestData();
        if (!result.ok) {
          setError(result.message);
          router.refresh();
          return;
        }
        setMode(null);
        setMessage(`${result.count} sample workouts are ready to explore.`);
        router.refresh();
      } catch {
        setError("Could not confirm the load. Check History before trying again.");
        router.refresh();
      }
    });
  }

  function runArchive() {
    if (!samplePreview || previewChanged) return;
    setError(null);
    setMessage(null);
    startTransition(async () => {
      try {
        const result = await archiveWorkoutTestData(samplePreview);
        if (!result.ok) {
          setError(result.reason);
          return;
        }
        setMode(null);
        toast.success("Sample history archived", {
          description: "You can restore these workouts from Archive.",
          action: {
            label: "Undo",
            onClick: async () => {
              try {
                const restored = await restoreArchiveOperation(result.operationId);
                if (restored.ok) {
                  toast.success("Sample history restored");
                } else {
                  toast.error(restored.reason);
                }
              } catch {
                toast.error("Could not confirm the restore. Check Archive.");
              } finally {
                router.refresh();
              }
            },
          },
        });
      } catch {
        setError("Could not confirm the archive. Check History before trying again.");
      } finally {
        router.refresh();
      }
    });
  }

  function describe(count: number, label: string) {
    return count > 0 ? `${count} ${label}${count === 1 ? "" : "s"}` : null;
  }

  const sampleScope = samplePreview
    ? [
        describe(samplePreview.workouts, "workout"),
        describe(samplePreview.sessionExerciseGroups, "exercise group"),
        describe(samplePreview.exerciseOccurrences, "exercise"),
        describe(samplePreview.sets, "set"),
        describe(samplePreview.notes, "workout note"),
        describe(samplePreview.contextualNotes, "attached note"),
        describe(samplePreview.painLogs, "pain flag"),
        describe(samplePreview.fatigueLogs, "fatigue check-in"),
        describe(samplePreview.coachingMessages, "Coach message"),
        describe(samplePreview.recommendations, "linked suggestion"),
        describe(samplePreview.sessionOccurrences, "planned step"),
        describe(samplePreview.sessionOccurrenceMutations, "step change"),
        describe(samplePreview.progressionJobs, "progress check"),
        describe(samplePreview.progressionJobInputSessions, "progress check input"),
        describe(samplePreview.recordVersions, "earlier version"),
        describe(samplePreview.sessionEquipmentSnapshots, "equipment setup"),
        describe(samplePreview.sessionEquipmentSelectionReceipts, "equipment choice"),
      ].filter(Boolean).join(" · ")
    : null;

  return (
    <div className="flex flex-col items-start gap-2">
      {testSessionCount === 0 ? (
        <Button
          variant="outline"
          className="h-auto min-h-8 max-w-full whitespace-normal"
          onClick={() => setMode("load")}
        >
          <Database className="size-4" /> Load test data
        </Button>
      ) : (
        <Button
          variant="outline"
          className="h-auto min-h-8 max-w-full whitespace-normal text-destructive"
          onClick={() => {
            setReviewedDigest(samplePreview?.membershipDigest ?? null);
            setMode("archive");
          }}
        >
          <Archive className="size-4" /> Archive sample history
        </Button>
      )}
      {message && (
        <p className="text-xs text-success" role="status">
          {message}
        </p>
      )}

      <Dialog
        open={mode !== null}
        onOpenChange={(open) => {
          if (!open && !pending) {
            setMode(null);
            setError(null);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {mode === "archive"
                ? "Archive the sample history?"
                : "Load a full sample history?"}
            </DialogTitle>
            <DialogDescription>
              {mode === "archive"
                ? "Repbook verifies a safety snapshot first, then archives confirmed sample workouts and linked records together. You can undo this. Workouts with only a matching name stay in History for individual review."
                : "Add 12 weeks of sample workouts, including notes, fatigue and pain flags. They appear alongside your workouts and can affect reports until you archive them. Older workouts with similar names stay separate."}
            </DialogDescription>
          </DialogHeader>
          {mode === "archive" && sampleScope && (
            <div className="rounded-xl bg-muted/60 p-3 text-sm">
              <p className="font-medium">Exact scope</p>
              <p className="mt-1 text-muted-foreground">{sampleScope}</p>
            </div>
          )}
          {(error || previewChanged) && (
            <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {previewChanged ? "Sample history changed. Close this window and review it again." : error}
            </p>
          )}
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />} disabled={pending}>
              Cancel
            </DialogClose>
            <Button
              variant={mode === "archive" ? "destructive" : "default"}
              onClick={mode === "archive" ? runArchive : runLoad}
              disabled={pending || previewChanged || (mode === "archive" && !samplePreview)}
            >
              {mode === "archive"
                ? pending
                  ? "Archiving…"
                  : "Archive sample history"
                : pending
                  ? "Building sample history…"
                  : "Load Sample History"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
