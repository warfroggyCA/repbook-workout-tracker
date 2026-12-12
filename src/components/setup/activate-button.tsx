"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { activateSetupProgram } from "@/app/actions/setup";
import { Button } from "@/components/ui/button";

export function ActivateButton({ disabled, reviewDigest }: { disabled: boolean; reviewDigest: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <div className="flex flex-col gap-2">
      {error && (
        <p role="alert" className="rounded-md bg-destructive/10 px-2 py-1.5 text-sm text-destructive">
          {error}
        </p>
      )}
      <Button
        size="lg"
        disabled={disabled || pending}
        onClick={() => {
          setError(null);
          startTransition(async () => {
            try {
              const result = await activateSetupProgram(reviewDigest);
              if (!result.ok) {
                setError(result.reason);
                return;
              }
              router.push("/today");
            } catch {
              setError("We couldn’t confirm activation. Check Today before trying again.");
            }
          });
        }}
      >
        {pending ? "Activating…" : "Activate program"}
      </Button>
    </div>
  );
}
