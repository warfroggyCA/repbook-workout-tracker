"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  approveRecommendation,
  deferRecommendation,
  dismissRecommendationNotice,
  rejectRecommendation,
  resumeRecommendation,
} from "@/app/actions/recommendations";
import {
  deploymentRecoveryRequired,
  isDocumentActionTimeout,
  reportDeploymentMismatch,
  reportDocumentActionTimeout,
  withDocumentActionDeadline,
} from "@/lib/deployment-recovery";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  CalendarClock,
  ChevronDown,
  ExternalLink,
  ListChecks,
  Minus,
  Plus,
} from "lucide-react";
import type { ReviewEvidenceItem } from "@/services/review-decisions";
import type { ReviewEvidenceLink, ReviewEvidenceState } from "@/services/review-evidence";

export type RecommendationCardData = {
  id: string;
  ruleId: string | null;
  source: "rule" | "ai";
  exerciseName: string | null;
  reason: string;
  kind: string;
  fromLoad: number | null;
  toLoad: number | null;
  loadUnit: "lb" | "kg" | null;
  suggestedExercise: string | null;
  alternatives: string[];
  evidence: ReviewEvidenceItem[];
  reviewRevision: number;
  deferRevision: number;
  deferredAt: string | null;
  revisitOn: string | null;
  deferReason: string | null;
  createdAt: string;
  createdAtLabel: string;
  evidenceState: ReviewEvidenceState;
  evidenceExplanation: string;
  evidenceLinks: ReviewEvidenceLink[];
  actionable: boolean;
  producer: "progression_rules" | "pain_consistency" | "external_analysis" | null;
  sourceVersion: string | null;
  limitations: string[];
  proposedEffect: string;
  externalRequestedOutcome: string | null;
};

