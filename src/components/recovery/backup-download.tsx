"use client";

import { useEffect, useRef, useState } from "react";
import { checkBackupResponse } from "@/lib/backup-download";
import { captureDeviceSession } from "@/lib/device-session";
import { Download } from "lucide-react";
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

type BackupDownloadProps =
  | { source: "current" }
  | { source: "snapshot"; id: string; name: string; created: string };

export function BackupDownload(props: BackupDownloadProps) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = useRef<AbortController | null>(null);
  const popup = useRef<HTMLDivElement>(null);
  const snapshot = props.source === "snapshot" ? props : null;
  const href = snapshot ? `/api/snapshots/${snapshot.id}/download` : "/api/export/json";

  useEffect(() => () => {
    active.current?.abort();
    active.current = null;
  }, []);

  function changeOpen(next: boolean) {
    active.current?.abort();
    active.current = null;
    setPending(false);
    setError(null);
    setOpen(next);
  }

  async function download() {
    if (active.current) return;
    const current = captureDeviceSession();
    if (!current()) {
      setError("Check your sign-in before downloading this backup.");
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    setError(null);
    const deadline = window.setTimeout(() => controller.abort(), 90_000);
    try {
      // A browser download can start even for an error page. Check the
      // attachment first so a rejected request never appears to be a file.
      const response = await fetch(href, {
        mode: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal: controller.signal,
      });
      const result = await checkBackupResponse(response, snapshot?.id ?? null);
      if (active.current !== controller || !current()) return;
      if (controller.signal.aborted) {
        setError("The download took too long. Try again.");
        return;
      }
      if (!result.ok) {
        setError(result.reason);
        return;
      }
      const url = URL.createObjectURL(result.file);
      try {
        const link = document.createElement("a");
        link.href = url;
        link.download = result.filename;
        link.click();
      } finally {
        window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
      }
      changeOpen(false);
    } catch {
      if (active.current === controller && current()) {
        setError(controller.signal.aborted
          ? "The download took too long. Try again."
          : "We couldn’t download the backup. Check your connection and try again.");
      }
    } finally {
      window.clearTimeout(deadline);
      if (active.current === controller) {
        active.current = null;
        setPending(false);
      }
    }
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger render={<Button size="touch" variant="outline" />}>
        <Download aria-hidden="true" />
        {snapshot ? "Download" : "Download full backup"}
      </DialogTrigger>
      <DialogContent
        ref={popup}
        tabIndex={-1}
        initialFocus={popup}
        className="max-h-[calc(100dvh-2rem)] grid-cols-1 overflow-y-auto [overflow-wrap:anywhere]"
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle className="leading-tight">Download this backup?</DialogTitle>
          <DialogDescription className="space-y-3 leading-relaxed" render={<div />}>
            {snapshot ? (
              <p>
                <strong className="block text-foreground">“{snapshot.name}”</strong>
                Saved {snapshot.created}. This can include records you deleted later.
              </p>
            ) : (
              <p>This includes your current and archived records.</p>
            )}
            <p>
              <strong className="text-foreground">The downloaded file is unencrypted.</strong>{" "}
              Anyone with the file can read your notes, health data and Coach history.
              Keep it private.
            </p>
          </DialogDescription>
        </DialogHeader>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter className="sm:flex-wrap">
          <DialogClose render={<Button size="touch" variant="outline" />}>
            Cancel
          </DialogClose>
          <Button size="touch" className="max-w-full" disabled={pending} onClick={download}>
            {pending ? "Checking file…" : "Download unencrypted JSON"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
