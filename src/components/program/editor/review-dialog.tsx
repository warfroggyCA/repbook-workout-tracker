"use client";

import { useState } from "react";
import { Check, CircleAlert, LoaderCircle, PencilLine, RefreshCw } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { ProgramEditorController } from "@/components/program/editor/use-program-editor-controller";
import {
  describeProgramReviewChange,
  formatProgramReviewValue,
  type ProgramReview,
} from "@/lib/program-editor-client";
import type { ProgramPreflightFinding } from "@/lib/program-preflight";
import { cn } from "@/lib/utils";

type FindingGroup = {
  code: string;
  reason: string;
  severity: ProgramPreflightFinding["severity"];
  findings: ProgramPreflightFinding[];
};

function groupFindings(findings: ProgramPreflightFinding[]) {
  const groupedCodes = new Set([
    "equipment_unavailable",
    "active_avoid_constraint",
    "active_caution_constraint",
    "duration_target_overrun",
    "protected_minimum_tension",
    "recent_pain_association",
  ]);
  const groups = new Map<string, FindingGroup>();
  for (const finding of findings) {
    const key = `${finding.severity}:${finding.code}:${groupedCodes.has(finding.code) ? "" : finding.reason}`;
    const group = groups.get(key);
    if (group) group.findings.push(finding);
    else {
      groups.set(key, {
        code: finding.code,
        reason: finding.reason,
        severity: finding.severity,
        findings: [finding],
      });
    }
  }
  return [...groups.values()].sort(
    (left, right) =>
      Number(right.severity === "blocking") -
      Number(left.severity === "blocking"),
  );
}

function countLabel(count: number, singular: string, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}

function findingGroupCopy(group: FindingGroup) {
  const count = group.findings.length;
  switch (group.code) {
    case "equipment_unavailable":
      return {
        title: `${countLabel(count, "exercise")} ${count === 1 ? "doesn't" : "don't"} match your saved equipment`,
        description:
          "Change these exercises or update your saved equipment before publishing.",
        affectedLabel: countLabel(count, "affected exercise"),
      };
    case "active_avoid_constraint":
      return {
        title: `${countLabel(count, "exercise")} ${count === 1 ? "conflicts" : "conflict"} with something you're avoiding`,
        description:
          "Change these exercises or review the saved limit before publishing.",
        affectedLabel: countLabel(count, "affected exercise"),
      };
    case "active_caution_constraint":
      return {
        title: `${countLabel(count, "exercise")} ${count === 1 ? "matches" : "match"} one of your saved cautions`,
        description: "Have a look before you publish this Program.",
        affectedLabel: countLabel(count, "affected exercise"),
      };
    case "duration_target_overrun":
      return {
        title: `${countLabel(count, "workout day")} may run longer than planned`,
        description:
          "The current estimate is longer than the time target saved for these days.",
        affectedLabel: countLabel(count, "affected day"),
      };
    case "protected_minimum_tension":
      return {
        title: `${countLabel(count, "workout day")} may be hard to shorten`,
        description:
          "Every exercise on these days is marked as must-do or protected.",
        affectedLabel: countLabel(count, "affected day"),
      };
    case "recent_pain_association":
      return {
        title: `${countLabel(count, "exercise")} ${count === 1 ? "has" : "have"} recent pain notes`,
        description:
          "Recent notes are associated with these movements. Repbook is not saying the exercises caused the pain.",
        affectedLabel: countLabel(count, "affected exercise"),
      };
    default:
      return {
        title:
          group.severity === "blocking"
            ? `${countLabel(count, "check")} ${count === 1 ? "needs" : "need"} fixing`
            : `${countLabel(count, "check")} ${count === 1 ? "is" : "are"} worth a look`,
        description: group.reason,
        affectedLabel: countLabel(count, "affected item"),
      };
  }
}

function unique(values: string[]) {
  return [...new Set(values)];
}

function compactReviewValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(compactReviewValue);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item != null && item !== "")
      .map(([key, item]) => [key, compactReviewValue(item)]),
  );
}