export function RecommendationCard({
  rec,
  loadStep,
}: {
  rec: RecommendationCardData;
  loadStep: number;
}) {
  const router = useRouter();
  const titleId = useId();
  const [transitionPending, startTransition] = useTransition();
  const [needsReload, setNeedsReload] = useState(false);
  const decisionInFlight = useRef(false);
  const pending = transitionPending || needsReload;
  const [editedLoad, setEditedLoad] = useState<number | null>(rec.toLoad);
  const [revisitOn, setRevisitOn] = useState(rec.revisitOn ?? "");
  const [deferReason, setDeferReason] = useState(rec.deferReason ?? "");
  const [externalOutcome, setExternalOutcome] = useState(rec.externalRequestedOutcome ?? "");
  const [error, setError] = useState<string | null>(null);

  const isLoadChange = rec.kind === "load_change";
  const isHold = rec.kind === "hold";
  const isExternal = rec.kind === "external_review";
  const edited = isLoadChange && editedLoad !== rec.toLoad;
  const externalEdited =
    isExternal && externalOutcome.trim() !== rec.externalRequestedOutcome;
  const deferred = rec.deferredAt != null;
  const evidenceStateLabel = rec.evidenceState === "supported"
    ? "Ready to review"
    : rec.evidenceState === "external"
      ? "Imported advice"
      : rec.evidenceState === "contradictory"
        ? "Conflicting details"
        : rec.evidenceState === "stale"
          ? "Needs updating"
          : "Not enough detail";

  function decide(action: "approve" | "reject" | "dismiss" | "defer" | "resume") {
    if (decisionInFlight.current || needsReload) return;
    if (deploymentRecoveryRequired()) {
      setNeedsReload(true);
      setError("Reload Review to check the saved decision before trying again.");
      return;
    }
    decisionInFlight.current = true;
    setError(null);
    startTransition(async () => {
      try {
        if (action === "approve") {
          const result = await withDocumentActionDeadline(approveRecommendation({
            recommendationId: rec.id,
            expectedReviewRevision: rec.reviewRevision,
            expectedDeferRevision: rec.deferRevision,
            editedToLoad:
              isLoadChange && editedLoad != null ? editedLoad : undefined,
            editedRequestedOutcome:
              isExternal && externalOutcome.trim()
                ? externalOutcome.trim()
                : undefined,
          }));
          if (!result.ok) {
            setError(result.reason);
            return;
          }
        } else if (action === "reject") {
          const result = await withDocumentActionDeadline(rejectRecommendation({
            recommendationId: rec.id,
            expectedReviewRevision: rec.reviewRevision,
            expectedDeferRevision: rec.deferRevision,
          }));
          if (!result.ok) {
            setError(result.reason);
            return;
          }
        } else if (action === "dismiss") {
          const result = await withDocumentActionDeadline(dismissRecommendationNotice({
            recommendationId: rec.id,
          }));
          if (!result.ok) {
            router.refresh();
            setError(result.reason);
            return;
          }
        } else if (action === "defer") {
          const result = await withDocumentActionDeadline(deferRecommendation({
            recommendationId: rec.id,
            expectedReviewRevision: rec.reviewRevision,
            expectedDeferRevision: rec.deferRevision,
            revisitOn: revisitOn || undefined,
            reason: deferReason || undefined,
          }));
          if (!result.ok) {
            setError(result.reason);
            return;
          }
        } else {
          const result = await withDocumentActionDeadline(resumeRecommendation({
            recommendationId: rec.id,
            expectedReviewRevision: rec.reviewRevision,
            expectedDeferRevision: rec.deferRevision,
          }));
          if (!result.ok) {
            setError(result.reason);
            return;
          }
          setRevisitOn("");
          setDeferReason("");
        }
        router.refresh();
      } catch (cause) {
        if (isDocumentActionTimeout(cause)) reportDocumentActionTimeout();
        else reportDeploymentMismatch(cause);
        setNeedsReload(true);
        setError("The decision has not been confirmed. It may still have been saved. Reload Review to check the result before making another decision.");
      } finally {
        decisionInFlight.current = false;
      }
    });
  }

  return (
    <section
      id={`recommendation-${rec.id}`}
      data-ui-surface="selected"
      tabIndex={-1}
      className="one-next-decision ui-surface scroll-mt-20 p-3 sm:p-4"
      aria-labelledby={titleId}
    >
      <div className="mb-1 flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="ui-metadata text-primary">
            {isHold ? "Automatic status" : isExternal ? "External AI proposal · you decide" : "Decision required"}
          </p>
          <h3 id={titleId} className="ui-section-title">
            {rec.exerciseName ?? "Program"}
          </h3>
        </div>
        <Badge
          variant="outline"
          className="h-auto min-h-5 max-w-full whitespace-normal break-words text-left"
        >
          {isHold ? (
            "Load held"
          ) : (
            rec.source === "rule" ? "Rule-based proposal" : "AI proposal"
          )}
        </Badge>
      </div>

      {isLoadChange && !deferred && rec.actionable && (
        <div className="one-next-target" data-testid="next-session-target" data-ui-essential="true">
          <p className="one-next-eyebrow">Proposed next target</p>
          <p className="one-next-target-value tabular-nums">
            {editedLoad ?? rec.toLoad ?? "Not recorded"} <span>{rec.loadUnit ?? "unit not recorded"}</span>
          </p>
          <p className="mt-2 text-sm">
            Current target: {rec.fromLoad == null ? "Not recorded" : `${rec.fromLoad} ${rec.loadUnit ?? "unit not recorded"}`}
            {edited ? " · You edited the proposal" : ""}
          </p>
          <div className="mt-3 text-sm leading-relaxed">
            <p className="font-semibold">Why this appeared</p>
            <p className="mt-1">{rec.reason}</p>
          </div>
        </div>
      )}
      {rec.kind === "substitution" && rec.suggestedExercise && (
        <p className="text-sm font-medium">
          Switch to: {rec.suggestedExercise}
        </p>
      )}

      <div className="ui-surface mt-3 p-3" data-ui-surface="inset">
        <p className="ui-metadata">
          {isHold
            ? "Current effect"
            : isExternal
              ? "Proposed future Review direction"
              : "Proposed future Program effect"}
        </p>
        <p className="mt-1 text-sm font-medium leading-relaxed">
          {rec.proposedEffect}
        </p>
        {edited && (
          <p className="mt-2 text-sm font-medium" role="status">
            You changed the proposed target to {editedLoad} {rec.loadUnit}.
            Approving uses your edited target instead of the original proposal above.
          </p>
        )}
        {rec.kind === "substitution" && (
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
            Keeps sets, reps, rest and group position. The old exercise’s target
            load, exercise notes, set cues and attached warm-ups will not carry
            over. General warm-ups and other exercises stay unchanged.
          </p>
        )}
      </div>

      {!(isLoadChange && !deferred && rec.actionable) && <div className="mt-3">
        <p className="ui-metadata">Why this appeared</p>
        <p className="mt-1 text-sm text-muted-foreground">
          {rec.reason}
        </p>
      </div>}
      {isLoadChange && <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
        Your completed workout keeps its original targets and results.
      </p>}

      {rec.alternatives.length > 0 && (
        <p className="mt-1 text-xs text-muted-foreground">
          Other options: {rec.alternatives.join(", ")}
        </p>
      )}

      <details className="group ui-surface mt-3 p-3" data-ui-surface="inset">
        <summary className="flex min-h-11 cursor-pointer list-none flex-wrap items-center justify-between gap-3 rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
          <span className="flex min-w-0 items-center gap-1.5 text-sm font-medium text-primary">
            <ListChecks className="size-3.5" aria-hidden="true" />
            How calculated
          </span>
          <span className="flex max-w-full flex-wrap items-center gap-2">
            <Badge
              className="h-auto min-w-0 max-w-full whitespace-normal break-words"
              variant={
                rec.evidenceState === "supported" || rec.evidenceState === "external"
                  ? "secondary"
                  : "outline"
              }
            >
              {evidenceStateLabel}
            </Badge>
            <ChevronDown
              className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180 motion-reduce:transition-none"
              aria-hidden="true"
            />
          </span>
        </summary>

        <div className="mt-3 border-t pt-3">
          <p className="text-xs leading-relaxed text-muted-foreground">
            {rec.evidenceExplanation}
          </p>

          <section className="mt-3" aria-label="Observed basis">
            <h4 className="text-sm font-medium">Observed basis</h4>
            {rec.evidence.length > 0 ? (
              <dl className="mt-2 flex flex-col gap-1.5 text-xs">
                {rec.evidence.map((item) => (
                  <div
                    key={`${item.label}-${item.value}`}
                    className="flex flex-wrap justify-between gap-x-3 gap-y-0.5"
                  >
                    <dt className="text-muted-foreground">{item.label}</dt>
                    <dd className="font-medium tabular-nums">{item.value}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="mt-2 text-xs text-muted-foreground">
                No supporting signal details were stored with this proposal.
              </p>
            )}
            {rec.evidenceLinks.length > 0 && (
              <ul className="mt-3 space-y-1.5 border-t pt-2 text-xs">
                {rec.evidenceLinks.map((link) => (
                  <li key={`${link.kind}-${link.id}`}>
                    <Link
                      data-ui-touch
                      className="inline-flex items-center gap-1 text-primary underline-offset-2 hover:underline"
                      href={link.href}
                    >
                      {link.label}
                      <ExternalLink className="size-3" aria-hidden="true" />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="mt-4" aria-label="Method and limitations">
            <h4 className="text-sm font-medium">Method and limitations</h4>
            <dl className="mt-2 grid gap-2 text-xs sm:grid-cols-2">
              <div><dt className="text-muted-foreground">Producer</dt><dd className="font-medium">{rec.producer?.replaceAll("_", " ") ?? rec.source}</dd></div>
              <div><dt className="text-muted-foreground">Source version</dt><dd className="break-all font-medium">{rec.sourceVersion ?? "Older record / details missing"}</dd></div>
              <div><dt className="text-muted-foreground">Rule</dt><dd className="break-all font-medium">{rec.ruleId?.replaceAll("_", " ") ?? rec.kind}</dd></div>
              <div><dt className="text-muted-foreground">Created</dt><dd className="font-medium"><time dateTime={rec.createdAt}>{rec.createdAtLabel}</time></dd></div>
              <div><dt className="text-muted-foreground">Confidence</dt><dd className="font-medium">Not scored</dd></div>
              <div><dt className="text-muted-foreground">Portability</dt><dd className="font-medium">{rec.sourceVersion ? "Included in exports and backups" : "Some older details are missing"}</dd></div>
            </dl>
            <ul className="mt-3 list-disc space-y-1 pl-4 text-xs text-muted-foreground">
              {rec.limitations.map((limitation) => <li key={limitation}>{limitation}</li>)}
            </ul>
          </section>
        </div>
      </details>

      {isLoadChange && (
        <div className="mt-2 flex items-center gap-2">
          <span className="text-xs text-muted-foreground">Adjust:</span>
          <Button
            variant="outline"
            size="icon-sm"
            className="min-h-11 min-w-11"
            disabled={pending}
            onClick={() =>
              setEditedLoad((l) => Math.max(0, (l ?? 0) - loadStep))
            }
            aria-label="Decrease load"
          >
            <Minus className="size-3.5" />
          </Button>
          <output
            role="status"
            aria-live="polite"
            aria-label="Adjusted load"
            className="min-w-12 text-center text-sm font-medium tabular-nums"
          >
            {editedLoad ?? "—"}
          </output>
          <Button
            variant="outline"
            size="icon-sm"
            className="min-h-11 min-w-11"
            disabled={pending}
            onClick={() => setEditedLoad((l) => (l ?? 0) + loadStep)}
            aria-label="Increase load"
          >
            <Plus className="size-3.5" />
          </Button>
        </div>
      )}

      {isExternal && !deferred && (
        <div className="mt-3 rounded-lg border p-3">
          <label className="grid gap-2 text-xs font-medium">
            Direction to accept for future Review
            <textarea
              className="min-h-24 rounded-md border bg-background p-3 text-sm font-normal leading-6"
              maxLength={1_000}
              value={externalOutcome}
              onChange={(event) => setExternalOutcome(event.target.value)}
            />
          </label>
          <p className="mt-2 text-xs text-muted-foreground">
            Accepting records this direction and your decision atomically. It does not edit or publish your Program, active workout, or completed history.
          </p>
        </div>
      )}

      {transitionPending && (
        <p role="status" className="mt-2 text-sm">Saving your decision and checking the current Program…</p>
      )}
      {needsReload && (
        <Button className="mt-2 min-h-11 w-full" variant="outline" onClick={() => window.location.reload()}>
          Reload and check decision
        </Button>
      )}
      {error && (
        <p
          role="alert"
          data-ui-state="needs_attention"
          className="ui-state mt-2 px-2 py-1.5 text-xs text-destructive"
        >
          {error}
        </p>
      )}

      {error && !needsReload && (
        <div className="mt-2 flex flex-wrap gap-4 text-sm">
          <Link href="/program" className="underline">Review Program</Link>
          <Link href="/settings" className="underline">Settings and Data recovery</Link>
          <Button variant="outline" size="sm" onClick={() => router.refresh()}>Refresh Review</Button>
        </div>
      )}
      {!isHold && deferred && (
        <div className="ui-state mt-3 p-3 text-sm" data-ui-state="retained">
          <p className="font-medium">Review deferred</p>
          <p className="mt-1 text-xs text-muted-foreground">
            {rec.revisitOn ? `Revisit on ${rec.revisitOn}.` : "No revisit date was chosen."}
            {rec.deferReason ? ` ${rec.deferReason}` : ""}
          </p>
          <Button className="mt-2 min-h-11 w-full" variant="outline" disabled={pending} onClick={() => decide("resume")}>
            Resume review
          </Button>
        </div>
      )}

      {!isHold && !deferred && (
        <details className="ui-surface mt-3 p-3" data-ui-surface="inset">
          <summary className="flex cursor-pointer items-center gap-2 text-sm font-medium">
            <CalendarClock className="size-4 text-primary" /> Decide later
          </summary>
          <div className="mt-3 grid gap-3">
            <label className="grid gap-1 text-xs">
              Optional revisit date
              <input className="min-h-11 rounded-md border bg-background px-3 text-sm" type="date" value={revisitOn} onChange={(event) => setRevisitOn(event.target.value)} />
            </label>
            <label className="grid gap-1 text-xs">
              Optional note
              <textarea className="min-h-20 rounded-md border bg-background p-3 text-sm" maxLength={500} value={deferReason} onChange={(event) => setDeferReason(event.target.value)} />
            </label>
            <Button className="min-h-11 w-full" variant="outline" disabled={pending} onClick={() => decide("defer")}>
              Defer review
            </Button>
          </div>
        </details>
      )}

      <div
        className={`one-next-decision-actions mt-3 grid grid-cols-1 gap-2 ${
          isHold ? "" : "min-[22rem]:grid-cols-2"
        }`}
      >
        {!isHold && !deferred && (
          <Button
            className="min-h-11 w-full"
            disabled={pending || !rec.actionable || (isExternal && externalOutcome.trim().length === 0)}
            onClick={() => decide("approve")}
          >
            {isExternal
              ? externalEdited
                ? "Accept edited direction"
                : "Accept for future Review"
              : edited
                ? "Approve edited"
                : "Approve"}
          </Button>
        )}
        {!deferred && (
          <Button
            variant="outline"
            className="min-h-11 w-full"
            disabled={pending}
            onClick={() => decide(isHold ? "dismiss" : "reject")}
          >
            {isHold ? "Dismiss notice" : "Reject"}
          </Button>
        )}
      </div>
      {!isHold && !deferred && !rec.actionable && (
        <p className="mt-2 text-xs text-muted-foreground">This suggestion cannot be applied. Check the details above, reject it, or come back later.</p>
      )}
    </section>
  );
}
