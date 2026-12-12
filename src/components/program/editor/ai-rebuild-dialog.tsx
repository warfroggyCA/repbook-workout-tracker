"use client";

import { Check, CircleAlert, LoaderCircle, Sparkles } from "lucide-react";
import { memo } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { Field } from "@/components/program/editor/editor-ui";
import type { ProgramEditorController } from "@/components/program/editor/use-program-editor-controller";
import { applyProgramUpdateChanges } from "@/lib/program-update-reconciliation";
import {
  formatProgramReviewValue,
  mergeProgramDocumentV2ChangesIntoV3,
} from "@/lib/program-editor-client";
import { projectIntentProgramDocumentV2, type ProgramDocument } from "@/lib/program-document";
import { formatRestTime } from "@/lib/rest-time";
import { cn } from "@/lib/utils";

function ReplacementPreview({
  candidate, exerciseById,
}: {
  candidate: ProgramDocument;
  exerciseById: ProgramEditorController["exerciseById"];
}) {
  return (
    <section aria-label="Proposed replacement" className="min-w-0 space-y-3 text-sm [overflow-wrap:anywhere]">
      <p>
        Applying this replaces your entire draft, including saved edits. Only the days and
        exercises below will remain. Your active Program stays the same until you publish.
      </p>
      <h3 className="font-semibold">{candidate.name}</h3>
      {candidate.days.map((day, index) => (
        <div key={day.lineageId} className="space-y-2 rounded-lg border bg-background p-3">
          <h4 className="font-medium">Day {index + 1} · {day.name}</h4>
          {day.notes && <p className="whitespace-pre-wrap">{day.notes}</p>}
          {day.warmupNotes && <p className="whitespace-pre-wrap text-muted-foreground">{day.warmupNotes}</p>}
          <ol className="list-decimal space-y-2 pl-5">
            {day.exercises.map((slot) => {
              const group = day.supersets.find((item) => item.key === slot.supersetKey);
              const target = slot.timedPrescription
                ? `${slot.timedPrescription.minSeconds}–${slot.timedPrescription.maxSeconds} sec per side`
                : slot.repMin === slot.repMax ? `${slot.repMin} reps` : `${slot.repMin}–${slot.repMax} reps`;
              return (
                <li key={slot.lineageId} className="space-y-1">
                  <p className="font-medium">{exerciseById.get(slot.exerciseId)?.name ?? "Unavailable exercise"}</p>
                  <p>
                    {slot.sets} {slot.sets === 1 ? "set" : "sets"} · {target} ·{" "}
                    {slot.targetLoad == null ? "no target load" : `${slot.targetLoad} ${slot.targetLoadUnit}`} ·{" "}
                    {formatRestTime(slot.restSec)} rest
                  </p>
                  {group && <p>{group.name} · {formatRestTime(group.restAfterRoundSec)} between rounds</p>}
                  {slot.notes && <p className="whitespace-pre-wrap">{slot.notes}</p>}
                  {slot.setNotes.map((note, set) => note && (
                    <p key={set} className="text-muted-foreground">Set {set + 1} · {note}</p>
                  ))}
                  <p className="text-muted-foreground">{formatProgramReviewValue(slot.progressionRuleId, "progressionRuleId")}</p>
                </li>
              );
            })}
          </ol>
        </div>
      ))}
    </section>
  );
}

