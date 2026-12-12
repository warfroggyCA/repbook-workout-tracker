import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";

export default function DeletionPreviewUnavailable() {
  return (
    <main
      aria-labelledby="deletion-preview-title"
      className="mx-auto flex max-w-3xl flex-col gap-4 p-4 sm:p-6 lg:p-8"
    >
      <h1 id="deletion-preview-title" className="text-2xl font-semibold tracking-tight sm:text-3xl">
        Deletion preview unavailable
      </h1>
      <p className="text-sm leading-relaxed text-muted-foreground">
        Check which records are still in Archive before trying again.
      </p>
      <Link
        href="/archive"
        className={buttonVariants({ size: "touch", className: "self-start" })}
      >
        <ArrowLeft aria-hidden="true" /> Back to Archive
      </Link>
    </main>
  );
}
