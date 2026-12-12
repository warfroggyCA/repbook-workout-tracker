"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { ShieldCheck, Trash2 } from "lucide-react";
import { permanentlyDeleteArchiveOperation } from "@/app/actions/permanent-delete";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { DOCUMENT_ACTION_DEADLINE_MS } from "@/lib/deployment-recovery";
import { PERMANENT_DELETE_CONFIRMATION } from "@/lib/permanent-delete-confirmation";

export function PermanentDeleteForm({
  operationId,
  reviewKey,
  summary,
}: {
  operationId: string;
  reviewKey: string;
  summary: string;
}) {
  const [acknowledged, setAcknowledged] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState<string | null>(null);
  const submitted = useRef(false);
  const [slow, setSlow] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [pending, startTransition] = useTransition();
  const mismatch = !PERMANENT_DELETE_CONFIRMATION.startsWith(confirmation);
  const ready = acknowledged && confirmation === PERMANENT_DELETE_CONFIRMATION;

  // Keep listening for the result. A slow backup is not a failed deletion,
  // and a page check must never resend the original action.
  useEffect(() => {
    if (!pending) return;
    const timer = window.setTimeout(() => setSlow(true), DOCUMENT_ACTION_DEADLINE_MS);
    return () => window.clearTimeout(timer);
  }, [pending]);

  // Normally the server-rendered receipt replaces this form. If rendering
  // takes longer, acknowledge the completed action and never offer it again.
  if (confirmed) {
    return (
      <div className="space-y-3">
        <p role="status">Repbook permanently deleted the selected records.</p>
        <Button type="button" size="touch" onClick={() => window.location.reload()}>
          View deletion details
        </Button>
      </div>
    );
  }

  if (error || slow) {
    return (
      <div className="space-y-3">
        <p role="alert" className="text-sm">
          {error ?? "Still waiting for confirmation. The backup or deletion may still be in progress. Check the result before trying again."}
        </p>
        <Button type="button" size="touch" onClick={() => window.location.reload()}>
          Check deletion status
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-start gap-3 rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-950 dark:border-red-800 dark:bg-red-950/30 dark:text-red-100">
        <Checkbox
          id="delete-acknowledgement"
          disabled={pending}
          checked={acknowledged}
          onCheckedChange={(checked) => setAcknowledged(checked === true)}
        />
        <label htmlFor="delete-acknowledgement" className="leading-relaxed">
          I reviewed the selected records for “{summary}”. I understand I won’t
          be able to restore them from Archive.
        </label>
      </div>
      <div className="space-y-2">
        <label htmlFor="delete-confirmation" className="text-sm font-medium">
          Type {PERMANENT_DELETE_CONFIRMATION} to continue
        </label>
        <Textarea
          id="delete-confirmation"
          className="max-h-32 min-h-11 resize-none"
          rows={2}
          autoComplete="off"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          aria-invalid={mismatch}
          aria-describedby={mismatch ? "delete-phrase-error" : undefined}
          disabled={pending}
          value={confirmation}
          onChange={(event) => setConfirmation(event.target.value)}
        />
        {mismatch ? (
          <p id="delete-phrase-error" role="alert" className="text-sm text-destructive">
            Match the capital letters above. Use one space between the words.
          </p>
        ) : null}
      </div>
      <div className="rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-950 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-100">
        <p className="flex items-center gap-2 font-medium">
          <ShieldCheck className="size-4" /> Repbook saves a backup first
        </p>
        <p className="mt-1 leading-relaxed">
          Repbook checks an encrypted backup of your full account before deleting anything.
          The backup keeps a copy of these records. If the connection drops, check Archive
          and Recovery before trying again.
        </p>
      </div>
      <Button
        type="button"
        variant="destructive"
        size="touch"
        disabled={!ready || pending}
        onClick={() => {
          if (!ready || submitted.current) return;
          submitted.current = true;
          startTransition(async () => {
            const result = await permanentlyDeleteArchiveOperation({
              operationId,
              reviewKey,
              confirmation,
              acknowledged,
            }).catch(() => ({
              ok: false as const,
              reason: "We couldn’t confirm the deletion. Check Archive and Recovery before trying again.",
            }));
            if (!result.ok) {
              setAcknowledged(false);
              setConfirmation("");
              setError(result.reason);
              return;
            }
            setConfirmed(true);
          });
        }}
      >
        <Trash2 className="size-4" />
        {pending ? "Protecting and deleting…" : "Create safety copy and delete permanently"}
      </Button>
    </div>
  );
}
