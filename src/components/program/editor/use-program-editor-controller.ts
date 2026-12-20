"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { proposeProgramTextUpdate } from "@/app/actions/program-text-update";
import { applyProgramTextChanges, type ProgramTextProposal } from "@/lib/program-text-update";
import { buildProgramRoutineDraft } from "@/app/actions/setup";
import type { ExerciseDiscoveryItem } from "@/lib/exercise-discovery";
import {
  addProgramExerciseToDay,
  appendProgramDocumentDay,
  moveProgramSlotToDay as moveProgramSlotToDayDocument,
  parseProgramReviewResponse,
  parseProgramPublication,
  localProgramDraftKey,
  parseLocalProgramDraft,
  programEditorResponseJson as responseJson,
  programEditorSafeFilePart,
  removeProgramSlotFromDay,
  updateProgramDocumentDay,
  type ProgramHistoryEntry,
  type ProgramReview,
} from "@/lib/program-editor-client";
import {
  programDocumentV3Schema,
  projectIntentProgramDocumentV2,
  storedProgramDocumentSchema,
  type ProgramDocumentV3,
  type ProgramDocumentDayV3,
  type StoredProgramDocument,
} from "@/lib/program-document";
import { buildProgramUpdateProposal, type ProgramUpdateMode, type ProgramUpdateProposal } from "@/lib/program-update-reconciliation";
import { useDraftAutosave } from "@/components/program/editor/use-draft-autosave";

export type ProgramSlotRemovalRequest = {
  programId: string;
  dayLineageId: string;
  slotLineageId: string;
  exerciseId: string;
};

export type ProgramSlotReplacementRequest = ProgramSlotRemovalRequest;