export const AiRebuildDialog = memo(function AiRebuildDialog({ editor }: { editor: ProgramEditorController }) {
  const { document, coachMode, setCoachMode, coachPrompt, setCoachPrompt, coachBuilding, buildCoachProposal, coachMessage, coachProposal, acceptedCoachChanges, setAcceptedCoachChanges, setCoachProposal, updateDocument, setCoachMessage } = editor;
  const { textProposal, setTextProposal, acceptedTextChanges, setAcceptedTextChanges, applyTextProposal } = editor;
  if (!document) return null;
  const replacement = coachProposal?.proposal.changes.find(
    (change) => change.operation.kind === "replace",
  )?.operation;

  function applyCoachProposal() {
    if (!coachProposal || !acceptedCoachChanges.size || coachBuilding) return;
    // A replacement swaps the entire draft. Check the full document again at
    // Apply, including edits not yet saved and data absent from the V2 view.
    const current = editor.documentRef.current;
    if (
      editor.conflictDraft ||
      current !== coachProposal.baseDocument ||
      editor.activeDayId !== coachProposal.activeDayId
    ) {
      setCoachProposal(null);
      setAcceptedCoachChanges(new Set());
      setCoachMessage("Your draft or selected day changed. Ask for a new proposal before applying changes.");
      return;
    }
    let next;
    try {
      next = mergeProgramDocumentV2ChangesIntoV3(
        current,
        applyProgramUpdateChanges(
          projectIntentProgramDocumentV2(current),
          coachProposal.proposal.changes,
          acceptedCoachChanges,
        ),
      );
    } catch {
      setCoachMessage("Repbook could not apply these changes. Your draft is unchanged. Check the request and try again.");
      return;
    }
    updateDocument(() => next);
    setCoachProposal(null);
    setCoachMessage(
      "Coach's proposal is now your editable draft. Only the selected changes were applied. Check the days below, then use Review when it has saved.",
    );
  }

  function changeMode(mode: typeof coachMode) {
    setCoachMode(mode);
    setTextProposal(null);
    setCoachProposal(null);
    setCoachMessage(null);
  }
  return (
    <>
            <Card className="border-primary/30">
              <CardHeader>
                <CardTitle>
                  <h2 className="flex items-center gap-2 text-lg font-semibold">
                    <Sparkles className="size-5 text-primary" /> Update Program from text
                  </h2>
                </CardTitle>
                <CardDescription>
                  Paste or describe changes. The default keeps everything you do
                  not explicitly mention. Nothing changes until you select and
                  apply proposal items, review them, and publish a new version.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <fieldset className="space-y-2">
                  <legend className="text-sm font-medium">Update mode</legend>
                  <label className="flex min-h-11 items-start gap-3 rounded-lg border p-3">
                    <input type="radio" name="program-update-mode" value="update" checked={coachMode === "update"} onChange={() => changeMode("update")} className="mt-1 size-4" />
                    <span><span className="block font-medium">Update current Program</span><span className="block text-xs text-muted-foreground">Reads targets, warm-ups, exercises, notes, and order without using AI credits. You can review clear changes while answering questions about the rest.</span></span>
                  </label>
                  <label className="flex min-h-11 items-start gap-3 rounded-lg border border-destructive/30 p-3">
                    <input type="radio" name="program-update-mode" value="replace" checked={coachMode === "replace"} onChange={() => changeMode("replace")} className="mt-1 size-4" />
                    <span><span className="block font-medium">Create full replacement</span><span className="block text-xs text-destructive">Requires configured AI access. Unmentioned days and exercises may be removed from the proposed version.</span></span>
                  </label>
                </fieldset>
                <Field id="coach-program-prompt" label="What should change?">
                  <Textarea
                    id="coach-program-prompt"
                    value={coachPrompt}
                    onChange={(event) => { setCoachPrompt(event.target.value); setTextProposal(null); setCoachProposal(null); setCoachMessage(null); }}
                    rows={6}
                    aria-invalid={editor.coachPromptTooLong}
                    aria-describedby={editor.coachPromptTooLong ? "program-request-length" : undefined}
                    placeholder="On Upper day, change bench press to 4 sets of 6–8 reps with 2 min rest. Or paste warm-up instructions grouped by day, with each preparation immediately before its exercise."
                  />
                </Field>
                {editor.coachPromptTooLong && (
                  <p role="alert" id="program-request-length" className="text-sm text-destructive">
                    Shorten your request to 20,000 characters before continuing. The full text is still here.
                  </p>
                )}
                {coachMode === "replace" && (
                  <p id="replacement-sharing" className="text-sm text-muted-foreground">
                    This sends your text, current Program details, training profile,
                    exercise options and limits, including pain thresholds and notes,
                    to an external AI provider. It may use AI credits. Choose Update
                    current Program to make changes without AI.
                  </p>
                )}
                <Button
                  aria-describedby={coachMode === "replace" ? "replacement-sharing" : undefined}
                  type="button"
                  className="min-h-11 h-auto w-full whitespace-normal sm:w-auto"
                  disabled={coachBuilding || editor.coachPromptTooLong || !coachPrompt.trim()}
                  onClick={() => void buildCoachProposal()}
                >
                  {coachBuilding ? (
                    <LoaderCircle className="animate-spin" />
                  ) : (
                    <Sparkles />
                  )}
                  {coachBuilding
                    ? "Comparing changes…"
                    : coachMode === "replace"
                      ? "Send to AI for a proposal"
                      : "Compare and propose changes"}
                </Button>

                {editor.appliedInstructionKeys.length > 0 && <div className="space-y-2 text-sm text-muted-foreground"><p>Applied instructions are remembered during this request so comparing again does not repeat them. The remaining questions stay available.</p><Button type="button" variant="outline" disabled={coachBuilding} onClick={() => { setCoachPrompt(""); editor.setAppliedInstructionKeys([]); editor.setTextAnswers({}); setTextProposal(null); setCoachMessage(null); }}>Start a new request</Button></div>}

                {coachMessage && !coachMessage.startsWith("Coach's proposal") && (
                  <Alert variant="destructive">
                    <CircleAlert />
                    <AlertTitle>The proposal could not be prepared</AlertTitle>
                    <AlertDescription>{coachMessage}</AlertDescription>
                  </Alert>
                )}

                {textProposal && (
                  <section aria-label="Proposed text changes" className="space-y-3">
                    <h3 className="font-semibold">{textProposal.questions.length ? textProposal.changes.length && textProposal.interpretation ? "Resolved changes and questions" : "Clarification needed before any changes" : textProposal.changes.length ? "Changes ready to review" : "No changes needed"}</h3>
                    <p className="text-sm text-muted-foreground">{textProposal.changes.length} changes ready · {textProposal.questions.length} questions. Only selected changes enter your draft. Publishing affects future workouts; active workouts and History stay unchanged.</p>
                    {textProposal.interpretation ? <>
                      {textProposal.interpretation.issues.map((issue) => <fieldset key={issue.key} className="space-y-2 break-words rounded-lg border p-3">
                        <legend className="px-1 text-sm font-medium">{issue.question}</legend>
                        <p className="text-xs text-muted-foreground">From your request: “{issue.source}”</p>
                        {issue.candidates?.map((candidate) => <label key={candidate.id} className="flex min-h-11 items-center gap-3 rounded-md border p-2">
                          <input type="radio" name={issue.key} checked={editor.textAnswers[issue.key] === candidate.id} onChange={() => { editor.setTextAnswers((prior) => ({ ...prior, [issue.key]: candidate.id })); setAcceptedTextChanges(new Set()); }} />
                          <span><span className="block text-sm">{candidate.name}</span><span className="block text-xs text-muted-foreground">{candidate.explanation}</span></span>
                        </label>)}
                        <p className="text-xs text-muted-foreground">{issue.candidates?.length ? "Choose a match, then compare again. The complete instruction will be checked against your saved draft." : "Edit this instruction above and compare again. Independent resolved changes remain available."}</p>
                      </fieldset>)}
                      {textProposal.interpretation.information.length > 0 && <details className="text-sm"><summary>Preserved or informational instructions ({textProposal.interpretation.information.length})</summary><ul className="mt-2 list-disc space-y-1 pl-5">{textProposal.interpretation.information.map((item, index) => <li key={index}>{item}</li>)}</ul></details>}
                    </> : textProposal.questions.length > 0 && <div role="status" className="space-y-2"><ul className="list-disc pl-5 text-sm">{textProposal.questions.map((question, index) => <li key={index}>{question}</li>)}</ul><p className="text-sm text-muted-foreground">Your draft is unchanged. These preparation instructions must be resolved together. Edit the request above and compare again.</p></div>}
                    {textProposal.changes.map((change) => <label key={change.id} className="flex gap-3 rounded-lg border p-3">
                      <input type="checkbox" aria-label={`Select change: ${change.reason}`} className="mt-1 size-4" disabled={change.blocked || (textProposal.questions.length > 0 && !textProposal.interpretation)} checked={acceptedTextChanges.has(change.id)} onChange={(event) => setAcceptedTextChanges((prior) => { const next = new Set(prior); if (event.target.checked) next.add(change.id); else next.delete(change.id); return next; })} />
                      <span className="min-w-0 space-y-2 break-words"><span className="block font-medium">{change.reason}</span><span className="block whitespace-pre-line text-sm">{change.summary}</span>{change.warnings?.map((warning) => <span key={warning} className="block text-sm">{warning}</span>)}<span className="block text-xs text-muted-foreground">From your request: “{change.sourceQuote}”</span></span>
                    </label>)}
                    <div className="flex flex-wrap gap-2"><Button type="button" disabled={(textProposal.questions.length > 0 && !textProposal.interpretation) || !acceptedTextChanges.size || coachBuilding} onClick={applyTextProposal}>Apply selected changes</Button><Button type="button" variant="outline" onClick={() => setTextProposal(null)}>Keep current draft</Button></div>
                  </section>
                )}
                {coachProposal && (
                  <div className="space-y-3 rounded-xl border bg-muted/20 p-4">
                    <div>
                      <p className="font-semibold">Proposal ready to review</p>
                      {replacement?.kind === "replace" ? (
                        <ReplacementPreview candidate={replacement.document} exerciseById={editor.exerciseById} />
                      ) : (
                        <p className="mt-1 text-sm text-muted-foreground">
                          {coachProposal.proposal.changes.filter((change) => change.category === "added").length} added · {coachProposal.proposal.changes.filter((change) => change.category === "changed").length} changed · {coachProposal.proposal.changes.filter((change) => change.category === "removed").length} removed · {coachProposal.proposal.changes.filter((change) => change.category === "unchanged").length} unchanged · {coachProposal.proposal.changes.filter((change) => change.category === "decision").length} need a decision
                        </p>
                      )}
                    </div>
                    {coachProposal.warnings.length > 0 && (
                      <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
                        {coachProposal.warnings.map((warning) => (
                          <li key={warning}>{warning}</li>
                        ))}
                      </ul>
                    )}
                    <div aria-label="Proposed Program changes" className="space-y-2 rounded-lg border bg-background p-3">
                      {(["added", "changed", "removed", "unchanged", "decision"] as const).map((category) => {
                        const groupedChanges = coachProposal.proposal.changes.filter((change) => change.category === category);
                        if (groupedChanges.length === 0) return null;
                        const heading = category === "decision" ? "Needs a decision" : `${category[0].toUpperCase()}${category.slice(1)}`;
                        return <section key={category} className="space-y-2" aria-label={heading}>
                          <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{heading}</h4>
                          {groupedChanges.map((change) => (
                        <div key={change.id} className={cn("flex min-h-11 items-start gap-3 rounded-lg border p-3", change.category === "decision" && "border-amber-400/60 bg-amber-50/50 dark:bg-amber-950/20")}>
                          <input
                            type="checkbox"
                            aria-label={`Select change: ${change.summary}`}
                            className="mt-1 size-4"
                            disabled={change.operation.kind === "none"}
                            checked={acceptedCoachChanges.has(change.id)}
                            onChange={(event) => setAcceptedCoachChanges((current) => { const next = new Set(current); if (event.target.checked) next.add(change.id); else next.delete(change.id); return next; })}
                          />
                          <span className="min-w-0 flex-1">
                            <span className="block text-xs font-medium uppercase tracking-wide text-muted-foreground">{change.category}</span>
                            <span className="block text-sm">{change.summary}</span>
                            {change.operation.kind === "add_slot" && (
                              <span className="mt-2 grid gap-2 sm:grid-cols-2">
                                <select
                                  aria-label="Destination day"
                                  className="min-h-10 rounded-lg border bg-background px-2 text-sm"
                                  value={change.operation.dayId}
                                  onChange={(event) => setCoachProposal((current) => current ? { ...current, proposal: { ...current.proposal, changes: current.proposal.changes.map((item) => item.id === change.id && item.operation.kind === "add_slot" ? { ...item, operation: { ...item.operation, dayId: event.target.value, position: document.days.find((day) => day.lineageId === event.target.value)?.exercises.length ?? 0 } } : item) } } : current)}
                                >
                                  {document.days.map((day) => <option key={day.lineageId} value={day.lineageId}>{day.name}</option>)}
                                </select>
                                <select
                                  aria-label="Position in day"
                                  className="min-h-10 rounded-lg border bg-background px-2 text-sm"
                                  value={change.operation.position}
                                  onChange={(event) => setCoachProposal((current) => current ? { ...current, proposal: { ...current.proposal, changes: current.proposal.changes.map((item) => item.id === change.id && item.operation.kind === "add_slot" ? { ...item, operation: { ...item.operation, position: Number(event.target.value) } } : item) } } : current)}
                                >
                                  {Array.from({ length: (document.days.find((day) => "dayId" in change.operation && day.lineageId === change.operation.dayId)?.exercises.length ?? 0) + 1 }, (_, index) => <option key={index} value={index}>Position {index + 1}</option>)}
                                </select>
                              </span>
                            )}
                          </span>
                        </div>
                          ))}
                        </section>;
                      })}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        disabled={coachBuilding || acceptedCoachChanges.size === 0}
                        onClick={applyCoachProposal}
                      >
                        <Check /> Apply selected changes
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => setCoachProposal(null)}
                      >
                        Keep current draft
                      </Button>
                    </div>
                  </div>
                )}

                {coachMessage && !coachProposal &&
                  coachMessage.startsWith("Coach's proposal") && (
                    <Alert>
                      <Check />
                      <AlertTitle>Proposal applied to the draft</AlertTitle>
                      <AlertDescription>{coachMessage}</AlertDescription>
                    </Alert>
                  )}
              </CardContent>
            </Card>

    </>
  );
});
