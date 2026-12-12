"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { Pin, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { updateSnapshotMetadata } from "@/app/actions/snapshots";
import { BackupDownload } from "@/components/recovery/backup-download";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

export function SnapshotMetadataForm({
  snapshotId,
  created,
  initialName,
  initialNote,
  initialPinned,
  canDownload,
}: {
  snapshotId: string;
  created: string;
  initialName: string;
  initialNote: string | null;
  initialPinned: boolean;
  canDownload: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(initialName);
  const [note, setNote] = useState(initialNote ?? "");
  const [pinned, setPinned] = useState(initialPinned);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function beginEditing() {
    setError(null);
    setName(initialName);
    setNote(initialNote ?? "");
    setPinned(initialPinned);
    setEditing(true);
  }

  if (!editing) {
    return (
      <div className="flex flex-wrap gap-2">
        <Button size="touch" variant="outline" onClick={beginEditing}>
          {initialPinned && <Pin className="size-3.5" />} Edit details
        </Button>
        {canDownload && (
          <>
            <Button
              size="touch"
              variant="outline"
              render={<Link href={`/recovery/${snapshotId}/restore`} />}
              nativeButton={false}
            >
              <RotateCcw className="size-3.5" /> Preview restore
            </Button>
            <BackupDownload
              source="snapshot"
              id={snapshotId}
              name={initialName}
              created={created}
            />
          </>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2 rounded-lg border bg-background p-3">
      <label className="grid gap-1 text-sm">
        Snapshot name
        <Input
          className="min-h-11"
          disabled={pending}
          value={name}
          maxLength={120}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <label className="grid gap-1 text-sm">
        Note (optional)
        <Textarea
          disabled={pending}
          value={note}
          maxLength={1000}
          onChange={(event) => setNote(event.target.value)}
        />
      </label>
      <label className="flex items-center gap-2 text-xs">
        <input
          type="checkbox"
          disabled={pending}
          checked={pinned}
          onChange={(event) => setPinned(event.target.checked)}
        />
        Pinned
      </label>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button
          size="touch"
          disabled={pending || !name.trim()}
          onClick={() =>
            startTransition(async () => {
              setError(null);
              const result = await updateSnapshotMetadata(snapshotId, {
                name,
                note: note || null,
                pinned,
              }).catch(() => ({
                ok: false as const,
                reason: "Check the snapshot details before trying again. Your edits may already be saved.",
              }));
              if (!result.ok) {
                setError(result.reason);
                return;
              }
              toast.success("Snapshot details updated", {
                description: "The backup itself hasn’t changed.",
              });
              setEditing(false);
            })
          }
        >
          {pending ? "Saving…" : "Save"}
        </Button>
        <Button size="touch" variant="ghost" disabled={pending} onClick={() => setEditing(false)}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