export function ReviewDialog({ editor, currentReview, canReview }: { editor: ProgramEditorController; currentReview: ProgramReview | null; canReview: boolean }) {
  const {
    document: programDocument,
    exerciseById,
    reviewing,
    requestReview,
    publishing,
    publish,
    router,
    setActiveTab,
    setActiveDayId,
    setExpandedSlotId,
    dayHeadingRefs,
    slotHeadingRefs,
  } = editor;
  const [confirmedReview, setConfirmedReview] = useState<ProgramReview | null>(null);
  const needsConfirmation = currentReview?.changes.some(change => change.largeGroup);
  const confirmed = currentReview != null && confirmedReview === currentReview;
  const waitingForConfirmation = needsConfirmation && !confirmed;
  const preflightFindings = currentReview?.preflight?.findings ?? [];
  const groupedFindings = groupFindings(preflightFindings);
  const preflightReasons = new Set(
    preflightFindings.map((finding) => finding.reason),
  );
  const otherBlockingErrors = unique(
    (currentReview?.blockingErrors ?? []).filter(
      (error) => !preflightReasons.has(error),
    ),
  );
  const otherCautions = unique(
    (currentReview?.cautions ?? []).filter(
      (caution) => !preflightReasons.has(caution),
    ),
  );
  const blockingFindingCount = preflightFindings.filter(
    (finding) => finding.severity === "blocking",
  ).length;
  return (
    <>
            {!currentReview ? (
              <Card>
                <CardHeader>
                  <CardTitle>
                    <h2 className="text-lg font-semibold">
                      Review before publishing
                    </h2>
                  </CardTitle>
                  <CardDescription>
                    Repbook checks the saved Program, your equipment, and its
                    safety rules. Nothing changes until you publish it.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <Button
                    type="button"
                    className="min-h-11"
                    disabled={!canReview || reviewing}
                    onClick={() => void requestReview()}
                  >
                    {reviewing ? (
                      <LoaderCircle className="animate-spin motion-reduce:animate-none" />
                    ) : (
                      <RefreshCw />
                    )}{" "}
                    Check Program
                  </Button>
                </CardContent>
              </Card>
            ) : (
              <>
                <Card>
                  <CardHeader>
                    <CardTitle>
                      <h2 className="text-lg font-semibold">
                        {currentReview.changes.length === 0
                          ? "No Program changes yet"
                          : currentReview.status === "publishable"
                            ? waitingForConfirmation ? "Check large groups before publishing" : "Ready to publish"
                            : "Needs attention before publishing"}
                      </h2>
                    </CardTitle>
                    <CardDescription>
                      {currentReview.changes.length === 0
                        ? "Make a change in Edit before publishing a new version."
                        : currentReview.status === "publishable"
                          ? waitingForConfirmation
                            ? "Review the exercise order and rest times below. Confirm the large groups at the end of the review."
                            : "Your changes are saved and Repbook found nothing that blocks publication."
                          : "Your changes are saved. Fix the items below before publishing."}
                    </CardDescription>
                  </CardHeader>
                </Card>
                {currentReview.blockingErrors.length > 0 && (
                  <Alert variant="destructive">
                    <CircleAlert />
                    <AlertTitle>Publication is paused</AlertTitle>
                    <AlertDescription>
                      <p>
                        {blockingFindingCount > 0
                          ? `Fix the red ${blockingFindingCount === 1 ? "item" : "items"} below before you publish. Your draft is safe and nothing has been published.`
                          : "Fix the issue below before publishing. Your draft is safe and nothing has been published."}
                      </p>
                      {otherBlockingErrors.length > 0 && (
                        <ul className="mt-2 list-disc space-y-1 pl-5">
                          {otherBlockingErrors.map((item) => (
                          <li key={item}>{item}</li>
                          ))}
                        </ul>
                      )}
                    </AlertDescription>
                  </Alert>
                )}
                {otherCautions.length > 0 && (
                  <Alert className="border-amber-500/50">
                    <CircleAlert />
                    <AlertTitle>Also worth checking</AlertTitle>
                    <AlertDescription>
                      <ul className="list-disc space-y-1 pl-5">
                        {otherCautions.map((item) => (
                          <li key={item}>{item}</li>
                        ))}
                      </ul>
                    </AlertDescription>
                  </Alert>
                )}
                <Card>
                  <CardHeader>
                    <CardTitle>
                      <h2 className="text-lg font-semibold">
                        Before you publish
                      </h2>
                    </CardTitle>
                    <CardDescription>
                      {blockingFindingCount > 0
                        ? "Fix the red items. Yellow items are a heads-up and do not change your Program."
                        : "These checks never change your Program on their own."}
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    {!currentReview.preflight ? (
                      <p className="text-sm text-muted-foreground">
                        These checks are unavailable for this older Program
                        version.
                      </p>
                    ) : currentReview.preflight.findings.length === 0 ? (
                      <p className="text-sm">
                        No problem or warning was found. If Repbook has little or
                        no matching workout history, its time estimate may be
                        less specific.
                      </p>
                    ) : (
                      groupedFindings.map((group) => {
                        const copy = findingGroupCopy(group);
                        return (
                          <article
                            key={`${group.severity}:${group.code}:${group.reason}`}
                            className={cn(
                              "rounded-lg border p-3",
                              group.severity === "blocking"
                                ? "border-destructive/50 bg-destructive/5"
                                : "border-amber-500/50 bg-amber-500/5",
                            )}
                          >
                            <p className="font-medium">{copy.title}</p>
                            <p className="mt-1 text-sm text-muted-foreground">
                              {copy.description}
                            </p>
                            <details className="mt-2">
                              <summary className="min-h-10 cursor-pointer text-sm font-medium">
                                Show {copy.affectedLabel}
                              </summary>
                              <ul className="mt-2 space-y-2">
                                {group.findings.map((finding) => {
                                  const day = programDocument?.days.find(
                                    (candidate) =>
                                      candidate.lineageId ===
                                      finding.dayLineageId,
                                  );
                                  const dayName = day?.name ?? "Program day";
                                  const slot = finding.slotLineageId
                                    ? programDocument?.days
                                        .flatMap(
                                          (candidate) => candidate.exercises,
                                        )
                                        .find(
                                          (candidate) =>
                                            candidate.lineageId ===
                                            finding.slotLineageId,
                                        )
                                    : null;
                                  const slotName = slot
                                    ? (exerciseById.get(slot.exerciseId)?.name ??
                                      "Affected exercise")
                                    : null;
                                  const duration =
                                    group.code === "duration_target_overrun"
                                      ? currentReview.preflight?.durations.find(
                                          (candidate) =>
                                            candidate.dayLineageId ===
                                            finding.dayLineageId,
                                        )
                                      : null;
                                  return (
                                    <li
                                      key={finding.id}
                                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-background p-2"
                                    >
                                      <div>
                                        <p className="text-sm font-medium">
                                          {dayName}
                                          {slotName ? ` · ${slotName}` : ""}
                                        </p>
                                        {duration && day?.intent && (
                                          <p className="text-xs text-muted-foreground">
                                            {duration.minMinutes}–
                                            {duration.maxMinutes} min estimate ·{" "}
                                            {
                                              day.intent.targetDuration
                                                .minMinutes
                                            }
                                            –
                                            {
                                              day.intent.targetDuration
                                                .maxMinutes
                                            }{" "}
                                            min target
                                          </p>
                                        )}
                                        {group.code ===
                                          "recent_pain_association" && (
                                          <p className="text-xs text-muted-foreground">
                                            {countLabel(
                                              finding.evidenceCount,
                                              "recent pain note",
                                            )}
                                          </p>
                                        )}
                                      </div>
                                      <Button
                                        type="button"
                                        variant="outline"
                                        onClick={() => {
                                          setActiveTab("edit");
                                          setActiveDayId(
                                            finding.dayLineageId,
                                          );
                                          if (finding.slotLineageId) {
                                            setExpandedSlotId(
                                              finding.slotLineageId,
                                            );
                                          }
                                          router.push(
                                            `/program/edit?day=${finding.dayLineageId}`,
                                            { scroll: false },
                                          );
                                          requestAnimationFrame(() => {
                                            if (finding.slotLineageId) {
                                              slotHeadingRefs.current
                                                .get(finding.slotLineageId)
                                                ?.focus();
                                            } else {
                                              dayHeadingRefs.current
                                                .get(finding.dayLineageId)
                                                ?.focus();
                                            }
                                          });
                                        }}
                                      >
                                        Edit{" "}
                                        {finding.slotLineageId
                                          ? "exercise"
                                          : "day"}
                                      </Button>
                                    </li>
                                  );
                                })}
                              </ul>
                            </details>
                          </article>
                        );
                      })
                    )}
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader>
                    <CardTitle>
                      <h2 className="text-lg font-semibold">
                        What will change for future workouts
                      </h2>
                    </CardTitle>
                    <CardDescription>
                      This is the exact change list for saved draft revision {currentReview.reviewedRevision}.
                      Publishing uses it only for workouts started afterward.
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    {currentReview.changes.length === 0 ? (
                      <p className="text-sm text-muted-foreground">
                        No future Program changes are included in this review.
                      </p>
                    ) : (
                      <ol className="space-y-2">
                        {currentReview.changes.map((change) => {
                          return (
                            <li key={`${change.kind}:${change.path}`}>
                              {change.kind === "grouping" && typeof change.after === "string" ? (
                                <article className={cn("space-y-2 rounded-lg border p-3 [overflow-wrap:anywhere]", change.largeGroup && "border-amber-500/60")} data-testid="group-change">
                                  <h3 className="font-semibold">{change.label}</h3>
                                  {change.largeGroup && <p className="font-medium">Large group · Check every exercise before publishing.</p>}
                                  <div className="grid gap-3 text-sm sm:grid-cols-2">
                                    <div><strong>Current Program</strong><p className="whitespace-pre-wrap">{String(change.before)}</p></div>
                                    <div><strong>Future Program</strong><p className="whitespace-pre-wrap">{change.after}</p></div>
                                  </div>
                                </article>
                              ) : (
                              <details className="rounded-lg border bg-background p-3">
                                <summary className="min-h-10 cursor-pointer font-medium [overflow-wrap:anywhere]">
                                  {describeProgramReviewChange(change)}
                                </summary>
                                <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2">
                                  <div className="rounded-md bg-muted/50 p-3">
                                    <dt className="font-medium">Current Program</dt>
                                    <dd className="mt-1 whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">
                                      {formatProgramReviewValue(compactReviewValue(change.before))}
                                    </dd>
                                  </div>
                                  <div className="rounded-md bg-muted/50 p-3">
                                    <dt className="font-medium">Future Program after publication</dt>
                                    <dd className="mt-1 whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">
                                      {formatProgramReviewValue(compactReviewValue(change.after))}
                                    </dd>
                                  </div>
                                </dl>
                              </details>
                              )}
                            </li>
                          );
                        })}
                      </ol>
                    )}
                  </CardContent>
                </Card>
                {currentReview.recommendationConsequences.length > 0 && (
                  <Card>
                    <CardHeader>
                      <CardTitle>
                        <h2 className="text-lg font-semibold">
                          Coach suggestions
                        </h2>
                      </CardTitle>
                      <CardDescription>
                        These outcomes are included in this exact review.
                      </CardDescription>
                    </CardHeader>
                    <CardContent>
                      <ul className="space-y-2">
                        {currentReview.recommendationConsequences.map(
                          (item) => (
                            <li
                              key={item.recommendationId}
                              className="rounded-lg border p-3 text-sm"
                            >
                              <Badge variant="outline">{item.outcome}</Badge>
                              <p className="mt-2">{item.explanation}</p>
                            </li>
                          ),
                        )}
                      </ul>
                    </CardContent>
                  </Card>
                )}
                {needsConfirmation && currentReview.status === "publishable" && (
                  <label className="flex min-h-11 items-center gap-3 rounded-xl border p-4">
                    <input type="checkbox" className="size-5 shrink-0" checked={confirmed} disabled={publishing}
                      onChange={event => setConfirmedReview(event.target.checked ? currentReview : null)} />
                    I checked the changed groups of four or more exercises and want to publish them.
                  </label>
                )}
                <div className="flex flex-col gap-2 rounded-xl border bg-card p-4 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-sm text-muted-foreground">
                    Publication creates a new immutable version for workouts
                    started afterward. An active workout and History stay unchanged.
                  </p>
                  <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11"
                      disabled={publishing}
                      onClick={() => {
                        setActiveTab("edit");
                        requestAnimationFrame(() =>
                          window.document.getElementById("program-name")?.focus(),
                        );
                      }}
                    >
                      <PencilLine /> Continue editing
                    </Button>
                    <Button
                      type="button"
                      className="min-h-11"
                      disabled={
                        !canReview || reviewing || publishing ||
                        waitingForConfirmation ||
                        currentReview.status !== "publishable" ||
                        currentReview.changes.length === 0
                      }
                      onClick={() => void publish(confirmed)}
                    >
                      {publishing ? (
                        <LoaderCircle className="animate-spin motion-reduce:animate-none" />
                      ) : (
                        <Check />
                      )}{" "}
                      Publish future Program
                    </Button>
                  </div>
                </div>
              </>
            )}
    </>
  );
}