export function useProgramEditorController({
  ownerId,
  library,
  initialPrompt,
  editorPath = "/program/edit",
  onPromptChange,
  initialDayId,
  initialRemovalRequest,
  initialReplacementRequest,
}: {
  ownerId: string;
  library: ExerciseDiscoveryItem[];
  initialPrompt?: string;
  editorPath?: "/program/edit" | "/program/import";
  onPromptChange?: (text: string) => void;
  initialDayId: string | null;
  initialRemovalRequest: ProgramSlotRemovalRequest | null;
  initialReplacementRequest: ProgramSlotReplacementRequest | null;
}) {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState("edit");
  const [activeDayId, setActiveDayId] = useState<string | null>(initialDayId);
  const reviewAction = useRef<"review" | "publish" | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [localCoachPrompt, setLocalCoachPrompt] = useState(initialPrompt ?? "");
  const coachPrompt = onPromptChange ? (initialPrompt ?? "") : localCoachPrompt;
  const coachPromptTooLong = coachPrompt.length > 20_000;
  const setCoachPrompt = (value: string) => {
    if (onPromptChange) onPromptChange(value);
    else setLocalCoachPrompt(value);
  };
  const [coachMode, setCoachMode] = useState<ProgramUpdateMode>("update");
  const latestCoachRequest = useRef({ text: coachPrompt, mode: coachMode, day: activeDayId });
  useEffect(() => { latestCoachRequest.current = { text: coachPrompt, mode: coachMode, day: activeDayId }; }, [coachPrompt, coachMode, activeDayId]);
  const [coachBuilding, setCoachBuilding] = useState(false);
  const [coachMessage, setCoachMessage] = useState<string | null>(null);
  const [pairingDayId, setPairingDayId] = useState<string | null>(null);
  const [pairingSlotIds, setPairingSlotIds] = useState<string[]>([]);
  const [expandedSlotId, setExpandedSlotId] = useState<string | null>(
    initialRemovalRequest?.slotLineageId ??
      initialReplacementRequest?.slotLineageId ??
      null,
  );
  const [pendingFutureRemovalRequest, setPendingFutureRemovalRequest] =
    useState<ProgramSlotRemovalRequest | null>(initialRemovalRequest);
  const [pendingFutureReplacementRequest, setPendingFutureReplacementRequest] =
    useState<ProgramSlotReplacementRequest | null>(initialReplacementRequest);
  const [coachProposal, setCoachProposal] = useState<{
    baseDocument: ProgramDocumentV3;
    activeDayId: string | null;
    proposal: ProgramUpdateProposal;
    warnings: string[];
    confidence: number;
  } | null>(null);
  const [textProposal, setTextProposal] = useState<ProgramTextProposal | null>(null);
  // The parent owns text during an Import mode switch; the editor keeps the
  // applied-instruction ledger. Invalidate comparisons when that text changes.
  const [previousPrompt, setPreviousPrompt] = useState(coachPrompt);
  if (previousPrompt !== coachPrompt) {
    setPreviousPrompt(coachPrompt);
    setTextProposal(null);
    setCoachProposal(null);
    setCoachMessage(null);
  }
  const proposalRequestRef = useRef(false);
  const [textAnswers, setTextAnswers] = useState<Record<string, string>>({});
  const [appliedInstructionKeys, setAppliedInstructionKeys] = useState<string[]>([]);
  const latestAnswers = useRef(textAnswers);
  useEffect(() => { latestAnswers.current = textAnswers; }, [textAnswers]);
  const [acceptedTextChanges, setAcceptedTextChanges] = useState<Set<string>>(new Set());
  const [acceptedCoachChanges, setAcceptedCoachChanges] = useState<Set<string>>(new Set());
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [confirmRestore, setConfirmRestore] =
    useState<ProgramHistoryEntry | null>(null);
  const [publishedVersion, setPublishedVersion] = useState<number | null>(null);
  const [comparison, setComparison] = useState<{
    versionNo: number;
    review: ProgramReview;
  } | null>(null);
  const [inspection, setInspection] = useState<{
    entry: ProgramHistoryEntry;
    document: StoredProgramDocument;
  } | null>(null);
  const [inspectingId, setInspectingId] = useState<string | null>(null);
  const [conflictCopyMessage, setConflictCopyMessage] = useState<string | null>(
    null,
  );
  const dayHeadingRefs = useRef(new Map<string, HTMLHeadingElement>());
  const slotHeadingRefs = useRef(new Map<string, HTMLButtonElement>());
  const inspectionHeadingRef = useRef<HTMLHeadingElement>(null);
  const restoreMutationRef = useRef(new Map<string, string>());
  const handleBaseVersionChange = useCallback(() => {
    setComparison(null);
    setInspection(null);
  }, []);
  function resetRestoredDraftInterpretation() {
    const answers = {};
    latestAnswers.current = answers;
    setTextAnswers(answers);
    setAppliedInstructionKeys([]);
    setTextProposal(null);
    setCoachProposal(null);
    setAcceptedTextChanges(new Set());
    setAcceptedCoachChanges(new Set());
    setCoachMessage(null);
  }
  const autosave = useDraftAutosave({
    ownerId,
    setActiveDayId,
    setExpandedSlotId,
    onBaseVersionChange: handleBaseVersionChange,
  });
  const {
    draft, document, revision, pendingMutationId, status, message, conflictDraft,
    review, documentRef, draftRef, revisionRef, pendingMutationRef, dirtyRef,
    setDocument, setRevision, setPendingMutationId, setStatus, setMessage,
    setConflictDraft, setReview, persistLocal, removeLocal, applyServerDraft,
    loadDraft, savePending,
  } = autosave;

  const exerciseById = useMemo(
    () => new Map(library.map((item) => [item.id, item])),
    [library],
  );

  const futureRemovalTarget = useMemo(() => {
    const request = pendingFutureRemovalRequest;
    if (!request || !document) return null;
    if (conflictDraft) {
      return {
        status: "blocked" as const,
        message:
          "Resolve the newer Program draft before staging this removal. Repbook has not changed either copy.",
      };
    }
    if (document.programId !== request.programId) {
      return {
        status: "blocked" as const,
        message:
          "This workout came from a different Program. Repbook will not guess which current exercise to remove.",
      };
    }
    const day = document.days.find(
      (candidate) => candidate.lineageId === request.dayLineageId,
    );
    if (!day) {
      return {
        status: "blocked" as const,
        message:
          "That workout day is no longer present in the current Program draft. Nothing was removed.",
      };
    }
    const slot = day.exercises.find(
      (candidate) => candidate.lineageId === request.slotLineageId,
    );
    if (!slot) {
      return {
        status: "blocked" as const,
        message:
          "That planned exercise is already absent from this Program day. Nothing was removed.",
      };
    }
    if (slot.exerciseId !== request.exerciseId) {
      return {
        status: "blocked" as const,
        message:
          "That Program slot now contains a different exercise. Repbook will not remove the replacement automatically.",
      };
    }
    if (day.exercises.length === 1) {
      return {
        status: "blocked" as const,
        message:
          "A Program day must keep at least one exercise. Add another exercise or remove the whole day in the Program editor.",
      };
    }
    return {
      status: "ready" as const,
      dayName: day.name,
      exerciseName:
        exerciseById.get(slot.exerciseId)?.name ?? "this exercise",
    };
  }, [
    conflictDraft,
    document,
    exerciseById,
    pendingFutureRemovalRequest,
  ]);

  const futureReplacementTarget = useMemo(() => {
    const request = pendingFutureReplacementRequest;
    if (!request || !document) return null;
    if (conflictDraft) {
      return {
        status: "blocked" as const,
        message:
          "Resolve the newer Program draft before choosing this replacement. Repbook has not changed either copy.",
      };
    }
    if (document.programId !== request.programId) {
      return {
        status: "blocked" as const,
        message:
          "This workout came from a different Program. Repbook will not guess which current exercise to replace.",
      };
    }
    const day = document.days.find(
      (candidate) => candidate.lineageId === request.dayLineageId,
    );
    if (!day) {
      return {
        status: "blocked" as const,
        message:
          "That workout day is no longer present in the current Program draft. Nothing was changed.",
      };
    }
    const slot = day.exercises.find(
      (candidate) => candidate.lineageId === request.slotLineageId,
    );
    if (!slot) {
      return {
        status: "blocked" as const,
        message:
          "That planned exercise is no longer present in this Program day. Nothing was changed.",
      };
    }
    if (slot.exerciseId !== request.exerciseId) {
      return {
        status: "blocked" as const,
        message:
          "That Program slot now contains a different exercise. Repbook will not replace it automatically.",
      };
    }
    return {
      status: "ready" as const,
      dayName: day.name,
      exerciseName:
        exerciseById.get(slot.exerciseId)?.name ?? "this exercise",
    };
  }, [
    conflictDraft,
    document,
    exerciseById,
    pendingFutureReplacementRequest,
  ]);

  function clearFutureRemovalRequest() {
    const day = documentRef.current?.days.find(
      (candidate) =>
        candidate.lineageId === pendingFutureRemovalRequest?.dayLineageId,
    );
    setPendingFutureRemovalRequest(null);
    router.replace(
      day ? `${editorPath}?day=${encodeURIComponent(day.lineageId)}` : editorPath,
      { scroll: false },
    );
  }

  function clearFutureReplacementRequest() {
    const day = documentRef.current?.days.find(
      (candidate) =>
        candidate.lineageId === pendingFutureReplacementRequest?.dayLineageId,
    );
    setPendingFutureReplacementRequest(null);
    router.replace(
      day ? `${editorPath}?day=${encodeURIComponent(day.lineageId)}` : editorPath,
      { scroll: false },
    );
  }

  function stageFutureRemoval() {
    const request = pendingFutureRemovalRequest;
    if (!request || futureRemovalTarget?.status !== "ready") return;
    updateDocument((current) => {
      if (current.programId !== request.programId) return current;
      return {
        ...current,
        days: current.days.map((day) => {
          if (day.lineageId !== request.dayLineageId) return day;
          const slot = day.exercises.find(
            (candidate) => candidate.lineageId === request.slotLineageId,
          );
          if (
            !slot ||
            slot.exerciseId !== request.exerciseId ||
            day.exercises.length === 1
          ) {
            return day;
          }
          return removeProgramSlotFromDay(day, request.slotLineageId);
        }),
      };
    });
    setExpandedSlotId(null);
    setActiveTab("edit");
    setMessage(
      `${futureRemovalTarget.exerciseName} is staged for removal from future ${futureRemovalTarget.dayName} workouts. Review and publish the draft to apply it.`,
    );
    clearFutureRemovalRequest();
  }

  const updateDocument = useCallback(
    (updater: (current: ProgramDocumentV3) => ProgramDocumentV3) => {
      const current = documentRef.current;
      const currentDraft = draftRef.current;
      if (!current || !currentDraft) return;
      const next = updater(current);
      const mutationId = crypto.randomUUID();
      documentRef.current = next;
      setDocument(next);
      pendingMutationRef.current = mutationId;
      setPendingMutationId(mutationId);
      dirtyRef.current = true;
      setReview(null);
      setPublishedVersion(null);
      const recoveredLocally = persistLocal(
        next,
        mutationId,
        revisionRef.current,
      );
      const valid = programDocumentV3Schema.safeParse(next);
      if (valid.success) {
        setStatus(recoveredLocally ? "local" : "failed");
        setMessage(
          recoveredLocally
            ? null
            : "This browser could not keep a recovery copy. Retry the server save before leaving this page.",
        );
      } else {
        const issue =
          valid.error.issues[0]?.message ?? "Finish required fields to save.";
        setStatus("attention");
        setMessage(
          recoveredLocally
            ? `${issue} Your in-progress edit is saved on this device.`
            : `${issue} This browser could not keep the invalid in-progress edit, so do not leave this page.`,
        );
      }
    },
    [
      dirtyRef,
      documentRef,
      draftRef,
      pendingMutationRef,
      persistLocal,
      revisionRef,
      setDocument,
      setMessage,
      setPendingMutationId,
      setReview,
      setStatus,
    ],
  );

  async function buildCoachProposal() {
    const current = documentRef.current;
    if (!current || !coachPrompt.trim()) {
      setCoachMessage("Describe the Program you want first.");
      return;
    }
    if (coachPromptTooLong || proposalRequestRef.current) return;
    proposalRequestRef.current = true;
    setTextProposal(null);
    setCoachBuilding(true);
    setCoachMessage(null);
    setCoachProposal(null);
    try {
      if (coachMode === "update") {
        await savePending();
        if (dirtyRef.current || !draftRef.current) {
          setCoachMessage("Wait for your draft to finish saving, then compare again. Your request is still here.");
          return;
        }
        const result = await proposeProgramTextUpdate({ text: coachPrompt, draftId: draftRef.current.id, revision: revisionRef.current, activeDayId, answers: textAnswers, appliedKeys: appliedInstructionKeys });
        if (latestCoachRequest.current.text !== coachPrompt || latestCoachRequest.current.mode !== coachMode || latestAnswers.current !== textAnswers || latestCoachRequest.current.day !== activeDayId) { setCoachMessage("Your request changed. Compare again to use the latest wording."); return; }
        if (!result.ok) { setCoachMessage(result.reason); return; }
        if (JSON.stringify(documentRef.current) !== JSON.stringify(result.proposal.baseDocument)) {
          setCoachMessage("The draft changed while preparing your proposal. Compare again."); return;
        }
        setTextProposal(result.proposal);
        setAcceptedTextChanges(new Set(result.proposal.questions.length && !result.proposal.interpretation ? [] : result.proposal.changes.filter((change) => !change.blocked).map((change) => change.id)));
        return;
      }
      const result = await buildProgramRoutineDraft(
        coachPrompt,
        projectIntentProgramDocumentV2(current),
        activeDayId,
      );
      const latest = latestCoachRequest.current;
      if (
        latest.text !== coachPrompt || latest.mode !== coachMode ||
        latest.day !== activeDayId || documentRef.current !== current
      ) {
        setCoachMessage("Your request or draft changed. Compare again to use the latest version.");
        return;
      }
      if (!result.ok) {
        setCoachMessage(result.reason);
        return;
      }
      const proposal = buildProgramUpdateProposal({
        current: projectIntentProgramDocumentV2(current),
        candidate: result.draft,
        library,
        sourceText: coachPrompt,
        mode: coachMode,
        candidateProgramName: result.programName,
      });
      setCoachProposal({
        baseDocument: current,
        activeDayId,
        proposal,
        warnings: [...result.warnings, ...proposal.warnings],
        confidence: result.confidence,
      });
      setAcceptedCoachChanges(new Set(proposal.changes.filter((change) => change.acceptedByDefault).map((change) => change.id)));
    } catch {
      setCoachMessage(
        "The proposal could not be prepared. Your request is still here; retry without rewriting it.",
      );
    } finally {
      proposalRequestRef.current = false;
      setCoachBuilding(false);
    }
  }

  function applyTextProposal() {
    if (!textProposal || !documentRef.current) return;
    try {
      const next = applyProgramTextChanges(documentRef.current, textProposal, acceptedTextChanges);
      updateDocument(() => next);
      const applied = textProposal.changes.filter((change) => acceptedTextChanges.has(change.id));
      setAppliedInstructionKeys((prior) => [...new Set([...prior, ...applied.flatMap((change) => change.instructionKeys ?? [])])]);
      const remaining = textProposal.changes.filter((change) => !acceptedTextChanges.has(change.id));
      setTextProposal(textProposal.interpretation && (remaining.length || textProposal.questions.length) ? { ...textProposal, baseDocument: next, changes: remaining } : null);
      setAcceptedTextChanges(new Set());
      setCoachMessage("Coach's proposal is now your editable draft. Review and publish when ready; active workouts and History stay unchanged.");
    } catch (error) {
      setCoachMessage(error instanceof Error ? error.message : "The proposal could not be applied. Your draft is unchanged.");
    }
  }

  function updateDay(
    dayIndex: number,
    updater: (day: ProgramDocumentDayV3) => ProgramDocumentDayV3,
  ) {
    updateDocument((current) =>
      updateProgramDocumentDay(current, dayIndex, updater),
    );
  }

  function addExercise(dayIndex: number, exerciseId: string) {
    const lineageId = crypto.randomUUID();
    updateDocument((current) =>
      addProgramExerciseToDay(current, dayIndex, exerciseId, lineageId),
    );
    setExpandedSlotId(lineageId);
  }

  function addDay(exerciseId: string) {
    const lineageId = crypto.randomUUID();
    const slotLineageId = crypto.randomUUID();
    updateDocument((current) =>
      appendProgramDocumentDay(
        current,
        exerciseId,
        lineageId,
        slotLineageId,
      ),
    );
    setActiveDayId(lineageId);
    router.push(`${editorPath}?day=${lineageId}`, { scroll: false });
  }

  function moveSlotToDay(
    sourceDay: number,
    slotIndex: number,
    targetDay: number,
  ) {
    const movedLineageId =
      documentRef.current?.days[sourceDay]?.exercises[slotIndex]?.lineageId;
    updateDocument((current) =>
      moveProgramSlotToDayDocument(
        current,
        sourceDay,
        slotIndex,
        targetDay,
      ),
    );
    requestAnimationFrame(() => {
      if (movedLineageId) {
        slotHeadingRefs.current.get(movedLineageId)?.focus();
      }
    });
  }

  // Autosave can trail an edit. A matching revision alone does not mean
  // these are still the values that the owner asked us to check.
  function isCurrentSavedDraft() {
    return draft && document && status === "saved" && !conflictDraft &&
      !discarding && !restoringId && draftRef.current?.id === draft.id &&
      revisionRef.current === revision && documentRef.current === document &&
      !dirtyRef.current && !pendingMutationRef.current;
  }

  async function requestReview() {
    if (!draft || reviewAction.current || !isCurrentSavedDraft()) return;
    reviewAction.current = "review";
    setReviewing(true);
    setMessage(null);
    try {
      const response = await fetch("/api/program/draft/review", {
        method: "POST",
        signal: AbortSignal.timeout(30_000),
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          draftId: draft.id,
          expectedRevision: revisionRef.current,
        }),
      });
      const nextReview = parseProgramReviewResponse(
        await responseJson(response),
      );
      if (!isCurrentSavedDraft()) return;
      if (nextReview.reviewedRevision !== revision) {
        setReview(null);
        setMessage("The draft changed. Check the current version again.");
        return;
      }
      setReview(nextReview);
      setActiveTab("review");
    } catch (error) {
      if (!isCurrentSavedDraft()) return;
      setMessage(
        error instanceof Error ? error.message : "The Program review failed.",
      );
    } finally {
      reviewAction.current = null;
      setReviewing(false);
    }
  }

  async function publish(confirmedLargeGroups = false) {
    if (
      !draft || reviewAction.current || !isCurrentSavedDraft() ||
      !review || review.changes.length === 0 ||
      (review.changes.some(change => change.largeGroup) && !confirmedLargeGroups) ||
      review.status !== "publishable" ||
      review.reviewedRevision !== revisionRef.current
    )
      return;
    reviewAction.current = "publish";
    setPublishing(true);
    setMessage(null);
    try {
      const response = await fetch("/api/program/draft/publish", {
        method: "POST",
        signal: AbortSignal.timeout(60_000),
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          draftId: draft.id,
          expectedRevision: revisionRef.current,
          reviewHash: review.hash,
          confirmedLargeGroups,
        }),
      });
      const version = parseProgramPublication(await responseJson(response));
      if (!isCurrentSavedDraft()) {
        setMessage("The reviewed Program was published. Check your newer draft before continuing.");
        return;
      }
      setPublishedVersion(version.versionNo);
      // Another tab may already have saved newer edits to the same device key.
      try {
        const copy = parseLocalProgramDraft(localStorage.getItem(localProgramDraftKey(ownerId, draft.id)));
        if (copy?.ownerId === ownerId && copy.draftId === draft.id &&
            copy.serverRevision === revision &&
            JSON.stringify(copy.document) === JSON.stringify(document)) {
          removeLocal(draft.id);
        }
      } catch {
        // The server receipt stands even if device storage is unavailable.
        setMessage("The Program was published. The copy on this device could not be checked.");
      }
      setReview(null);
      setComparison(null);
      setInspection(null);
      await loadDraft(false);
      router.refresh();
    } catch (error) {
      if (!isCurrentSavedDraft()) return;
      // A failed response is not proof that publication failed. A retry
      // of this exact review is safe through the server's replay check.
      setMessage(
        error instanceof Error && !(error instanceof TypeError) && !(error instanceof DOMException)
          ? error.message
          : "Publication could not be confirmed. Check your Program or retry this review.",
      );
    } finally {
      reviewAction.current = null;
      setPublishing(false);
    }
  }

  async function discard() {
    if (!draft) return;
    setDiscarding(true);
    try {
      const response = await fetch("/api/program/draft", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          draftId: draft.id,
          expectedRevision: revisionRef.current,
        }),
      });
      await responseJson(response);
      removeLocal(draft.id);
      dirtyRef.current = false;
      router.push("/program");
      router.refresh();
    } catch (error) {
      setStatus("failed");
      setMessage(
        error instanceof Error
          ? error.message
          : "The draft could not be discarded.",
      );
      setConfirmDiscard(false);
    } finally {
      setDiscarding(false);
    }
  }

  async function restoreVersion(entry: ProgramHistoryEntry) {
    if (!draft) return;
    setRestoringId(entry.id);
    const key = `${draft.id}:${revisionRef.current}:${entry.id}`;
    const mutationId =
      restoreMutationRef.current.get(key) ?? crypto.randomUUID();
    restoreMutationRef.current.set(key, mutationId);
    try {
      const response = await fetch("/api/program/draft/restore", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          versionId: entry.id,
          currentDraftId: draft.id,
          expectedRevision: revisionRef.current,
          mutationId,
        }),
      });
      await responseJson(response);
      restoreMutationRef.current.delete(key);
      // A successful restore may remove previously applied effects. Keep the
      // request text, but re-interpret it against the replacement draft, even if
      // fetching that draft fails and the user must retry loading it later.
      resetRestoredDraftInterpretation();
      if (draft) removeLocal(draft.id);
      setConfirmRestore(null);
      setComparison(null);
      setInspection(null);
      await loadDraft(false);
      setActiveTab("edit");
    } catch (error) {
      setStatus("failed");
      setMessage(
        error instanceof Error
          ? error.message
          : "That version could not be copied into a draft.",
      );
      setConfirmRestore(null);
    } finally {
      setRestoringId(null);
    }
  }

  async function compareVersion(entry: ProgramHistoryEntry) {
    try {
      const response = await fetch(
        `/api/program/versions/${entry.id}/compare`,
        { cache: "no-store" },
      );
      const result = (await responseJson(response)) as { comparison?: unknown };
      setComparison({
        versionNo: entry.versionNo,
        review: parseProgramReviewResponse(result.comparison),
      });
    } catch (error) {
      setStatus("failed");
      setMessage(
        error instanceof Error
          ? error.message
          : "That Program version could not be compared.",
      );
    }
  }

  async function inspectVersion(entry: ProgramHistoryEntry) {
    setInspectingId(entry.id);
    try {
      const response = await fetch(`/api/program/versions/${entry.id}/export`, {
        cache: "no-store",
      });
      const result = (await responseJson(response)) as { document?: unknown };
      const parsed = storedProgramDocumentSchema.safeParse(result.document);
      if (!parsed.success || parsed.data.baseVersionId !== entry.id) {
        throw new Error("That Program version could not be inspected safely.");
      }
      setInspection({ entry, document: parsed.data });
      requestAnimationFrame(() => inspectionHeadingRef.current?.focus());
    } catch (error) {
      setStatus("failed");
      setMessage(
        error instanceof Error
          ? error.message
          : "That Program version could not be inspected.",
      );
    } finally {
      setInspectingId(null);
    }
  }

  function exportDraft() {
    if (!document) return;
    const blob = new Blob([`${JSON.stringify(document, null, 2)}\n`], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = window.document.createElement("a");
    link.href = url;
    link.download = `${programEditorSafeFilePart(document.name)}-draft-r${revisionRef.current}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }

  return {
    router, library, editorPath,
    draft, document, revision, pendingMutationId, status, message, conflictDraft,
    review, activeTab, activeDayId, reviewing, publishing, discarding, restoringId,
    coachPrompt, coachPromptTooLong, coachMode, coachBuilding, coachMessage, pairingDayId, pairingSlotIds,
    textProposal, setTextProposal, acceptedTextChanges, setAcceptedTextChanges, applyTextProposal,
    textAnswers, setTextAnswers, appliedInstructionKeys, setAppliedInstructionKeys,
    expandedSlotId, coachProposal, acceptedCoachChanges, confirmDiscard, confirmRestore,
    pendingFutureRemovalRequest, futureRemovalTarget,
    pendingFutureReplacementRequest, futureReplacementTarget,
    publishedVersion, comparison, inspection, inspectingId, conflictCopyMessage,
    dayHeadingRefs, slotHeadingRefs, inspectionHeadingRef, documentRef, draftRef,
    revisionRef, pendingMutationRef, dirtyRef, exerciseById,
    setRevision, setPendingMutationId, setStatus, setMessage, setConflictDraft, setReview,
    setActiveTab, setActiveDayId, setCoachPrompt, setCoachMode, setCoachMessage, setPairingDayId,
    setPairingSlotIds, setExpandedSlotId, setCoachProposal, setAcceptedCoachChanges,
    setConfirmDiscard, setConfirmRestore, setPublishedVersion, setComparison,
    setInspection, setConflictCopyMessage, persistLocal, removeLocal, applyServerDraft,
    loadDraft, savePending, updateDocument, buildCoachProposal, updateDay, addExercise,
    addDay, moveSlotToDay, requestReview, publish, discard, restoreVersion,
    clearFutureRemovalRequest, stageFutureRemoval,
    clearFutureReplacementRequest,
    compareVersion, inspectVersion, exportDraft,
  };
}

export type ProgramEditorController = ReturnType<typeof useProgramEditorController>;
