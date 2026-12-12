"use client";

import { useState } from "react";
import Link from "next/link";
import { Popover } from "@base-ui/react/popover";
import {
  Archive,
  ChevronDown,
  Download,
  FilePenLine,
} from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { HistoryRefreshButton } from "@/components/history/history-refresh-button";
import { TestDataControls } from "@/components/history/test-data-controls";
import { BulkActivityArchiveButton } from "@/components/history/bulk-activity-archive-button";
import { ContextualNoteManager } from "@/components/contextual-notes/contextual-note-manager";
import { openContextualNoteComposer } from "@/lib/contextual-note-ui";
import type {
  BulkActivityArchivePreview,
  SampleHistoryArchivePreview,
} from "@/services/archive";
import type { HistoryRangeKey } from "@/services/history-report";

export function HistoryMoreMenu({
  briefRange,
  testSessionCount,
  samplePreview,
  activityArchivePreview,
}: {
  briefRange: HistoryRangeKey;
  testSessionCount: number;
  samplePreview: SampleHistoryArchivePreview | null;
  activityArchivePreview: BulkActivityArchivePreview;
}) {
  const [open, setOpen] = useState(false);

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        render={<Button variant="outline" aria-label="More History actions" />}
      >
        More
        <ChevronDown className="hidden size-3.5 @min-[12rem]:block" aria-hidden="true" />
      </Popover.Trigger>
      <Popover.Portal keepMounted>
        <Popover.Positioner sideOffset={8} align="end" className="z-50">
          <Popover.Popup className="max-h-[var(--available-height)] w-[min(20rem,calc(100vw-2rem))] max-w-[var(--available-width)] overflow-y-auto overscroll-contain rounded-2xl border bg-popover p-3 text-popover-foreground shadow-lg outline-none transition data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0">
            <Popover.Title className="px-1 text-sm font-semibold">
              History actions
            </Popover.Title>
            <Popover.Description className="mt-0.5 px-1 text-xs text-muted-foreground">
              Add context, prepare a useful download, or manage recoverable History records.
            </Popover.Description>
            <div className="mt-3 grid grid-cols-1 gap-2 [&_:is(a,button)]:h-auto [&_:is(a,button)]:min-h-11 [&_:is(a,button)]:w-full [&_:is(a,button)]:justify-start [&_:is(a,button)]:py-2 [&_:is(a,button)]:text-left [&_:is(a,button)]:whitespace-normal">
              <Button
                type="button"
                variant="outline"
                data-testid="contextual-note-trigger"
                onClick={() => {
                  setOpen(false);
                  window.setTimeout(openContextualNoteComposer, 0);
                }}
              >
                <FilePenLine aria-hidden="true" /> Add History note
              </Button>
              <Link
                href={`/export?briefRange=${briefRange}#training-brief`}
                className={buttonVariants({
                  variant: "outline",
                })}
              >
                <Download className="size-4" aria-hidden="true" />
                Prepare training brief
              </Link>
              <Link
                href="/export"
                className={buttonVariants({
                  variant: "outline",
                })}
              >
                <Download className="size-4" aria-hidden="true" />
                Downloads &amp; backup
              </Link>
              <HistoryRefreshButton />
              <div
                className="[&_[data-slot=button]]:border [&_[data-slot=button]]:bg-background"
                onClick={() => setOpen(false)}
              >
                <ContextualNoteManager />
              </div>
              <Link
                href="/archive"
                className={buttonVariants({
                  variant: "outline",
                })}
              >
                <Archive className="size-4" aria-hidden="true" />
                Open Archive
              </Link>
              <div className="border-t pt-2">
                <TestDataControls
                  testSessionCount={testSessionCount}
                  samplePreview={samplePreview}
                />
              </div>
              <BulkActivityArchiveButton preview={activityArchivePreview} />
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
