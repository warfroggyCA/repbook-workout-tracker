"use client";

import { recoverDeviceSave } from "@/lib/device-save-recovery";
import {
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useRouter } from "next/navigation";
import {
  appendWorkoutSet,
  confirmExerciseUnskipped,
  completeSession,
  refreshActiveWorkout,
  skipExercise,
} from "@/app/actions/sessions";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { Textarea } from "@/components/ui/textarea";
import { ArrowLeft, CheckCircle2, MessageSquareText, Timer } from "lucide-react";
import {
  ExerciseCard,
  type ExerciseAdjustmentIntent,
  type SetOrderBlocker,
} from "./exercise-card";
import { ActiveWorkoutDiscard } from "./active-workout-actions";
import { createWorkoutActionFragment } from "./workout-action-fragment";
import {
  LiveCoachDrawer,
  type LiveCoachDraft,
} from "./live-coach-drawer";
import { pendingSetDraftLimits } from "./active-set-drafts";
import { WorkoutRehearsal } from "./workout-rehearsal";
import { workoutRehearsalEvidenceKey, type WorkoutRehearsalInput } from "@/lib/workout-rehearsal";
import { WorkoutStatusBar } from "./workout-status-bar";
import {
  ActiveWorkoutTimingReview,
  type ActiveDurationChoice,
} from "./active-workout-timing-review";
import { WorkoutGuidanceSummary } from "./workout-guidance-summary";
import { WorkoutGroupContext } from "./workout-group-context";
import {
  formatOccurrencePrescription,
  OccurrenceMutationDialog,
} from "./occurrence-mutation-dialog";
import { OccurrenceSaveStatus } from "./occurrence-save-status";
import { WorkoutMeasurementsDrawer } from "./workout-measurements-drawer";
import { EquipmentSetupPanel } from "./equipment-setup-panel";
import { useSessionEquipment } from "./use-session-equipment";
import { SessionPreparationPanel } from "./session-preparation-panel";
import { ExerciseQueue } from "./exercise-queue";
import { WorkoutRecoveryStatus } from "./workout-recovery-status";
import { ContextualNoteScope } from "@/components/contextual-notes/contextual-note-scope";
import { AddWorkoutExercise } from "./add-workout-exercise";
import { openContextualNoteComposer, type ContextualNoteScopeValue } from "@/lib/contextual-note-ui";
import { createClientUuid } from "@/lib/client-uuid";
import { activeWorkoutScrollBehavior } from "@/lib/active-workout-motion";
import { workoutViewStore, workoutViewServerSnapshot, type WorkoutView } from "@/lib/workout-view-preference";
import { activeSetCommitFormId, workoutFocusScrollDelta } from "@/lib/active-workout-layout";
import { FONT_SIZE_EVENT } from "@/lib/font-size";
import {
  buildPerformedSetMeasurement,
  isSupportedSetWriterSemanticDefinition,
  resolveFutureSetWriterMetricType,
  type PerformedLoadSemantics,
} from "@/lib/set-metric-semantics";
import type {
  LoggedSet,
  SessionRunnerProps,
  SessionExerciseData,
  SessionOccurrenceData,
  SetAcknowledgementReceipt,
} from "./types";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import {
  buildAthleteInsightCoachDraft,
  type AthleteInsightCandidate,
} from "@/lib/athlete-insights";
import {
  enqueueWorkoutSet,
  getWorkoutRestIntentReceipt,
  recordWorkoutRestIntentReceipt,
  getWorkoutSetOutboxServerSnapshot,
  getWorkoutSetOutboxSnapshot,
  laterWorkoutSetRestIntentClientKeys,
  releaseWorkoutSetOrderBlockersForOccurrence,
  subscribeToWorkoutSetOutbox,
  subscribeToWorkoutSetOutboxStatus,
  withOutboxLock,
  workoutRestIntentReceiptSupersedesEntry,
  WORKOUT_SET_OUTBOX_CHANGE_EVENT,
  type WorkoutSetOutboxClientEvent,
  type WorkoutSetOutboxEntry,
} from "@/lib/workout-set-outbox";
import {
  getEquipmentSelectionOutboxServerSnapshot,
  getEquipmentSelectionOutboxSnapshot,
  equipmentSelectionComparisonState,
  subscribeToEquipmentSelectionOutbox,
  subscribeToEquipmentSelectionOutboxStatus,
  type EquipmentSelectionOutboxEvent,
} from "@/lib/equipment-selection-outbox";
import {
  enqueueOccurrenceMutation,
  getOccurrenceMutationOutboxServerSnapshot,
  getOccurrenceMutationOutboxSnapshot,
  subscribeToOccurrenceMutationOutbox,
  subscribeToOccurrenceMutationOutboxStatus,
  withOccurrenceMutationOutboxLock,
  type OccurrenceMutationOutboxClientEvent,
  type OccurrenceMutationOperation,
} from "@/lib/occurrence-mutation-outbox";
import {
  equipmentSetChanged,
  equipmentSyncPending,
  resolveEquipmentLoadEntry,
  type EquipmentLoadChoice,
  finishBlockedByRecordedWork,
  futureProgramRemovalOption,
  futureProgramReplacementOption,
  mergeSessionOutboxSets,
  queuedSetEquipment,
  restoreAcknowledgedSet,
  mergeEquipmentSelectionOccurrenceStates,
  nextIncompleteExerciseId,
  pendingEquipmentComparison,
  previousComparableIsTemporarilyUnavailable,
  reconcileServerOccurrences,
  restTimerSecondsAfterQueuedSet,
  resolveSetLoggingEquipment,
  shouldShowMissingWarmupMessage,
  skipRecoveryNeedsReconciliation,
  warmupOccurrenceWasOvertaken,
  workoutSaveQueueMessage,
  workoutSetOrderBlockerTargetId,
  type EquipmentComparisonTarget,
  type WorkoutExitQueues,
} from "@/lib/session-runner";
import {
  adjustStoredRestTimer,
  applyStoredRestTimerAction,
  claimRestCueMilestones,
  clearRestTimerForSupersedingSourceClientKey,
  clearRestTimerForIdentity,
  createRestTimer,
  completeForegroundRestTimer,
  deliverMissedRestCompletionCue,
  remainingRestSeconds,
  resolveRestTimerSourceOccurrence,
  restoreAndPersistRestTimer,
  subscribeToRestTimer,
  writeRestTimer,
  type DurableRestTimer,
  type RestCueChannelOutcome,
  type RestCueMilestone,
} from "@/lib/rest-timer";
import { ScreenWakeLockController } from "@/lib/screen-wake-lock";
import {
  DEFAULT_REST_ALERT_PREFERENCE,
  planRestCueTransition,
  playRestTonePattern,
  prepareRestAudioContext,
  cancelRestTonePatterns,
  resumeRestAudioContext,
  readRestAlertPreference,
  REST_COMPLETION_TONE_PATTERN,
  REST_COUNTDOWN_TICK_PATTERN,
  requestedRestCueChannels,
  restSoundChannelState,
  restCountdownCueKey,
  restCueOutcome,
  subscribeToRestAlertPreference,
  type RestAlertPreference,
} from "@/lib/rest-alert-preference";
import { ensureRestAudioProgress } from "@/lib/rest-audio-health";
import {
  formatSessionGuidanceAction,
  projectSessionGuidance,
  sessionNonPerformedOutcomeParts,
  sessionEquipmentSetupMatchesExercise,
  type SessionGuidanceFocusAction,
} from "@/lib/session-guidance";
import {
  deploymentRecoveryRequired,
  isDocumentActionTimeout,
  reportDeploymentMismatch,
  reportDocumentActionTimeout,
  withDocumentActionDeadline,
} from "@/lib/deployment-recovery";
import { workingSetDisplayPosition } from "@/lib/session-occurrences";
import {
  patchActiveWorkoutMeasurement,
  readActiveWorkoutMeasurements,
} from "@/lib/active-workout-measurements";
import {
  markWorkoutInteraction,
  WORKOUT_INTERACTION_MARKS,
} from "@/lib/workout-interaction-performance";
import {
  classifyActiveSessionTiming,
  validateOwnerReportedActiveMinutes,
  type ActiveSessionTiming,
} from "@/lib/active-session-timing";
import { createUpdatingSessionEquipmentProjection } from "@/lib/session-equipment-requirements";
import { resolveSetStartingLoad } from "@/lib/set-starting-load";
import {
  INCOMPLETE_SESSION_REASONS,
  INCOMPLETE_SESSION_REASON_LABELS,
  type IncompleteSessionReason,
} from "@/lib/session-completion-semantics";
import { WorkoutFinishReason } from "@/components/session/workout-finish-reason";
import { FinishCopyRemoval } from "@/components/session/finish-copy-removal";
import { WORKOUT_FINISH_NOTE_LIMIT } from "@/lib/workout-finish-command";
import { captureDeviceSession } from "@/lib/device-session";
import {
  finishRecoveryStorageKey,
  legacyFinishRecoveryStorageKey,
  readFinishRecovery,
  readLegacyFinishRecovery,
  writeFinishRecovery,
  type FinishRecoveryCommand,
} from "@/lib/workout-finish-recovery";
import {
  indexExerciseOccurrences,
  nextExerciseActions,
  projectActiveWorkoutViewModel,
} from "@/lib/active-workout-view-model";
import {
  type CurrentSetBlocker,
  formatRetainedContext,
  formatRetainedMeasurement,
  REVIEW_WORKOUT_SET_COPY,
  workoutHashTarget,
  workoutRecoveryDestination,
} from "@/lib/workout-recovery";

function incompleteSessionReasonIsValid(
  value: unknown,
): value is IncompleteSessionReason {
  return typeof value === "string" &&
    INCOMPLETE_SESSION_REASONS.includes(value as IncompleteSessionReason);
}

function useActiveTiming(
  startedAtISO: string,
  initialWallClockSeconds: number,
): ActiveSessionTiming {
  const startedAtMs = new Date(startedAtISO).getTime();
  const [timing, setTiming] = useState(() =>
    classifyActiveSessionTiming(
      new Date(startedAtMs),
      new Date(startedAtMs + initialWallClockSeconds * 1_000),
    ),
  );
  useEffect(() => {
    const compute = () =>
      setTiming(
        classifyActiveSessionTiming(new Date(startedAtISO), new Date()),
      );
    compute();
    const t = setInterval(compute, 30_000);
    return () => clearInterval(t);
  }, [startedAtISO]);
  return timing;
}

function WarmupPanel({
  completed,
  skipped,
  planned,
  remaining,
  children,
}: {
  completed: number;
  skipped: number;
  planned: number;
  remaining: number;
  children: ReactNode;
}) {
  const resolved = planned > 0 && remaining === 0;
  if (resolved) {
    return (
      <details
        id="workout-warmup"
        tabIndex={-1}
        className="scroll-mt-4 rounded-xl border border-violet-300/60 bg-violet-50/60 dark:bg-violet-950/20"
      >
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 rounded-xl px-4 py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2">
          <span className="font-semibold">
            {skipped > 0 ? "Warm-up finished" : "Warm-up complete"}
          </span>
          <span className="text-xs text-muted-foreground">
            {completed} completed
            {skipped > 0 ? ` · ${skipped} skipped` : ""} · Show details
          </span>
        </summary>
        <div className="border-t px-4 pb-4">{children}</div>
      </details>
    );
  }

  return (
    <section
      id="workout-warmup"
      tabIndex={-1}
      aria-labelledby="workout-warmup-heading"
      className="scroll-mt-4 flex flex-col rounded-xl border border-violet-300/60 bg-violet-50/60 p-4 dark:bg-violet-950/20"
    >
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="workout-warmup-heading" className="font-semibold">Warm-up</h2>
        <p className="whitespace-nowrap text-xs text-muted-foreground max-[360px]:text-[0.65rem]">
          <span className="max-[360px]:hidden">
            {completed} completed
            {skipped > 0 ? ` · ${skipped} skipped` : ""} · {remaining} remaining
          </span>
          <span className="hidden max-[360px]:inline">
            {completed} done
            {skipped > 0 ? ` · ${skipped} skip` : ""} · {remaining} left
          </span>
        </p>
      </div>
      {children}
    </section>
  );
}

function actionTargetId(action: SessionGuidanceFocusAction | null): string {
  if (!action) return "finish-workout";
  if (action.kind === "rest") return "workout-rest-status";
  if (action.kind !== "working_set" || !action.sessionExerciseId) {
    return `warmup-occurrence-${action.occurrenceId}`;
  }
  const prefix =
    action.position.kind === "extra" ? "added-set-entry" : "set-entry";
  return `${prefix}-${action.sessionExerciseId}-${action.occurrenceId}`;
}

function skipRecoveryStorageKey(ownerId: string, sessionId: string) {
  return `workout-tracker:skip-recovery:v1:${ownerId}:${sessionId}`;
}

function appendSetRecoveryStorageKey(ownerId: string, sessionId: string) {
  return `workout-tracker:append-set-recovery:v1:${ownerId}:${sessionId}`;
}

type AppendSetRecoveryMarker = {
  sessionExerciseId: string;
  occurrenceId: string;
  expectedSetNo: number;
};

function readAppendSetRecovery(
  storage: Storage,
  key: string,
): AppendSetRecoveryMarker | null {
  try {
    const raw = storage.getItem(key);
    if (raw == null) return null;
    const parsed = JSON.parse(raw) as Partial<AppendSetRecoveryMarker>;
    if (
      typeof parsed.sessionExerciseId !== "string" ||
      parsed.sessionExerciseId.length === 0 ||
      typeof parsed.occurrenceId !== "string" ||
      parsed.occurrenceId.length === 0 ||
      typeof parsed.expectedSetNo !== "number" ||
      !Number.isInteger(parsed.expectedSetNo) ||
      parsed.expectedSetNo < 1 ||
      parsed.expectedSetNo > 100
    ) {
      return null;
    }
    return {
      sessionExerciseId: parsed.sessionExerciseId,
      occurrenceId: parsed.occurrenceId,
      expectedSetNo: parsed.expectedSetNo,
    };
  } catch {
    return null;
  }
}

function writeAppendSetRecovery(
  storage: Storage,
  key: string,
  marker: AppendSetRecoveryMarker,
) {
  try {
    storage.setItem(key, JSON.stringify(marker));
    return true;
  } catch {
    return false;
  }
}

function removeAppendSetRecovery(
  storage: Storage,
  key: string,
  occurrenceId: string,
) {
  try {
    const current = readAppendSetRecovery(storage, key);
    if (current?.occurrenceId !== occurrenceId) return;
    storage.removeItem(key);
  } catch {
    // The marker remains visible as unresolved recovery state in this runner.
  }
}

type LegacySkipReason = "time" | "pain" | "equipment" | "other";
type SkipRecoveryReason = LegacySkipReason | IncompleteSessionReason;

function skipRecoveryReasonLabel(reason: SkipRecoveryReason) {
  return incompleteSessionReasonIsValid(reason)
    ? INCOMPLETE_SESSION_REASON_LABELS[reason].toLowerCase()
    : reason;
}

type SkipRecoveryMarker = {
  exerciseId: string;
  pageTimeOrigin: number;
  runnerInstanceId: string | null;
  reason: SkipRecoveryReason;
  phase: "pending" | "unconfirmed";
  expectedHistoryRevision: number;
};

function skipRecoveryReason(value: unknown): SkipRecoveryMarker["reason"] {
  return typeof value === "string" &&
      (["time", "pain", "equipment", "other"] as const).includes(
        value as LegacySkipReason,
      )
    ? value as LegacySkipReason
    : incompleteSessionReasonIsValid(value)
      ? value
      : "user_choice";
}

function readSkipRecovery(
  storage: Storage,
  key: string,
): SkipRecoveryMarker | null {
  try {
    const raw = storage.getItem(key);
    if (raw == null) return null;
    const parsed = JSON.parse(raw) as Partial<SkipRecoveryMarker>;
    if (
      typeof parsed.exerciseId !== "string" ||
      typeof parsed.pageTimeOrigin !== "number" ||
      !Number.isFinite(parsed.pageTimeOrigin) ||
      (parsed.runnerInstanceId != null &&
        (typeof parsed.runnerInstanceId !== "string" ||
          parsed.runnerInstanceId.length === 0)) ||
      typeof parsed.expectedHistoryRevision !== "number" ||
      !Number.isInteger(parsed.expectedHistoryRevision) ||
      parsed.expectedHistoryRevision < 0 ||
      (parsed.phase != null &&
        parsed.phase !== "pending" &&
        parsed.phase !== "unconfirmed") ||
      !(
        typeof parsed.reason === "string" &&
        (["time", "pain", "equipment", "other"] as const).includes(
          parsed.reason as LegacySkipReason,
        )
      ) &&
      !incompleteSessionReasonIsValid(parsed.reason)
    ) {
      return null;
    }
    return {
      exerciseId: parsed.exerciseId,
      pageTimeOrigin: parsed.pageTimeOrigin,
      runnerInstanceId: parsed.runnerInstanceId ?? null,
      reason: skipRecoveryReason(parsed.reason),
      phase: parsed.phase === "unconfirmed" ? "unconfirmed" : "pending",
      expectedHistoryRevision: parsed.expectedHistoryRevision,
    };
  } catch {
    return null;
  }
}

function writeSkipRecovery(
  storage: Storage,
  key: string,
  marker: SkipRecoveryMarker,
) {
  try {
    storage.setItem(key, JSON.stringify(marker));
  } catch {
    // The in-memory recovery state remains available for this page lifetime.
  }
}

function removeSkipRecovery(storage: Storage, key: string) {
  try {
    storage.removeItem(key);
  } catch {
    // The in-memory recovery state remains authoritative for this page lifetime.
  }
}

function revealWorkoutTarget(
  target: HTMLElement,
  behavior: ScrollBehavior,
) {
  const visualViewport = window.visualViewport;
  const viewportTop = visualViewport?.offsetTop ?? 0;
  const viewportBottom =
    viewportTop + (visualViewport?.height ?? window.innerHeight);
  const stickySummary = document.querySelector<HTMLElement>(
    '[data-testid="active-workout-sticky-summary"]',
  );
  const statusBar = document.querySelector<HTMLElement>(
    '[aria-label="Workout status"]',
  );
  const deviceSaveStatus = document.querySelector<HTMLElement>(
    '[aria-label="Device save status"]',
  );
  const summaryBounds = stickySummary?.getBoundingClientRect();
  // A reveal may pin a summary that is still below the page header. Measure
  // the space it will occupy after scrolling, not its larger initial offset.
  const summaryBottom = summaryBounds && stickySummary
    ? Math.min(
        summaryBounds.bottom,
        viewportTop +
          (Number.parseFloat(window.getComputedStyle(stickySummary).top) || 0) +
          summaryBounds.height,
      )
    : viewportTop;
  const visibleTop = Math.max(
    viewportTop,
    summaryBottom,
  ) + 8;
  const visibleBottom = Math.min(
    viewportBottom,
    statusBar?.getBoundingClientRect().top ?? viewportBottom,
    deviceSaveStatus?.getBoundingClientRect().top ?? viewportBottom,
  ) - 12;
  const revealTarget =
    target.querySelector<HTMLElement>(
      '[data-testid="active-workout-primary"]',
    ) ?? target;
  const availableHeight = Math.max(0, visibleBottom - visibleTop);
  const currentCard = target.id.startsWith("retained-set-") ? null : target.closest<HTMLElement>(
    '[data-testid="current-exercise-card"]',
  );
  const exerciseHeading = currentCard?.querySelector<HTMLElement>(
    'h2[id^="session-exercise-heading-"]',
  );
  const decisionHeading = currentCard?.querySelector<HTMLElement>(
    '[data-active-workout-decision-heading="true"]',
  );
  const visibleControls = [...revealTarget.querySelectorAll<HTMLElement>(
    "input:not([type='radio']), .active-set-stepper",
  )]
    .map((control) => control.getBoundingClientRect())
    .filter((bounds) => bounds.width > 0 && bounds.height > 0);
  const exerciseHeadingBounds = exerciseHeading?.getBoundingClientRect();
  const primaryBounds = revealTarget.getBoundingClientRect();
  const wholePrimaryFits = exerciseHeadingBounds != null &&
    primaryBounds.bottom - exerciseHeadingBounds.top <= availableHeight;
  // The comparison is above the fields. When the full card is too tall,
  // include the last visible entry control before settling the scroll.
  const controlsBottom = visibleControls.length > 0
    ? Math.max(...visibleControls.map((bounds) => bounds.bottom))
    : null;
  const contextBottom = decisionHeading?.getBoundingClientRect().bottom ??
    (wholePrimaryFits ? primaryBounds.bottom : controlsBottom);
  if (
    exerciseHeadingBounds != null &&
    contextBottom != null &&
    contextBottom > exerciseHeadingBounds.top &&
    contextBottom - exerciseHeadingBounds.top <= availableHeight
  ) {
    const contextHeight = contextBottom - exerciseHeadingBounds.top;
    let desiredTop = exerciseHeadingBounds.top;
    if (desiredTop < visibleTop) desiredTop = visibleTop;
    if (desiredTop + contextHeight > visibleBottom) {
      desiredTop = visibleBottom - contextHeight;
    }
    const contextOffset = exerciseHeadingBounds.top - desiredTop;
    if (Math.abs(contextOffset) > 1) {
      window.scrollBy({ left: 0, top: contextOffset, behavior });
    }
    return;
  }
  if (
    !decisionHeading &&
    revealTarget.dataset.testid === "active-workout-primary" &&
    controlsBottom != null &&
    primaryBounds.height > availableHeight &&
    controlsBottom - primaryBounds.top > availableHeight
  ) {
    // At larger text sizes the exercise heading can scroll out of view.
    // Keep the inputs above the dock when they fit together.
    const controlsTop = Math.min(...visibleControls.map((bounds) => bounds.top));
    const desiredTop = Math.min(controlsTop, controlsBottom - availableHeight);
    const offset = desiredTop - visibleTop;
    if (Math.abs(offset) > 1) window.scrollBy({ left: 0, top: offset, behavior });
    return;
  }
  const focalTarget = primaryBounds.height > availableHeight
    ? revealTarget.querySelector<HTMLElement>(
        '[data-testid="active-log-set"]',
      ) ?? revealTarget
    : revealTarget;
  const bounds = focalTarget.getBoundingClientRect();
  let desiredTop = bounds.top;
  if (bounds.height <= availableHeight) {
    if (bounds.top < visibleTop) desiredTop = visibleTop;
    if (bounds.bottom > visibleBottom) {
      desiredTop = visibleBottom - bounds.height;
    }
  } else {
    desiredTop = visibleTop;
  }
  const top = bounds.top - desiredTop;
  if (Math.abs(top) > 1) {
    window.scrollBy({ left: 0, top, behavior });
  }
}

function pendingWarmupButton(target: HTMLElement) {
  return target.querySelector<HTMLElement>(
    "button[role='checkbox'][aria-checked='false']:not([disabled])",
  );
}

function firstVisibleFocusable(target: HTMLElement) {
  // Keep Enter from operating a stepper, submitting a draft or choosing a
  // destructive action immediately after a handoff.
  if (target.matches("[data-active-workout-focus-target]")) return target;
  const heading = target.querySelector<HTMLElement>("h2[id^='session-exercise-heading-']");
  if (heading) return heading;
  return [...target.querySelectorAll<HTMLElement>(
    "input:not([type='hidden']):not([disabled]), button:not([disabled]), [href], [tabindex]:not([tabindex='-1'])",
  )].find((candidate) => {
    const bounds = candidate.getBoundingClientRect();
    return bounds.width > 0 && bounds.height > 0 &&
      candidate.getAttribute("aria-hidden") !== "true";
  }) ?? null;
}

function isEditingWorkoutField() {
  return document.activeElement instanceof HTMLElement &&
    document.activeElement.matches("input, textarea, select, [contenteditable='true']");
}

function subscribeToRestVisibility(listener: () => void) {
  document.addEventListener("visibilitychange", listener);
  window.addEventListener("pageshow", listener);
  window.addEventListener("focus", listener);
  return () => {
    document.removeEventListener("visibilitychange", listener);
    window.removeEventListener("pageshow", listener);
    window.removeEventListener("focus", listener);
  };
}

function subscribeToConnectivity(listener: () => void) {
  window.addEventListener("online", listener);
  window.addEventListener("offline", listener);
  return () => {
    window.removeEventListener("online", listener);
    window.removeEventListener("offline", listener);
  };
}

function actionIdentity(action: SessionGuidanceFocusAction | null) {
  if (!action) return null;
  return action.kind === "rest" ? action.actionId : action.occurrenceId;
}

function actionOccurrenceId(action: SessionGuidanceFocusAction | null) {
  if (!action) return null;
  return action.kind === "rest"
    ? action.source?.occurrenceId ?? action.actionId
    : action.occurrenceId;
}

function subscribeToClientHydration() {
  return () => undefined;
}

function getClientHydrationSnapshot() {
  return true;
}

function getServerHydrationSnapshot() {
  return false;
}

export function SessionRunner(server: SessionRunnerProps) {
  const online = useSyncExternalStore(subscribeToConnectivity, () => navigator.onLine, () => true);
  const equipmentSelectionOutbox = useSyncExternalStore(
    subscribeToEquipmentSelectionOutbox,
    getEquipmentSelectionOutboxSnapshot,
    getEquipmentSelectionOutboxServerSnapshot,
  );
  const sessionEquipmentEntries = useMemo(
    () => equipmentSelectionOutbox.entries.filter(
      (entry) => entry.ownerId === server.ownerId && entry.sessionId === server.sessionId,
    ),
    [equipmentSelectionOutbox.entries, server.ownerId, server.sessionId],
  );
  const automaticSetupPending = sessionEquipmentEntries.some((entry) =>
    entry.provenance === "auto_unique" && entry.status === "queued" && entry.attemptCount === 0,
  );
  const [discarding, setDiscarding] = useState(false);
  const [equipmentAcknowledgements, setEquipmentAcknowledgements] = useState<
    Record<string, EquipmentComparisonTarget>
  >({});
  const {
    guidance: equipmentRead,
    occurrences: equipmentOccurrencesForLedger,
    equipmentOccurrences,
    targets: comparisonRefreshTargets,
    failed: equipmentReadFailed,
    retry: retryEquipmentRead,
  } = useSessionEquipment(
    server,
    equipmentAcknowledgements,
    online && !discarding,
    automaticSetupPending,
  );
  const props = equipmentRead ? {
    ...server,
    occurrences: equipmentOccurrencesForLedger,
    equipmentSetups: equipmentRead.equipmentSetups,
    previousCombinedByExercise: equipmentRead.previousCombinedByExercise,
    plateConfigs: equipmentRead.plateConfigs,
    incrementals: equipmentRead.incrementals,
    rehearsalSource: equipmentRead.rehearsalSource,
  } : server;
  const pageVisible = useSyncExternalStore(
    subscribeToRestVisibility,
    () => document.visibilityState === "visible",
    () => false,
  );
  const restAlertPreference = useSyncExternalStore(
    subscribeToRestAlertPreference,
    () => readRestAlertPreference(window.localStorage),
    () => DEFAULT_REST_ALERT_PREFERENCE,
  );
  const router = useRouter();
  const [skipRecoveryRunnerInstanceId] = useState(() => createClientUuid());
  const runnerActiveRef = useRef(true);
  const timing = useActiveTiming(
    props.startedAtISO,
    props.initialWallClockSeconds ?? 0,
  );
  const elapsed = timing.wallClockLabel;
  const fatigueLabelId = useId();
  const [exercises, setExercises] = useState<SessionExerciseData[]>(
    props.exercises
  );
  const [historyRevision, setHistoryRevision] = useState(
    props.historyRevision,
  );
  const effectiveHistoryRevision = Math.max(
    historyRevision,
    props.historyRevision,
  );
  const [occurrences, setOccurrences] = useState<SessionOccurrenceData[]>(
    props.occurrences,
  );
  const hasStructuredWarmup = occurrences.some(
    (occurrence) => occurrence.kind !== "working_set",
  );
  const workoutViewKey = `${props.ownerId}:${props.sessionId}`;
  const workoutView = useSyncExternalStore(
    useCallback((listener) => workoutViewStore.subscribe(workoutViewKey, listener), [workoutViewKey]),
    useCallback(() => workoutViewStore.getSnapshot(workoutViewKey), [workoutViewKey]),
    workoutViewServerSnapshot,
  );
  const setWorkoutView = useCallback((view: WorkoutView) => {
    workoutViewStore.setView(workoutViewKey, view);
  }, [workoutViewKey]);
  const [expandedId, setExpandedId] = useState<string | null>(() => {
    const firstOpen = props.exercises.find(
      (e) => e.modificationType !== "skipped"
    );
    return firstOpen?.id ?? null;
  });
  const [collapsedActiveGroupMemberState, setCollapsedActiveGroupMemberState] =
    useState<{
      groupId: string | null;
      currentActionSessionExerciseId: string | null;
      ids: Set<string>;
    }>(() => ({
      groupId: null,
      currentActionSessionExerciseId: null,
      ids: new Set(),
    }));
  const [skipRecoveryExerciseId, setSkipRecoveryExerciseId] = useState<
    string | null
  >(null);
  const [skipConfirmationExerciseId, setSkipConfirmationExerciseId] = useState<
    string | null
  >(null);
  const [skipConfirmationError, setSkipConfirmationError] = useState<{
    exerciseId: string;
    message: string;
  } | null>(null);
  const skipRecoverySettlementPending =
    skipRecoveryExerciseId != null && historyRevision > props.historyRevision;
  const skipReconciliationRef = useRef<Set<string>>(new Set());
  const skipUnconfirmedRef = useRef<Set<string>>(new Set());
  const skipRequestRunnerInstanceRef = useRef<Record<string, string>>({});
  const pageUnloadingRef = useRef(false);
  const skipRecoveryKey = skipRecoveryStorageKey(
    props.ownerId,
    props.sessionId,
  );
  const appendRecoveryKey = appendSetRecoveryStorageKey(
    props.ownerId,
    props.sessionId,
  );
  const finishRecoveryKey = finishRecoveryStorageKey(
    props.ownerId,
    props.sessionId,
  );
  const legacyFinishRecoveryKey = legacyFinishRecoveryStorageKey(
    props.ownerId,
    props.sessionId,
  );
  const [appendRecoveryMarker, setAppendRecoveryMarker] = useState<
    AppendSetRecoveryMarker | null
  >(null);
  const [appendRecoveryHydrated, setAppendRecoveryHydrated] = useState(false);
  const [finishRecoveryCommand, setFinishRecoveryCommand] = useState<
    FinishRecoveryCommand | null
  >(null);
  const finishRaw = useRef<string | null>(null);
  const legacyFinishRaw = useRef<string | null>(null);
  const [unreadableFinish, setUnreadableFinish] = useState<{ raw: string | null; key?: string } | null>(null);
  const [serverNeedsTimingReview, setServerNeedsTimingReview] = useState(false);
  const [finishRecoveryHydrated, setFinishRecoveryHydrated] = useState(false);
  const previousCurrentActionIdRef = useRef<string | null>(null);
  const previousCurrentActionKindRef = useRef<
    SessionGuidanceFocusAction["kind"] | null
  >(null);
  const previousCurrentActionSessionExerciseIdRef = useRef<string | null>(null);
  const exerciseDisclosureGenerationRef = useRef(0);
  const [actionFragment] = useState(createWorkoutActionFragment);
  const lastConsumedWorkoutHashRef = useRef<string | null>(null);
  const staleWorkoutActionHashRef = useRef(false);
  const [explicitSetRecoveryOccurrenceId, setExplicitSetRecoveryOccurrenceId] =
    useState<string | null>(null);
  const [timer, setTimer] = useState<DurableRestTimer | null>(null);
  const [manualRestChoice, setManualRestChoice] = useState<{
    generationId: string;
    destinationId: string;
  } | null>(null);
  const rehearsalTrigger = useRef<HTMLButtonElement>(null);
  const [rehearsal, setRehearsal] = useState<{ key: string | null; draftLimits: string[] } | null>(null);
  const rehearsalOpen = rehearsal != null;
  const [restTimerInvalid, setRestTimerInvalid] = useState(false);
  const [restTimerHydrated, setRestTimerHydrated] = useState(false);
  const [restNow, setRestNow] = useState(() => Date.now());
  const previousRestRemainingRef = useRef<number | null>(null);
  const restWasVisibleRef = useRef(true);
  const serverOccurrenceIdsRef = useRef(
    new Set(props.occurrences.map((occurrence) => occurrence.id)),
  );
  const requestedOrderConflictRefreshesRef = useRef<Set<string>>(new Set());
  const [finishOpen, setFinishOpen] = useState(
    props.initialTimingReviewOpen ?? false,
  );
  const [unmatchedSetCopy, setUnmatchedSetCopy] = useState<string | null>(null);
  const [finishNote, setFinishNote] = useState("");
  const [fatigue, setFatigue] = useState<number | null>(null);
  const [completionReason, setCompletionReason] =
    useState<IncompleteSessionReason | null>(null);
  const [warmupPlanOpen, setWarmupPlanOpen] = useState(false);
  const [completedWarmupsOpen, setCompletedWarmupsOpen] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [finishError, setFinishError] = useState<string | null>(null);
  const [finishConflictDetected, setFinishConflictDetected] = useState(false);
  const [recordedEnqueueCount, setRecordedEnqueueCount] = useState(0);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      markWorkoutInteraction(WORKOUT_INTERACTION_MARKS.sessionCockpitUsable);
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      try {
        const saved = readFinishRecovery(window.localStorage, finishRecoveryKey, props.sessionId);
        finishRaw.current = saved.raw;
        if (saved.state === "unreadable") {
          setUnreadableFinish({ raw: saved.raw });
          setFinishOpen(true);
          return;
        }
        const retained = saved.state === "empty" ? null : saved.command;
        setFinishRecoveryCommand(saved.state === "retry" ? saved.command : null);
        setServerNeedsTimingReview(saved.state === "review");
        if (retained) {
          setFinishNote(retained.note ?? "");
          setFatigue(retained.fatigue ?? null);
          setCompletionReason(retained.completionReason ?? null);
          setDurationChoice(saved.state === "review" ? null : retained.durationDecision.basis);
          setOwnerReportedMinutes(retained.durationDecision.basis === "owner_reported"
            ? String(retained.durationDecision.activeDurationSeconds / 60)
            : "");
          setFinishOpen(true);
          return;
        }
        const raw = window.localStorage.getItem(legacyFinishRecoveryKey);
        const legacy = readLegacyFinishRecovery(raw, props.sessionId);
        if (raw != null && !legacy) {
          setUnreadableFinish({ raw, key: legacyFinishRecoveryKey });
          setFinishOpen(true);
          return;
        }
        if (legacy) {
          legacyFinishRaw.current = raw;
          setFinishNote(legacy.note ?? "");
          setFatigue(legacy.fatigue ?? null);
          setDurationChoice(legacy.durationDecision.basis);
          setOwnerReportedMinutes(legacy.durationDecision.basis === "owner_reported"
            ? String(legacy.durationDecision.activeDurationSeconds / 60)
            : "");
          setFinishOpen(true);
          setFinishError(
            "Your finish details were kept by an older version. Review them and choose a reason for any remaining work.",
          );
        }
      } catch {
        setUnreadableFinish({ raw: null });
      } finally {
        setFinishRecoveryHydrated(true);
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [finishRecoveryKey, legacyFinishRecoveryKey, props.sessionId]);

  useEffect(() => {
    runnerActiveRef.current = true;
    return () => {
      runnerActiveRef.current = false;
    };
  }, []);
  const [durationChoice, setDurationChoice] =
    useState<ActiveDurationChoice | null>(() =>
      props.initialTimingReviewRequired
        ? null
        : "wall_clock_no_stale_signal",
    );
  const [ownerReportedMinutes, setOwnerReportedMinutes] = useState("");
  const [coachOpen, setCoachOpen] = useState(false);
  const [coachExerciseId, setCoachExerciseId] = useState<string | null>(null);
  const [coachDraft, setCoachDraft] = useState<LiveCoachDraft | null>(null);
  const coachDraftSequenceRef = useRef(0);
  const [adjustment, setAdjustment] = useState<{
    exerciseId: string;
    intent: ExerciseAdjustmentIntent;
  } | null>(null);
  const [occurrenceAction, setOccurrenceAction] = useState<{
    occurrenceId: string;
    mode: "skip" | "note";
  } | null>(null);
  const [runtimeSaveStates, setRuntimeSaveStates] = useState<
    Record<string, "saving" | "retrying">
  >({});
  const [acknowledgedOccurrenceIds, setAcknowledgedOccurrenceIds] = useState<
    string[]
  >([]);
  const [latestSetAcknowledgement, setLatestSetAcknowledgement] =
    useState<SetAcknowledgementReceipt | null>(null);
  const [
    occurrenceRuntimeSaveStates,
    setOccurrenceRuntimeSaveStates,
  ] = useState<Record<string, "saving" | "retrying">>({});
  const occurrenceEnqueueInFlightRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const onPageHide = () => {
      pageUnloadingRef.current = true;
      actionFragment.cancel();
    };
    const onPageShow = () => {
      pageUnloadingRef.current = false;
    };
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("popstate", actionFragment.cancel);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("popstate", actionFragment.cancel);
    };
  }, [actionFragment]);

  const clearSkipRecovery = useCallback((sessionExerciseId: string) => {
    skipUnconfirmedRef.current.delete(sessionExerciseId);
    setSkipRecoveryExerciseId((current) =>
      current === sessionExerciseId ? null : current,
    );
    setSkipConfirmationExerciseId((current) =>
      current === sessionExerciseId ? null : current,
    );
    const storedMarker = readSkipRecovery(
      window.sessionStorage,
      skipRecoveryKey,
    );
    if (storedMarker?.exerciseId === sessionExerciseId) {
      removeSkipRecovery(window.sessionStorage, skipRecoveryKey);
    }
  }, [skipRecoveryKey]);

  const failSkipRecovery = useCallback((
    sessionExerciseId: string,
    reason: SkipRecoveryMarker["reason"],
    message: string,
  ) => {
    skipUnconfirmedRef.current.add(sessionExerciseId);
    const storedMarker = readSkipRecovery(
      window.sessionStorage,
      skipRecoveryKey,
    );
    writeSkipRecovery(window.sessionStorage, skipRecoveryKey, {
      exerciseId: sessionExerciseId,
      pageTimeOrigin:
        storedMarker?.exerciseId === sessionExerciseId
          ? storedMarker.pageTimeOrigin
          : window.performance.timeOrigin,
      runnerInstanceId: skipRecoveryRunnerInstanceId,
      reason,
      phase: "unconfirmed",
      expectedHistoryRevision:
        storedMarker?.exerciseId === sessionExerciseId
          ? storedMarker.expectedHistoryRevision
          : effectiveHistoryRevision,
    });
    setSkipConfirmationExerciseId((current) =>
      current === sessionExerciseId ? null : current,
    );
    setSkipRecoveryExerciseId(sessionExerciseId);
    setExpandedId(sessionExerciseId);
    setSkipConfirmationError({ exerciseId: sessionExerciseId, message });
  }, [
    effectiveHistoryRevision,
    skipRecoveryKey,
    skipRecoveryRunnerInstanceId,
  ]);

  useEffect(() => {
    if (skipRecoveryExerciseId != null) return;
    const storedMarker = readSkipRecovery(
      window.sessionStorage,
      skipRecoveryKey,
    );
    if (storedMarker == null) return;
    const linkedExercise = exercises.find(
      (exercise) => storedMarker.exerciseId === exercise.id,
    );
    if (!linkedExercise) {
      removeSkipRecovery(window.sessionStorage, skipRecoveryKey);
      return;
    }
    const frame = window.requestAnimationFrame(() => {
      const unconfirmed =
        storedMarker.phase === "unconfirmed" ||
        skipUnconfirmedRef.current.has(linkedExercise.id);
      if (unconfirmed) skipUnconfirmedRef.current.add(linkedExercise.id);
      setSkipRecoveryExerciseId(linkedExercise.id);
      setExpandedId(linkedExercise.id);
      setSkipConfirmationExerciseId(
        linkedExercise.modificationType === "skipped" ||
          unconfirmed
          ? null
          : linkedExercise.id,
      );
      setSkipConfirmationError(
        linkedExercise.modificationType !== "skipped" &&
          unconfirmed
          ? {
              exerciseId: linkedExercise.id,
              message: `Repbook could not confirm the ${skipRecoveryReasonLabel(storedMarker.reason)} skip after the reload. Review the exercise, then try skipping again or return to the current set.`,
            }
          : null,
      );
    });
    if (
      linkedExercise.modificationType !== "skipped" &&
      storedMarker.phase === "pending" &&
      skipRecoveryNeedsReconciliation({
        markerRunnerInstanceId: storedMarker.runnerInstanceId,
        currentRunnerInstanceId: skipRecoveryRunnerInstanceId,
      })
    ) {
      const reconciliationKey = [
        storedMarker.exerciseId,
        storedMarker.reason,
        storedMarker.runnerInstanceId ?? "legacy",
        storedMarker.expectedHistoryRevision,
      ].join(":");
      if (!skipReconciliationRef.current.has(reconciliationKey)) {
        skipReconciliationRef.current.add(reconciliationKey);
        void withDocumentActionDeadline(skipExercise({
          sessionExerciseId: storedMarker.exerciseId,
          reason: storedMarker.reason,
          expectedHistoryRevision: storedMarker.expectedHistoryRevision,
        })).then((result) => {
          if (
            pageUnloadingRef.current || !runnerActiveRef.current
          ) {
            return;
          }
          if (!result.ok) {
            failSkipRecovery(
              storedMarker.exerciseId,
              storedMarker.reason,
              `${result.message} Review the ${skipRecoveryReasonLabel(storedMarker.reason)} skip, then try again or return to the current set.`,
            );
            return;
          }
          patchExercise(storedMarker.exerciseId, {
            modificationType: "skipped",
            skipReason: storedMarker.reason,
          });
          setOccurrences((current) => current.map((occurrence) =>
            occurrence.sessionExerciseId === storedMarker.exerciseId &&
            occurrence.outcome === "pending"
              ? {
                  ...occurrence,
                  outcome: "skipped",
                  outcomeReason: `exercise:${storedMarker.reason}`,
                  revision: occurrence.revision + 1,
                  resolvedAt: new Date().toISOString(),
                }
              : occurrence,
          ));
          setSkipConfirmationExerciseId(null);
          setHistoryRevision(result.historyRevision);
        }).catch((error) => {
          if (isDocumentActionTimeout(error)) reportDocumentActionTimeout();
          else reportDeploymentMismatch(error);
          if (
            pageUnloadingRef.current || !runnerActiveRef.current
          ) {
            return;
          }
          failSkipRecovery(
            storedMarker.exerciseId,
            storedMarker.reason,
            `Repbook could not confirm the ${skipRecoveryReasonLabel(storedMarker.reason)} skip after the reload. Review the exercise, then try again or return to the current set.`,
          );
        });
      }
    }
    return () => window.cancelAnimationFrame(frame);
  }, [
    exercises,
    failSkipRecovery,
    skipRecoveryExerciseId,
    skipRecoveryKey,
    skipRecoveryRunnerInstanceId,
  ]);
  useEffect(() => {
    if (skipRecoveryExerciseId == null) return;
    const authoritative = props.exercises.find(
      (exercise) =>
        exercise.id === skipRecoveryExerciseId &&
        exercise.modificationType === "skipped",
    );
    if (!authoritative) return;
    const frame = window.requestAnimationFrame(() => {
      skipUnconfirmedRef.current.delete(skipRecoveryExerciseId);
      setExercises((current) => current.map((exercise) =>
        exercise.id === authoritative.id
          ? {
              ...exercise,
              modificationType: "skipped",
              skipReason: authoritative.skipReason,
            }
          : exercise,
      ));
      setSkipConfirmationExerciseId(null);
      setSkipConfirmationError((current) =>
        current?.exerciseId === authoritative.id ? null : current,
      );
    });
    return () => window.cancelAnimationFrame(frame);
  }, [props.exercises, skipRecoveryExerciseId]);
  const [equipmentChoices, setEquipmentChoices] = useState<Record<string, EquipmentLoadChoice>>({});
  const audioContextRef = useRef<AudioContext | null>(null);
  const audioCueBlockedRef = useRef(false);
  const [restSoundState, setRestSoundState] = useState<RestCueChannelOutcome>(
    "not_requested",
  );
  const lastRestCountdownCueRef = useRef<string | null>(null);
  const outbox = useSyncExternalStore(
    subscribeToWorkoutSetOutbox,
    getWorkoutSetOutboxSnapshot,
    getWorkoutSetOutboxServerSnapshot
  );
  const sessionEntries = useMemo(
    () =>
      outbox.entries.filter(
        (entry) =>
          entry.ownerId === props.ownerId && entry.sessionId === props.sessionId
      ),
    [outbox.entries, props.ownerId, props.sessionId]
  );
  const projectedWorkoutSetClientKeysRef = useRef<Set<string> | null>(null);
  useLayoutEffect(() => {
    const projectedClientKeys = new Set(
      sessionEntries.map((entry) => entry.clientKey),
    );
    const previousClientKeys = projectedWorkoutSetClientKeysRef.current;
    if (previousClientKeys != null) {
      for (const clientKey of projectedClientKeys) {
        if (!previousClientKeys.has(clientKey)) {
          markWorkoutInteraction(WORKOUT_INTERACTION_MARKS.setUiAdvanced);
        }
      }
    }
    projectedWorkoutSetClientKeysRef.current = projectedClientKeys;
  }, [sessionEntries]);
  const failedSetEntries = useMemo(
    () => sessionEntries.filter((entry) => entry.status === "needs_attention"),
    [sessionEntries],
  );
  const failedSetRecoverySignature = useMemo(
    () => failedSetEntries
      .map((entry) =>
        `${entry.clientKey}:${entry.attemptCount}:${entry.lastAttemptAtISO ?? "none"}`,
      )
      .join("|"),
    [failedSetEntries],
  );
  const hasLinkedFailure = useEffectEvent(() => {
    const linkedCopy = workoutHashTarget(window.location.hash);
    return failedSetEntries.some((entry) => linkedCopy === `retained-set-${entry.clientKey}`);
  });
  // An identical queue notification must not cancel the pending focus frame.
  // Only a change to the failed commands or attempts starts a new reveal.
  useEffect(() => {
    if (!failedSetRecoverySignature) return;
    markWorkoutInteraction(WORKOUT_INTERACTION_MARKS.setRecoveryRendered);
    if (hasLinkedFailure()) return;
    let firstFrame = 0;
    let secondFrame = 0;
    firstFrame = window.requestAnimationFrame(() => {
      secondFrame = window.requestAnimationFrame(() => {
        const target = document.querySelector<HTMLElement>(
          '[data-testid="workout-recovery-status"]',
        );
        if (!target || isEditingWorkoutField() || document.querySelector('[role="dialog"]')) return;
        revealWorkoutTarget(target, "auto");
        target.focus({ preventScroll: true });
      });
    });
    return () => {
      window.cancelAnimationFrame(firstFrame);
      window.cancelAnimationFrame(secondFrame);
    };
  }, [failedSetRecoverySignature]);
  useEffect(() => {
    const resolvedBlockerIds = new Set(
      sessionEntries.flatMap((entry) => {
        const blocker = entry.orderBlocker;
        if (!blocker) return [];
        const authoritative = props.occurrences.find(
          (occurrence) => occurrence.id === blocker.occurrenceId,
        );
        return authoritative && authoritative.outcome !== "pending"
          ? [blocker.occurrenceId]
          : [];
      }),
    );
    for (const blockerOccurrenceId of resolvedBlockerIds) {
      void releaseWorkoutSetOrderBlockersForOccurrence(
        blockerOccurrenceId,
      ).then((released) => {
        if (!released.ok) toast.error(released.reason);
      });
    }
  }, [props.occurrences, sessionEntries]);
  const equipmentOutboxHydrated = useSyncExternalStore(
    subscribeToClientHydration,
    getClientHydrationSnapshot,
    getServerHydrationSnapshot,
  );
  const occurrenceOutbox = useSyncExternalStore(
    subscribeToOccurrenceMutationOutbox,
    getOccurrenceMutationOutboxSnapshot,
    getOccurrenceMutationOutboxServerSnapshot,
  );
  const sessionOccurrenceEntries = useMemo(
    () =>
      occurrenceOutbox.entries.filter(
        (entry) =>
          entry.ownerId === props.ownerId && entry.sessionId === props.sessionId,
      ),
    [occurrenceOutbox.entries, props.ownerId, props.sessionId],
  );

  // A router refresh preserves this Client Component whenever the session-wide
  // history revision is unchanged. Reconcile occurrence rows by their own
  // monotonic revision so an acknowledgement in another tab, an equipment
  // refresh, or an order-conflict recovery cannot leave a stale local ledger
  // presenting a later set as actionable. Rows created locally by the append
  // action remain until the refreshed server payload includes them.
  useEffect(() => {
    const previousServerIds = serverOccurrenceIdsRef.current;
    const nextServerIds = new Set(
      props.occurrences.map((occurrence) => occurrence.id),
    );
    const reconcile = window.setTimeout(() => {
      setOccurrences((current) => reconcileServerOccurrences({
        current,
        server: props.occurrences,
        previousServerIds,
        pendingMutationOccurrenceIds: new Set(
          sessionOccurrenceEntries.map((entry) => entry.occurrenceId),
        ),
        acknowledgedOccurrenceIds: new Set(acknowledgedOccurrenceIds),
      }));
      serverOccurrenceIdsRef.current = nextServerIds;
    }, 0);
    return () => window.clearTimeout(reconcile);
  }, [
    acknowledgedOccurrenceIds,
    props.occurrences,
    sessionOccurrenceEntries,
  ]);

  const workoutRefreshPending = useRef(false);
  const workoutRefreshQueued = useRef(false);
  const [workoutRefreshFailed, setWorkoutRefreshFailed] = useState(false);
  const checkWorkout = useCallback(async function check() {
    const current = captureDeviceSession();
    if (!current() || !runnerActiveRef.current || deploymentRecoveryRequired()) return;
    if (workoutRefreshPending.current) {
      // Another conflict or reconnect can arrive before the old read settles.
      workoutRefreshQueued.current = true;
      return;
    }
    if (!navigator.onLine) {
      toast.error("Reconnect to check the workout. Your copy is still on this device.");
      return;
    }
    workoutRefreshPending.current = true;
    let confirmed = false;
    try {
      confirmed = await withDocumentActionDeadline(refreshActiveWorkout(props.sessionId));
    } catch (error) {
      if (isDocumentActionTimeout(error)) reportDocumentActionTimeout();
      else reportDeploymentMismatch(error);
    } finally {
      workoutRefreshPending.current = false;
      if (current() && runnerActiveRef.current) {
        setWorkoutRefreshFailed(!confirmed);
        if (workoutRefreshQueued.current && navigator.onLine) {
          workoutRefreshQueued.current = false;
          void check();
        }
      }
    }
  }, [props.sessionId]);
  useEffect(() => {
    const requested = requestedOrderConflictRefreshesRef.current;
    if (!online) {
      requested.clear();
      workoutRefreshQueued.current = false;
      return;
    }
    let needsRefresh = false;
    for (const entry of failedSetEntries) {
      const blocker = entry.orderBlocker;
      if (!blocker || requested.has(entry.clientKey)) continue;
      const known = props.occurrences.find((row) => row.id === blocker.occurrenceId);
      if (known && known.outcome !== "pending") continue;
      requested.add(entry.clientKey);
      needsRefresh = true;
    }
    // Let the signed-in boundary register before checking retained work on mount.
    if (needsRefresh) queueMicrotask(() => void checkWorkout());
  }, [failedSetEntries, online, props.occurrences, checkWorkout]);

  const safeEquipmentSetups = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(props.equipmentSetups).filter(
          ([sessionExerciseId, setup]) => {
            const exercise = exercises.find(
              (candidate) => candidate.id === sessionExerciseId,
            );
            return (
              exercise != null &&
              sessionEquipmentSetupMatchesExercise(exercise, setup)
            );
          },
        ),
      ),
    [props.equipmentSetups, exercises],
  );
  const latestEquipmentEntry = useMemo(
    () => new Map(sessionEquipmentEntries.map((entry) => [entry.sessionExerciseId, entry])),
    [sessionEquipmentEntries],
  );
  const equipmentLoadMeanings = useMemo(
    () => Object.fromEntries(Object.entries(safeEquipmentSetups).map(([id, setup]) => [
      id,
      resolveEquipmentLoadEntry(setup, latestEquipmentEntry.get(id), equipmentChoices[id]) ?? "legacy_unknown",
    ])),
    [safeEquipmentSetups, latestEquipmentEntry, equipmentChoices],
  );
  const comparisonUnavailableByExerciseId = useMemo(
    () => Object.fromEntries(exercises.map((exercise) => {
      const equipmentState = equipmentSelectionComparisonState(
        equipmentSelectionOutbox,
        {
          ownerId: props.ownerId,
          sessionId: props.sessionId,
          sessionExerciseId: exercise.id,
        },
      );
      return [
        exercise.id,
        previousComparableIsTemporarilyUnavailable({
          equipmentOutboxHydrated,
          equipmentState,
          awaitingServerRefresh:
            comparisonRefreshTargets[exercise.id] != null,
        }),
      ];
    })),
    [
      comparisonRefreshTargets,
      equipmentOutboxHydrated,
      equipmentSelectionOutbox,
      props.ownerId,
      props.sessionId,
      exercises,
    ],
  );
  const shownExercises = useMemo(() => {
    const serverExercises = new Map(props.exercises.map((exercise) => [exercise.id, exercise]));
    return mergeSessionOutboxSets(
      exercises.map((exercise) => {
        // An optimistic replacement keeps the slot ID but not the movement.
        // Do not revive the old movement's comparison or last-recorded detail.
        const server = serverExercises.get(exercise.id);
        const previousComparable = server?.exerciseId !== exercise.exerciseId
          ? undefined
          : equipmentLoadMeanings[exercise.id] === "combined_stacks"
            ? props.previousCombinedByExercise?.[exercise.id]
            : equipmentRead?.previousComparableByExercise[exercise.id] ?? server.previousComparable;
        return {
          ...exercise,
          previousComparable:
            previousComparable?.status === "available" &&
            previousComparable.exerciseId !== exercise.exerciseId
              ? undefined
              : previousComparable,
        };
      }),
      sessionEntries,
      runtimeSaveStates,
      {
        equipmentSetups: safeEquipmentSetups,
        loadMeanings: equipmentLoadMeanings,
        comparisonUnavailable: comparisonUnavailableByExerciseId,
      },
    );
  }, [
    comparisonUnavailableByExerciseId,
    equipmentLoadMeanings,
    exercises,
    props.exercises,
    props.previousCombinedByExercise,
    equipmentRead,
    runtimeSaveStates,
    safeEquipmentSetups,
    sessionEntries,
  ]);
  const revealLinkedCopy = useEffectEvent((entry: WorkoutSetOutboxEntry) => {
    if (!isEditingWorkoutField()) revealUnsavedSet(entry);
  });
  useEffect(() => {
    const revealLinkedExercise = () => {
      const targetId = workoutHashTarget(window.location.hash);
      if (!targetId || lastConsumedWorkoutHashRef.current === targetId) return;

      if (targetId.startsWith("retained-set-")) {
        // A fragment identifies a device copy only inside this owner and
        // session. Wait for queue hydration. Never substitute a nearby set.
        const copy = sessionEntries.find((entry) => `retained-set-${entry.clientKey}` === targetId);
        if (copy) {
          lastConsumedWorkoutHashRef.current = targetId;
          revealLinkedCopy(copy);
        }
        return;
      }
      const destination = workoutRecoveryDestination(
        targetId, shownExercises, occurrences,
        new Set(sessionEntries.flatMap((entry) => entry.occurrenceId ? [entry.occurrenceId] : [])),
      );
      if (!destination) {
        setExplicitSetRecoveryOccurrenceId(null);
        staleWorkoutActionHashRef.current = /^(?:added-)?set-entry-|^warmup-occurrence-/.test(targetId);
        return;
      }

      lastConsumedWorkoutHashRef.current = targetId;
      staleWorkoutActionHashRef.current = false;
      setExplicitSetRecoveryOccurrenceId(destination.kind === "set" ? destination.occurrenceId : null);
      if (destination.exerciseId) setExpandedId(destination.exerciseId);
      else setWarmupPlanOpen(true);
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (workoutHashTarget(window.location.hash) !== targetId || isEditingWorkoutField()) return;
          const target = document.getElementById(targetId);
          if (!target) return;
          const focusTarget = destination.kind === "warmup"
            ? pendingWarmupButton(target)
            : firstVisibleFocusable(target);
          revealWorkoutTarget(destination.kind === "exercise" && focusTarget ? focusTarget : target, activeWorkoutScrollBehavior());
          (focusTarget ?? target).focus({ preventScroll: true });
        });
      });
    };
    const revealChangedHash = () => {
      actionFragment.cancel();
      lastConsumedWorkoutHashRef.current = null;
      staleWorkoutActionHashRef.current = false;
      setExplicitSetRecoveryOccurrenceId(null);
      revealLinkedExercise();
    };
    revealLinkedExercise();
    window.addEventListener("hashchange", revealChangedHash);
    return () => window.removeEventListener("hashchange", revealChangedHash);
  }, [actionFragment, occurrences, shownExercises, sessionEntries]);
  const guidance = useMemo(
    () =>
      projectSessionGuidance({
        occurrences,
        exercises: shownExercises,
        exerciseGroups: props.exerciseGroups,
        equipmentSetups: safeEquipmentSetups,
        restTimer: restTimerHydrated ? timer : null,
      }),
    [
      occurrences,
      props.exerciseGroups,
      restTimerHydrated,
      safeEquipmentSetups,
      shownExercises,
      timer,
    ],
  );
  const locallyRecordedOccurrenceIds = useMemo(
    () => new Set(sessionEntries.flatMap((entry) =>
      entry.occurrenceId ? [entry.occurrenceId] : [],
    )),
    [sessionEntries],
  );
  const exerciseLedger = useMemo(() => indexExerciseOccurrences(occurrences), [occurrences]);
  const nextByExercise = useMemo(
    () => nextExerciseActions(exerciseLedger, locallyRecordedOccurrenceIds),
    [exerciseLedger, locallyRecordedOccurrenceIds],
  );
  const activeRestAction =
    guidance.currentAction?.kind === "rest" ? guidance.currentAction : null;
  const restResumeAction =
    activeRestAction != null && activeRestAction.destination == null
      ? guidance.current
      : null;
  const currentStatusAction = activeRestAction
    ? activeRestAction.destination ?? restResumeAction ?? activeRestAction
    : guidance.currentAction;
  const activeRestSource = activeRestAction?.source ?? null;
  const straightSetRestContinuation =
    activeRestAction?.restKind === "straight_set" && activeRestSource
      ? guidance.actions.find(
          (action) =>
            action.kind === "working_set" &&
            action.sessionExerciseId ===
              activeRestSource.sessionExerciseId &&
            action.sequenceIdx > activeRestSource.sequenceIdx &&
            action.truth === "pending" &&
            !locallyRecordedOccurrenceIds.has(action.occurrenceId),
        ) ?? null
      : null;
  const extraRestOccurrence = timer?.sourceOccurrenceId == null
    ? occurrences.find((occurrence) => occurrence.id === timer?.generationId &&
        occurrence.kind === "working_set" && occurrence.origin === "ad_hoc" && occurrence.outcome === "pending")
    : undefined;
  const extraRestExerciseId = extraRestOccurrence?.sessionExerciseId ??
    (timer?.generationId === appendRecoveryMarker?.occurrenceId ? appendRecoveryMarker?.sessionExerciseId : undefined);
  const extraRestExercise = extraRestExerciseId
    ? exercises.find((exercise) => exercise.id === extraRestExerciseId)
    : undefined;
  const extraRestDestinationLabel = extraRestExercise
    ? `${extraRestExercise.name}, extra set ${(extraRestOccurrence?.kindOrdinal ?? (appendRecoveryMarker?.expectedSetNo ?? 1) - 1) + 1}`
    : null;
  const currentActionId = actionIdentity(guidance.currentAction);
  const currentActionKind = guidance.currentAction?.kind ?? null;
  // The timer confirmation disappears several seconds after End rest. If
  // the owner opened another card during this rest, leave it in place.
  // A different timer or a new workout action still gets its normal reveal.
  const preserveManualCard = timer?.phase === "continued" &&
    manualRestChoice?.generationId === timer.generationId &&
    manualRestChoice.destinationId === currentActionId;
  const manuallyScrolledActionRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    const ownScroll = () => {
      manuallyScrolledActionRef.current = currentActionId;
      exerciseDisclosureGenerationRef.current += 1;
    };
    const ownKeyboardScroll = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isEditingWorkoutField() ||
          !["PageUp", "PageDown", "Home", "End"].includes(event.key)) return;
      ownScroll();
    };
    const resumeInputVisibility = (event: FocusEvent) => {
      if (!(event.target instanceof HTMLElement)) return;
      if (event.target.closest("#finish-workout")) {
        // Keyboard and assistive technology navigation also supersede any
        // still-pending frame that would refocus the set or restored timer.
        ownScroll();
      } else if (event.target.matches("input, textarea, select, [contenteditable='true']")) {
        manuallyScrolledActionRef.current = null;
      }
    };
    window.addEventListener("keydown", ownKeyboardScroll);
    document.addEventListener("focusin", resumeInputVisibility);
    window.addEventListener("touchmove", ownScroll, { passive: true });
    window.addEventListener("wheel", ownScroll, { passive: true });
    return () => {
      window.removeEventListener("keydown", ownKeyboardScroll);
      document.removeEventListener("focusin", resumeInputVisibility);
      window.removeEventListener("touchmove", ownScroll);
      window.removeEventListener("wheel", ownScroll);
    };
  }, [currentActionId]);
  const currentActionSequenceIdx = guidance.currentAction?.sequenceIdx ?? null;
  const currentActionSessionExerciseId =
    (currentStatusAction?.kind === "working_set" || currentStatusAction?.kind === "exercise_warmup")
      ? currentStatusAction.sessionExerciseId
      : guidance.currentAction?.kind === "rest"
        ? (currentStatusAction?.kind !== "rest"
            ? currentStatusAction?.sessionExerciseId
            : null) ??
          straightSetRestContinuation?.sessionExerciseId ??
          guidance.current?.sessionExerciseId ?? null
        : null;
  const currentActionTargetId = actionTargetId(guidance.currentAction);
  // Reconciliation may refresh occurrences after focus has already moved.
  // Keep the last pending URL update until its action or owner changes.
  useLayoutEffect(() => actionFragment.cancel, [
    actionFragment,
    props.ownerId,
    props.sessionId,
    currentActionId,
    currentActionTargetId,
    failedSetRecoverySignature,
    skipRecoveryExerciseId,
  ]);
  const restingWorkingSetTargetId =
    currentActionKind === "rest"
      ? actionTargetId(
          activeRestAction?.destination ??
            straightSetRestContinuation ??
            guidance.current,
        )
      : null;
  useEffect(() => {
    if (
      (currentActionKind !== "working_set" && currentActionKind !== "exercise_warmup") ||
      currentActionSessionExerciseId == null ||
      preserveManualCard ||
      skipRecoveryExerciseId != null
    ) {
      return;
    }
    if (extraRestExerciseId && window.location.hash === `#exercise-${extraRestExerciseId}`) return;
    const disclosureGeneration = exerciseDisclosureGenerationRef.current;
    const frame = window.requestAnimationFrame(() => {
      if (
        exerciseDisclosureGenerationRef.current !== disclosureGeneration
      ) return;
      setExpandedId(currentActionSessionExerciseId);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [
    extraRestExerciseId,
    currentActionKind,
    currentActionSessionExerciseId,
    preserveManualCard,
    skipRecoveryExerciseId,
  ]);
  useEffect(() => {
    if (
      currentActionKind !== "working_set" &&
      currentActionKind !== "rest"
    ) return;
    let firstFrame = 0;
    let secondFrame = 0;
    let viewportWidth = window.innerWidth;
    let actionLayoutChanged = false;
    const preserveFocusedActionVisibility = (event: Event) => {
      const widthChanged = window.innerWidth !== viewportWidth;
      viewportWidth = window.innerWidth;
      actionLayoutChanged ||= event.type === FONT_SIZE_EVENT || widthChanged;
      window.cancelAnimationFrame(firstFrame);
      window.cancelAnimationFrame(secondFrame);
      firstFrame = window.requestAnimationFrame(() => {
        secondFrame = window.requestAnimationFrame(() => {
          const preserveWholeAction = actionLayoutChanged;
          actionLayoutChanged = false;
          const target = document.getElementById(
            currentActionKind === "rest"
              ? restingWorkingSetTargetId ?? currentActionTargetId
              : currentActionTargetId,
          );
          const active = document.activeElement;
          if (manuallyScrolledActionRef.current === currentActionId) return;
          if (target == null || !(active instanceof HTMLElement)) return;
          const focusIsInAction = active === target || target.contains(active);
          const editingAction = focusIsInAction &&
            active.matches("input, textarea, select, [contenteditable='true']");
          // Text-size changes and rotation may preserve the whole focused action.
          // Ordinary viewport/keyboard resize must never follow residual dock focus.
          const resizedFocusedAction = preserveWholeAction &&
            (focusIsInAction ||
              active.closest('[aria-label="Workout status"]') != null);
          if (!editingAction && !resizedFocusedAction) return;
          revealWorkoutTarget(resizedFocusedAction ? target : active, "auto");
        });
      });
    };
    window.addEventListener("resize", preserveFocusedActionVisibility);
    window.addEventListener(
      FONT_SIZE_EVENT,
      preserveFocusedActionVisibility,
    );
    window.visualViewport?.addEventListener(
      "resize",
      preserveFocusedActionVisibility,
    );
    return () => {
      window.cancelAnimationFrame(firstFrame);
      window.cancelAnimationFrame(secondFrame);
      window.removeEventListener("resize", preserveFocusedActionVisibility);
      window.removeEventListener(
        FONT_SIZE_EVENT,
        preserveFocusedActionVisibility,
      );
      window.visualViewport?.removeEventListener(
        "resize",
        preserveFocusedActionVisibility,
      );
    };
  }, [
    currentActionId,
    currentActionKind,
    currentActionTargetId,
    restingWorkingSetTargetId,
  ]);
  useEffect(() => {
    if (currentActionKind !== "working_set" || !restTimerHydrated ||
        previousCurrentActionIdRef.current != null || window.location.hash ||
        rehearsalOpen || skipRecoveryExerciseId != null || failedSetRecoverySignature) return;
    const [navigation] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
    if (navigation?.type !== "reload" || new URL(navigation.name).pathname !== location.pathname) return;

    // A reload can move the first field above the sticky title after the
    // initial reveal. Correct that once, only while the entry owns focus.
    const controller = new AbortController();
    const { signal } = controller;
    const stop = () => controller.abort();
    const watchEntry = (event: FocusEvent) => {
      const entry = event.target;
      if (!(entry instanceof HTMLElement) || entry.id !== currentActionTargetId) return;
      const input = entry.querySelector(".active-set-measures-grid input");
      if (!input) return;
      const title = document.querySelector('[data-testid="active-workout-sticky-summary"]');
      const inset = title?.getBoundingClientRect().height ?? 0;
      const observer = new IntersectionObserver(([field]) => {
        if (signal.aborted || field.isIntersecting || field.boundingClientRect.bottom > inset) return;
        stop();
        if (document.activeElement === entry && !window.location.hash &&
            manuallyScrolledActionRef.current !== currentActionId &&
            input.getBoundingClientRect().bottom <= inset) {
          revealWorkoutTarget(entry, "auto");
        }
      }, { rootMargin: `-${inset}px 0px 0px` });
      signal.addEventListener("abort", () => observer.disconnect(), { once: true });
      entry.addEventListener("blur", stop, { signal });
      observer.observe(input);
    };
    document.addEventListener("focusin", watchEntry, { signal, once: true });
    for (const type of ["pointerdown", "touchstart", "wheel", "keydown", "pagehide", "hashchange"]) {
      window.addEventListener(type, stop, { signal, capture: true, passive: true });
    }
    return stop;
  }, [
    currentActionId,
    currentActionKind,
    currentActionTargetId,
    failedSetRecoverySignature,
    rehearsalOpen,
    restTimerHydrated,
    skipRecoveryExerciseId,
  ]);
  useEffect(() => {
    if (rehearsalOpen || manuallyScrolledActionRef.current === currentActionId) return;
    const disclosureGeneration = exerciseDisclosureGenerationRef.current;
    const previousActionId = previousCurrentActionIdRef.current;
    const previousActionSessionExerciseId =
      previousCurrentActionSessionExerciseIdRef.current;
    const linkedExerciseTarget = workoutHashTarget(window.location.hash);
    const explicitExerciseOwnsRestFocus =
      (currentActionKind === "rest" || extraRestExerciseId != null) &&
      linkedExerciseTarget?.startsWith("exercise-") &&
      lastConsumedWorkoutHashRef.current === linkedExerciseTarget;
    if (skipRecoveryExerciseId != null || preserveManualCard) {
      previousCurrentActionIdRef.current = currentActionId;
      previousCurrentActionKindRef.current = currentActionKind;
      previousCurrentActionSessionExerciseIdRef.current =
        currentActionSessionExerciseId;
      return;
    }
    // A deliberate exercise deep link (including failed-set recovery) owns
    // focus while an already-running timer hydrates. The timer remains visible
    // and accurate, but must not replace the recovery target with its own hash.
    if (explicitExerciseOwnsRestFocus) {
      previousCurrentActionIdRef.current = currentActionId;
      previousCurrentActionKindRef.current = currentActionKind;
      previousCurrentActionSessionExerciseIdRef.current =
        currentActionSessionExerciseId;
      return;
    }
    // A failed write is the user's next recovery decision. Do not let a
    // simultaneous action transition move focus away from its alert.
    if (failedSetRecoverySignature !== "") {
      previousCurrentActionIdRef.current = currentActionId;
      previousCurrentActionKindRef.current = currentActionKind;
      previousCurrentActionSessionExerciseIdRef.current =
        currentActionSessionExerciseId;
      return;
    }
    const reconcileStaleHash = staleWorkoutActionHashRef.current;
    const reconcileInitialCurrentAction =
      previousActionId == null &&
      currentActionSessionExerciseId != null &&
      lastConsumedWorkoutHashRef.current == null;
    // The rest timer determines both the current action and the height of
    // its dock. Measure the initial set only once that dock has mounted.
    if (reconcileInitialCurrentAction && currentActionKind === "working_set" && !restTimerHydrated) return;
    if (
      !reconcileStaleHash &&
      !reconcileInitialCurrentAction &&
      (previousActionId == null ||
        (previousActionId === currentActionId &&
          previousActionSessionExerciseId ===
            currentActionSessionExerciseId))
    ) {
      previousCurrentActionIdRef.current = currentActionId;
      previousCurrentActionKindRef.current = currentActionKind;
      previousCurrentActionSessionExerciseIdRef.current =
        currentActionSessionExerciseId;
      return;
    }
    staleWorkoutActionHashRef.current = false;

    const previousOccurrence = occurrences.find(
      (occurrence) => occurrence.id === previousActionId,
    );
    const restoredEarlierAction =
      previousOccurrence != null &&
      currentActionSequenceIdx != null &&
      currentActionSequenceIdx < previousOccurrence.sequenceIdx;
    // A locally recorded set with zero rest advances the form before
    // the server reply. With timed rest, the timer owns the transition
    // even if the next form appears briefly before the timer starts.
    const advancingWithoutRest =
      currentActionKind === "working_set" &&
      previousOccurrence?.kind === "working_set" &&
      previousOccurrence.plannedRestSec === 0 &&
      locallyRecordedOccurrenceIds.has(previousOccurrence.id);
    if (
      previousOccurrence?.outcome === "pending" &&
      !advancingWithoutRest &&
      !restoredEarlierAction &&
      currentActionKind !== "rest"
    ) return;
    // Do not consume a transition until the previous occurrence is locally
    // acknowledged and the scheduled reveal/focus has actually run. A queue
    // or RSC reconciliation render can otherwise cancel the frame after this
    // effect has claimed the handoff, leaving the next card open but unfocused.
    let focusFrame = 0;
    let scrollFrame = 0;
    const revealCurrentAction = () => {
      if (
        exerciseDisclosureGenerationRef.current !== disclosureGeneration
      ) return;
      if (!reconcileInitialCurrentAction) {
        actionFragment.follow(
          currentActionTargetId,
          () => runnerActiveRef.current && !pageUnloadingRef.current &&
            exerciseDisclosureGenerationRef.current === disclosureGeneration,
          () => { lastConsumedWorkoutHashRef.current = currentActionTargetId; },
        );
      }
      if (currentActionSessionExerciseId) {
        setExpandedId(currentActionSessionExerciseId);
      }
      focusFrame = window.requestAnimationFrame(() => {
        if (
          exerciseDisclosureGenerationRef.current !== disclosureGeneration
        ) return;
        const target = document.getElementById(currentActionTargetId);
        const revealTarget = restingWorkingSetTargetId == null
          ? target
          : document.getElementById(restingWorkingSetTargetId);
        if (revealTarget) {
          revealWorkoutTarget(
            revealTarget,
            // Initial equipment hydration can collapse content above this action.
            // An instant reveal lets browser scroll anchoring preserve its position.
            reconcileInitialCurrentAction || currentActionKind === "rest"
              ? "auto"
              : activeWorkoutScrollBehavior(),
          );
        }
        const warmupCompletionTarget =
          target != null &&
          (currentActionKind === "day_warmup" ||
            currentActionKind === "exercise_warmup")
            ? pendingWarmupButton(target)
            : null;
        const stableFocusTarget = target == null
          ? null
          : target.matches("[data-active-workout-focus-target]")
            ? target
            : target.querySelector<HTMLElement>(
                "[data-active-workout-focus-target]",
              );
        const focusTarget = target == null
          ? null
          : warmupCompletionTarget ??
            stableFocusTarget ??
            firstVisibleFocusable(target) ??
            (target.matches("[tabindex]") ? target : null);
        if (focusTarget instanceof HTMLElement) {
          // A delayed transition frame can arrive after the user starts
          // editing the revealed set. Consume the handoff without taking
          // focus (or the mobile keyboard) away from that input.
          const activeElement = document.activeElement;
          const editingCurrentAction =
            activeElement instanceof HTMLElement &&
            target?.contains(activeElement) &&
            activeElement.matches(
              "input, textarea, select, [contenteditable='true']",
            );
          if (!editingCurrentAction) {
            focusTarget.focus({ preventScroll: true });
          }
          previousCurrentActionIdRef.current = currentActionId;
          previousCurrentActionKindRef.current = currentActionKind;
          previousCurrentActionSessionExerciseIdRef.current =
            currentActionSessionExerciseId;
        }
      });
    };
    scrollFrame = window.requestAnimationFrame(revealCurrentAction);
    return () => {
      window.cancelAnimationFrame(scrollFrame);
      window.cancelAnimationFrame(focusFrame);
    };
  }, [
    actionFragment,
    rehearsalOpen,
    extraRestExerciseId,
    currentActionId,
    currentActionKind,
    currentActionSequenceIdx,
    currentActionSessionExerciseId,
    currentActionTargetId,
    failedSetRecoverySignature,
    locallyRecordedOccurrenceIds,
    occurrences,
    preserveManualCard,
    restTimerHydrated,
    restingWorkingSetTargetId,
    skipRecoveryExerciseId,
  ]);
  const groupContextByExerciseId = useMemo(
    () =>
      Object.fromEntries(
        guidance.groups.flatMap((group) =>
          group.members.map((member) => [
            member.sessionExerciseId,
            {
              name: group.name,
              memberOrder: member.order,
              memberCount: group.members.length,
            },
          ]),
        ),
      ),
    [guidance.groups],
  );
  const activeGroupMemberIds = useMemo(
    () => new Set(
      guidance.activeGroup?.members.map((member) => member.sessionExerciseId) ?? [],
    ),
    [guidance.activeGroup],
  );
  const firstActiveGroupMemberId =
    guidance.activeGroup?.members[0]?.sessionExerciseId ?? null;
  const activeGroupId = guidance.activeGroup?.groupId ?? null;
  const collapsedActiveGroupMemberIds = (() => {
    if (collapsedActiveGroupMemberState.groupId !== activeGroupId) {
      return new Set<string>();
    }
    const normalized = new Set(collapsedActiveGroupMemberState.ids);
    if (
      collapsedActiveGroupMemberState.currentActionSessionExerciseId !==
        currentActionSessionExerciseId &&
      currentActionSessionExerciseId != null
    ) {
      normalized.delete(currentActionSessionExerciseId);
    }
    return normalized;
  })();
  const safePlateConfigs = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(props.plateConfigs).filter(([sessionExerciseId]) => {
          const exercise = shownExercises.find(
            (candidate) => candidate.id === sessionExerciseId,
          );
          const setup = safeEquipmentSetups[sessionExerciseId];
          return exercise != null && setup != null &&
            sessionEquipmentSetupMatchesExercise(exercise, setup);
        }),
      ),
    [props.plateConfigs, safeEquipmentSetups, shownExercises],
  );

  const refreshRestTimer = useCallback(async () => {
    const now = Date.now();
    const result = await restoreAndPersistRestTimer(
      window.localStorage,
      { ownerId: props.ownerId, sessionId: props.sessionId },
      now,
    );
    setRestTimerInvalid(result.status === "invalid" || result.status === "foreign");
    setTimer(result.status === "restored" ? result.timer : null);
    setRestNow(now);
    setRestTimerHydrated(true);
  }, [
    props.ownerId,
    props.sessionId,
    setRestNow,
    setRestTimerHydrated,
    setTimer,
  ]);

  useEffect(() => {
    const initialRestore = window.setTimeout(
      () => void refreshRestTimer(),
      0,
    );
    const unsubscribe = subscribeToRestTimer(() => void refreshRestTimer());
    return () => {
      window.clearTimeout(initialRestore);
      unsubscribe();
    };
  }, [refreshRestTimer]);

  useEffect(() => {
    const wakeLock = (navigator as Navigator & {
      wakeLock?: { request: (type: "screen") => Promise<{
        released: boolean;
        release: () => Promise<void>;
        addEventListener: (type: "release", listener: () => void) => void;
        removeEventListener: (type: "release", listener: () => void) => void;
      }> };
    }).wakeLock;
    const controller = new ScreenWakeLockController(
      wakeLock?.request
        ? () => wakeLock.request("screen")
        : null,
      () => document.visibilityState === "visible",
    );
    controller.setActive(timer?.phase === "running");
    const reconcile = () => controller.reconcile();
    document.addEventListener("visibilitychange", reconcile);
    window.addEventListener("pageshow", reconcile);
    window.addEventListener("focus", reconcile);
    return () => {
      document.removeEventListener("visibilitychange", reconcile);
      window.removeEventListener("pageshow", reconcile);
      window.removeEventListener("focus", reconcile);
      void controller.dispose();
    };
  }, [timer?.generationId, timer?.phase]);

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      const preference = readRestAlertPreference(window.localStorage);
      if (!requestedRestCueChannels(preference).sound) {
        setRestSoundState("not_requested");
        return;
      }
      if (timer?.phase !== "running") return;
      const audioWindow = window as typeof window & {
        webkitAudioContext?: typeof AudioContext;
      };
      if (!(audioWindow.AudioContext ?? audioWindow.webkitAudioContext)) {
        setRestSoundState("unavailable");
      } else if (audioContextRef.current == null) {
        // A restored timer has no owner gesture with which to unlock Web Audio.
        // The next set gesture can safely create and prime a fresh context.
        setRestSoundState("blocked");
      }
    });
    return () => {
      cancelled = true;
    };
  }, [restAlertPreference, timer?.generationId, timer?.phase]);

  const advanceAfterExercise = useCallback(
    (exerciseId: string) => {
      const nextId = nextIncompleteExerciseId(shownExercises, exerciseId);
      setExpandedId(nextId);

      requestAnimationFrame(() => {
        const target = document.getElementById(
          nextId ? `exercise-${nextId}` : "finish-workout",
        );
        if (!target) return;
        revealWorkoutTarget(target, activeWorkoutScrollBehavior());
        (firstVisibleFocusable(target) ?? target).focus({ preventScroll: true });
      });
    },
    [shownExercises, setExpandedId]
  );

  useEffect(() => {
    const onStatus = (detail: WorkoutSetOutboxClientEvent) => {
      if (!detail || detail.sessionId !== props.sessionId) return;
      if (detail.type === "saving") {
        patchActiveWorkoutMeasurement(detail.clientKey, {
          outcome: detail.retrying ? "retried" : "delayed",
        });
        setRuntimeSaveStates((current) => ({
          ...current,
          [detail.clientKey]: detail.retrying ? "retrying" : "saving",
        }));
        return;
      }
      setRuntimeSaveStates((current) => {
        const next = { ...current };
        delete next[detail.clientKey];
        return next;
      });
      if (detail.type === "failed") {
        patchActiveWorkoutMeasurement(detail.clientKey, { outcome: "failed" });
        return;
      }
      if (detail.type === "discarded") {
        setExercises((current) =>
          current.map((exercise) => ({
            ...exercise,
            sets: exercise.sets.filter(
              (set) => set.clientKey !== detail.clientKey
            ),
          }))
        );
        return;
      }
      const saved: LoggedSet = {
        id: detail.setId,
        clientKey: detail.clientKey,
        setNo: detail.entry.setNo,
        ...queuedSetEquipment(detail.entry),
        weight: detail.entry.weight,
        weightUnit: detail.entry.weightUnit,
        reps: detail.entry.reps,
        distanceKm: detail.entry.distanceKm,
        durationSeconds: detail.entry.durationSeconds,
        metricType: detail.entry.metricType,
        rpe: detail.entry.rpe,
        rir: detail.entry.rir,
        techniqueIssue: detail.entry.techniqueIssue,
        limitationCause: detail.entry.limitationCause,
        pain: detail.entry.pain,
        note: detail.entry.note,
        correctionCount: 0,
        saveState: "saved",
      };
      markWorkoutInteraction(WORKOUT_INTERACTION_MARKS.setAcknowledged);
      setLatestSetAcknowledgement({
        sessionExerciseId: detail.entry.sessionExerciseId,
        exerciseName: detail.entry.exerciseName,
        metricType: detail.entry.metricType,
        set: saved,
      });
      setExercises((current) =>
        current.map((exercise) => {
          if (exercise.id !== detail.entry.sessionExerciseId) return exercise;
          const withoutClientCopy = exercise.sets.filter(
            (set) => set.clientKey !== detail.clientKey
          );
          return {
            ...exercise,
            sets: [...withoutClientCopy, saved].sort(
              (a, b) => a.setNo - b.setNo
            ),
          };
        })
      );
      setOccurrences((current) =>
        current.map((occurrence) =>
          occurrence.kind === "working_set" &&
          occurrence.id === detail.occurrenceId
            ? {
                ...occurrence,
                outcome: "completed",
                completedSetId: detail.setId,
                revision: detail.occurrenceRevision,
                resolvedAt: new Date().toISOString(),
              }
            : occurrence,
        ),
      );
      const measured = readActiveWorkoutMeasurements().find(
        (record) => record.clientKey === detail.clientKey
      );
      const acknowledgedAtISO = new Date().toISOString();
      patchActiveWorkoutMeasurement(detail.clientKey, {
        setId: detail.setId,
        acknowledgedAtISO,
        durationMs: measured
          ? Math.max(
              0,
              Date.parse(acknowledgedAtISO) - Date.parse(measured.readyAtISO)
            )
          : null,
        outcome: measured?.outcome === "retried" ? "retried" : "saved",
      });
    };
    return subscribeToWorkoutSetOutboxStatus(onStatus);
  }, [
    props.sessionId,
  ]);

  useEffect(() => {
    const onStatus = (detail: OccurrenceMutationOutboxClientEvent) => {
      if (!detail || detail.sessionId !== props.sessionId) return;
      if (detail.type === "saving") {
        setOccurrenceRuntimeSaveStates((current) => ({
          ...current,
          [detail.clientKey]: detail.retrying ? "retrying" : "saving",
        }));
        return;
      }
      setOccurrenceRuntimeSaveStates((current) => {
        const next = { ...current };
        delete next[detail.clientKey];
        return next;
      });
      if (detail.type === "failed") return;
      if (detail.type === "discarded") return;
      if (
        sessionOccurrenceEntries.some(
          (entry) =>
            entry.occurrenceId === detail.occurrence.id &&
            entry.clientKey !== detail.clientKey,
        )
      ) {
        return;
      }
      setOccurrences((current) =>
        current.map((occurrence) =>
          occurrence.id === detail.occurrence.id
            ? {
                ...occurrence,
                outcome:
                  detail.occurrence.state as SessionOccurrenceData["outcome"],
                outcomeReason: detail.occurrence.reason,
                outcomeNote: detail.occurrence.note,
                revision: detail.occurrence.revision,
                resolvedAt: detail.occurrence.resolvedAt,
              }
            : occurrence,
        ),
      );
      setAcknowledgedOccurrenceIds((current) =>
        current.includes(detail.occurrence.id)
          ? current
          : [...current, detail.occurrence.id],
      );
      void releaseWorkoutSetOrderBlockersForOccurrence(
        detail.occurrence.id,
      ).then((released) => {
        if (!released.ok) toast.error(released.reason);
      });
    };
    return subscribeToOccurrenceMutationOutboxStatus(onStatus);
  }, [props.sessionId, sessionOccurrenceEntries]);

  useEffect(() => {
    const onStatus = (detail: EquipmentSelectionOutboxEvent) => {
      if (!detail || detail.type !== "saved") return;
      if (!props.exercises.some(
        (exercise) => exercise.id === detail.sessionExerciseId,
      )) return;
      setOccurrences((current) =>
        mergeEquipmentSelectionOccurrenceStates(current, detail.occurrenceStates),
      );
      setEquipmentAcknowledgements((current) => {
        const id = detail.sessionExerciseId;
        const pending = pendingEquipmentComparison({
          sessionExerciseId: id,
          serverSnapshotId: props.equipmentSetups[id]?.currentSnapshotId ?? null,
          serverOccurrences: equipmentOccurrences,
          pending: current[id],
          received: detail,
        });
        if (pending === current[id]) return current;
        const next = { ...current };
        if (pending) next[id] = pending;
        else delete next[id];
        return next;
      });
    };
    return subscribeToEquipmentSelectionOutboxStatus(onStatus);
  }, [props.equipmentSetups, props.exercises, equipmentOccurrences]);

  useEffect(
    () => () => {
      const context = audioContextRef.current;
      cancelRestTonePatterns(context);
      if (context && context.state !== "closed") void context.close();
    },
    []
  );

  const totalPlanned = guidance.totals.planned;
  const totalPerformed = guidance.totals.performed;
  const plannedPerformed = guidance.totals.plannedPerformed;
  const extraPerformed = guidance.totals.extraPerformed;
  const workoutOnlyPerformed = guidance.totals.workoutOnlyPerformed;
  const pendingPlannedOccurrences = occurrences.filter(
    (occurrence) =>
      occurrence.origin === "planned" && occurrence.outcome === "pending",
  ).length;
  const finishEquipmentReasonAvailable = pendingPlannedOccurrences > 0 &&
    occurrences.filter((occurrence) => occurrence.outcome === "pending")
      .every((occurrence) => {
        const exerciseId = occurrence.sessionExerciseId;
        if (exerciseId == null || comparisonRefreshTargets[exerciseId]) return false;
        const decision = safeEquipmentSetups[exerciseId]?.decisionState;
        return (decision === "unavailable" || decision === "incompatible") &&
          !sessionEquipmentEntries.some(
            (entry) => entry.sessionExerciseId === exerciseId,
          );
      });
  const finishReasonReady = completionReason != null &&
    (completionReason !== "equipment_unavailable_incompatible" ||
      finishEquipmentReasonAvailable);
  const nonPerformedSummary = sessionNonPerformedOutcomeParts(
    guidance.totals,
  ).join(" · ");
  const warmupOccurrences = occurrences.filter(
    (occurrence) => occurrence.kind !== "working_set",
  );
  const dayWarmupOccurrences = warmupOccurrences.filter((item) =>
    item.kind === "day_warmup" || !shownExercises.some((exercise) => exercise.id === item.sessionExerciseId));
  const completedWarmups = guidance.warmups.completed;
  const groupRoundSummary = guidance.groups.flatMap((group) =>
    group.rounds.map((round) => ({
      key: `${group.groupId}:${round.round}`,
      groupName: group.name,
      round: round.round,
      planned: round.planned,
      completed: round.performed,
      skipped: round.skipped,
      pending: round.pending,
      abandoned: round.abandoned,
      legacyUnknown: round.legacyUnknown,
      completedWithoutResult: round.completedWithoutResult,
    })),
  );
  const exitQueues: WorkoutExitQueues = {
    unsyncedSetCount: sessionEntries.length,
    // Unreadable recorded-work copies have no trustworthy session identity.
    // That uncertainty is exactly why Finish must wait for explicit review;
    // completing first could abandon the occurrence that the copy belongs to.
    quarantinedSetCount: outbox.quarantined.length,
    setHasError: outbox.error != null,
    unsyncedOccurrenceCount: sessionOccurrenceEntries.length,
    occurrenceHasError: occurrenceOutbox.error != null,
    unsyncedEquipmentCount: sessionEquipmentEntries.length,
    quarantinedEquipmentCount: equipmentSelectionOutbox.quarantined.length,
    equipmentHasError: equipmentSelectionOutbox.error != null,
  };
  // Finishing is gated only by unresolved recorded work; a stuck equipment
  // setup ("awaiting information") is guidance and must never trap the workout.
  const unresolvedExerciseSkip =
    skipRecoveryExerciseId != null &&
    (
      skipConfirmationExerciseId != null ||
      skipRecoverySettlementPending ||
      skipConfirmationError?.exerciseId === skipRecoveryExerciseId ||
      !exercises.some(
        (exercise) =>
          exercise.id === skipRecoveryExerciseId &&
          exercise.modificationType === "skipped",
      )
    );
  const finishBlocked =
    unresolvedExerciseSkip ||
    !appendRecoveryHydrated ||
    appendRecoveryMarker != null ||
    !finishRecoveryHydrated ||
    recordedEnqueueCount > 0 ||
    finishBlockedByRecordedWork(exitQueues);
  const equipmentGuidancePending = equipmentSyncPending(exitQueues);
  const foreignDeviceCopiesPending =
    outbox.entries.some(
      (entry) =>
        entry.ownerId !== props.ownerId || entry.sessionId !== props.sessionId,
    ) ||
    occurrenceOutbox.entries.some(
      (entry) =>
        entry.ownerId !== props.ownerId || entry.sessionId !== props.sessionId,
    );
  const unreadableRecordedCopiesPending =
    outbox.quarantined.length > 0 ||
    outbox.error != null ||
    occurrenceOutbox.error != null;
  const timingNeedsReview = timing.reviewRequired || serverNeedsTimingReview;
  const excessNoteLength = finishNote.length - WORKOUT_FINISH_NOTE_LIMIT;
  const finishNoteTooLong = excessNoteLength > 0;
  const effectiveDurationChoice =
    timingNeedsReview && durationChoice === "wall_clock_no_stale_signal"
      ? null
      : durationChoice;
  const ownerReportedSeconds = validateOwnerReportedActiveMinutes(
    ownerReportedMinutes,
    timing.wallClockSeconds,
  ).seconds;
  const durationReviewReady =
    effectiveDurationChoice === "interruption_unknown" ||
    (effectiveDurationChoice === "wall_clock_no_stale_signal" &&
      !timingNeedsReview) ||
    (effectiveDurationChoice === "owner_reported" &&
      ownerReportedSeconds != null &&
      ownerReportedSeconds <= timing.wallClockSeconds);

  function getFinishBlocker() {
    if (finishing) return { message: "Saving workout…", target: null };
    if (unreadableFinish) return {
      message: "Repbook can’t read the previous finish details. Review the copy on this device.",
      target: "unreadable-finish",
    };
    if (finishNoteTooLong) return {
      message: `Shorten your note by ${excessNoteLength.toLocaleString("en-CA")} ${excessNoteLength === 1 ? "character" : "characters"} before saving.`,
      target: "finish-note",
    };
    if (finishConflictDetected) return {
      message: "Review the saved workout before retrying this finish request.",
      target: "finish-conflict-details",
    };
    if (finishBlocked) return {
      message: "Resolve pending or failed saves before finishing.",
      target: "finish-unsaved-details",
    };
    // A retained command may already have committed. Retry exactly once per
    // tap, even after the clock crossed the review threshold.
    if (finishRecoveryCommand) return null;
    if (!durationReviewReady) return {
      message: "Review active time before saving.",
      target: "active-workout-timing-review",
    };
    if (pendingPlannedOccurrences > 0 && !finishReasonReady) return {
      message: "Choose why you are finishing early before saving.",
      target: "completion-reason",
    };
    return null;
  }
  const finishBlocker = getFinishBlocker();
  const timingFirst = timingNeedsReview || finishRecoveryCommand != null;
  const finishReasonField = (
    <WorkoutFinishReason
      remaining={pendingPlannedOccurrences}
      reason={finishRecoveryCommand ? finishRecoveryCommand.completionReason ?? null : completionReason}
      retained={finishRecoveryCommand != null}
      saving={finishing}
      equipmentReasonAvailable={finishEquipmentReasonAvailable}
      onChange={(reason) => {
        setCompletionReason(reason);
        setFinishError(null);
      }}
    />
  );

  function plannedExerciseNameForOccurrence(
    occurrence: SessionOccurrenceData,
  ): string | null {
    if (!occurrence.sessionExerciseId) return null;
    const exercise = shownExercises.find(
      (candidate) => candidate.id === occurrence.sessionExerciseId,
    );
    if (!exercise) return null;
    return occurrence.plannedExerciseId != null &&
      occurrence.plannedExerciseId === exercise.substitutedForExerciseId
      ? exercise.plannedExerciseName ?? exercise.name
      : exercise.name;
  }

  function equipmentConfirmationBlocks(
    occurrence: SessionOccurrenceData,
  ): boolean {
    if (!occurrence.sessionExerciseId) return false;
    if (comparisonRefreshTargets[occurrence.sessionExerciseId]) return true;
    const setup = safeEquipmentSetups[occurrence.sessionExerciseId];
    const compatibleChoiceNotDurable =
      setup?.decisionState === "ready" &&
      setup.options.length > 0 &&
      (setup.currentSnapshotId == null || !setup.currentSelectionAvailable);
    const knownConflict = setup != null && setup.decisionState !== "ready";
    return knownConflict || compatibleChoiceNotDurable || sessionEquipmentEntries.some(
      (entry) => entry.sessionExerciseId === occurrence.sessionExerciseId,
    );
  }

  function patchExercise(id: string, patch: Partial<SessionExerciseData>) {
    setExercises((list) =>
      list.map((e) => (e.id === id ? { ...e, ...patch } : e))
    );
  }

  async function returnFromUnconfirmedSkip(exercise: SessionExerciseData) {
    const marker = readSkipRecovery(window.sessionStorage, skipRecoveryKey);
    const reason = marker?.exerciseId === exercise.id
      ? marker.reason
      : skipRecoveryReason(exercise.skipReason);
    setSkipConfirmationExerciseId(exercise.id);
    setSkipConfirmationError((current) =>
      current?.exerciseId === exercise.id ? null : current,
    );
    try {
      const result = await withDocumentActionDeadline(
        confirmExerciseUnskipped({
          sessionExerciseId: exercise.id,
          expectedHistoryRevision: effectiveHistoryRevision,
        }),
      );
      if (!runnerActiveRef.current) return;
      if (!result.ok) {
        failSkipRecovery(
          exercise.id,
          reason,
          `${result.message} Repbook has kept this exercise paused so you can try again safely.`,
        );
        router.refresh();
        return;
      }
      setHistoryRevision(result.historyRevision);
    } catch (error) {
      if (!runnerActiveRef.current) return;
      if (isDocumentActionTimeout(error)) {
        reportDocumentActionTimeout();
      }
      failSkipRecovery(
        exercise.id,
        reason,
        isDocumentActionTimeout(error)
          ? "The exercise change could not be confirmed. Reload to check before trying again."
          : "Repbook could not confirm the saved exercise state. The exercise remains paused so you can try again safely.",
      );
      return;
    }
    patchExercise(exercise.id, {
      modificationType: exercise.substitutedForExerciseId
        ? "substituted"
        : "as_planned",
      skipReason: null,
    });
    setOccurrences((current) => current.map((occurrence) =>
      occurrence.sessionExerciseId === exercise.id &&
      occurrence.outcome === "skipped" &&
      occurrence.outcomeReason?.startsWith("exercise:") &&
      !occurrence.outcomeReason.startsWith("exercise:substituted:")
        ? {
            ...occurrence,
            outcome: "pending",
            outcomeReason: null,
            revision: occurrence.revision + 1,
            resolvedAt: null,
          }
        : occurrence,
    ));
    clearSkipRecovery(exercise.id);
    router.refresh();
    window.requestAnimationFrame(revealCurrentWorkoutAction);
  }

  async function queueSet(
    exercise: SessionExerciseData,
    set: LoggedSet,
    restAfterSec: number | null | undefined = exercise.restSec,
    occurrence: SessionOccurrenceData | null = null,
  ) {
    const clientKey = set.clientKey;
    if (!clientKey) return false;
    const performed = buildPerformedSetMeasurement({
      metricType: set.metricType ?? resolveFutureSetWriterMetricType({
        metricType: exercise.metricType ?? "weight_reps",
        loadSemantics: exercise.loadSemantics,
      }),
      loadSemantics: exercise.loadSemantics,
      weight: set.weight,
      weightUnit: set.weightUnit,
      reps: set.reps,
      distanceKm: set.distanceKm ?? null,
      durationSeconds: set.durationSeconds ?? null,
    });
    if (!performed.ok) {
      toast.error(performed.message);
      return false;
    }
    const setup = safeEquipmentSetups[exercise.id];
    const pendingEquipmentSelection = latestEquipmentEntry.get(exercise.id);
    if ((comparisonRefreshTargets[exercise.id] && !pendingEquipmentSelection) ||
        equipmentSetChanged(occurrence, equipmentOccurrences)) {
      toast.error("The equipment changed. Check the updated setup before logging this set.");
      return false;
    }
    if (pendingEquipmentSelection && (
      !setup || equipmentLoadMeanings[exercise.id] === "legacy_unknown"
    )) {
      toast.error("Check the equipment selection before logging this set.");
      return false;
    }
    const decision = resolveSetLoggingEquipment({
      hasSetup: setup != null,
      hasAvailableSnapshot:
        setup?.currentSnapshotId != null && setup.currentSelectionAvailable,
      hasPendingSelection: pendingEquipmentSelection != null,
      optionCount: setup?.options.length ?? 0,
      decisionState: setup?.decisionState ?? "legacy_unknown",
      recordsLoad: performed.measurement.weight != null,
      effectiveLoadMeaning: equipmentLoadMeanings[exercise.id] ?? "legacy_unknown",
    });
    if (decision.status === "choose_setup") {
      toast.error("Choose the physical equipment setup before logging this set.");
      return false;
    }
    if (decision.status === "complete_equipment_setup") {
      toast.error("Complete the saved equipment setup before logging this set.");
      return false;
    }
    if (decision.status === "resolve_equipment_conflict") {
      toast.error("Replace or skip this exercise before logging a set with unavailable equipment.");
      return false;
    }
    if (decision.status === "await_setup_sync") {
      toast.error("Wait for the equipment selection to finish saving before logging this set.");
      return false;
    }
    if (decision.status === "await_meaning") {
      toast.error("This equipment setup does not yet define what the entered load means.");
      return false;
    }
    // Loaded work carries its resolved setup. Only genuinely legacy-unknown
    // meaning may record load without a snapshot; a known conflict never does.
    const useSnapshot =
      decision.status === "log_with_snapshot" &&
      performed.measurement.weight != null;
    const observedCompletedAtISO = new Date().toISOString();
    if (restAfterSec != null && restAfterSec > 0) primeRestCue();
    setRecordedEnqueueCount((count) => count + 1);
    try {
      const queued = await enqueueWorkoutSet({
        clientKey,
        ownerId: props.ownerId,
        sessionId: props.sessionId,
        sessionExerciseId: exercise.id,
        ...(occurrence
          ? {
              occurrenceId: occurrence.id,
              expectedOccurrenceRevision: occurrence.revision,
            }
          : {}),
        performedExerciseId: exercise.exerciseId,
        performedSemanticsVersion: 1,
        performedLoadType: exercise.loadType,
        performedLoadSemantics:
          exercise.loadSemantics as PerformedLoadSemantics,
        workoutName: props.templateName,
        exerciseName: exercise.name,
        setNo: set.setNo,
        ...performed.measurement,
        rpe: set.rpe,
        rir: set.rir ?? null,
        techniqueIssue: set.techniqueIssue ?? null,
        limitationCause: set.limitationCause ?? null,
        pain: set.pain ?? null,
        note: set.note,
        equipmentSnapshotId: useSnapshot
          ? setup?.currentSnapshotId ?? null
          : null,
        equipmentSelectionClientKey: useSnapshot
          ? pendingEquipmentSelection?.clientKey ?? null
          : null,
        restAfterSec,
        loadEntryMeaning: useSnapshot
          ? decision.loadEntryMeaning
          : "legacy_unknown",
        observedCompletedAtISO,
        createdAtISO: observedCompletedAtISO,
      });
      if (!queued.ok) {
        toast.error(queued.reason);
        return false;
      }
      markWorkoutInteraction(WORKOUT_INTERACTION_MARKS.setRetainedLocally);
      const retained = queued.entry ? { ...set, ...queuedSetEquipment(queued.entry) } : set;
      setExercises((current) =>
        current.map((candidate) =>
          candidate.id !== exercise.id ||
          candidate.sets.some((existing) => existing.clientKey === set.clientKey)
            ? candidate
            : { ...candidate, sets: [...candidate.sets, retained] },
        ),
      );
      // Rest-timer reconciliation has its own cross-tab lock and ordering
      // contract. Once the set is durably retained it must not delay the
      // athlete-facing advance, so reconcile it without extending this
      // interaction's awaited path.
      void (async () => {
        try {
          if (restAfterSec != null && restAfterSec > 0 && occurrence) {
            const optimisticTimer = createRestTimer({
              ownerId: props.ownerId,
              sessionId: props.sessionId,
              now: Date.parse(observedCompletedAtISO),
              seconds: restAfterSec,
              sourceSessionExerciseId: exercise.id,
              sourceOccurrenceId: occurrence.id,
              sourceClientKey: clientKey,
            });
            const restPersisted = optimisticTimer != null &&
              await withOutboxLock(async () => {
                const retainedEntries = getWorkoutSetOutboxSnapshot().entries;
                const retainedCommand = retainedEntries.find(
                  (entry) =>
                    entry.clientKey === clientKey &&
                    entry.ownerId === props.ownerId &&
                    entry.sessionId === props.sessionId,
                );
                if (!retainedCommand) {
                  // Another tab already acknowledged or discarded this command;
                  // its reconciled rest state is newer than this delayed write.
                  return true;
                }
                const receipt = getWorkoutRestIntentReceipt(
                  window.localStorage,
                  retainedCommand,
                );
                if (!receipt.ok) return false;
                const acknowledgedLaterClientKey =
                  receipt.receipt != null &&
                    workoutRestIntentReceiptSupersedesEntry(
                      receipt.receipt,
                      retainedCommand,
                    )
                    ? receipt.receipt.clientKey
                    : null;
                const laterIntentClientKeys = [
                  ...laterWorkoutSetRestIntentClientKeys(
                    retainedEntries,
                    retainedCommand,
                  ),
                  ...(acknowledgedLaterClientKey != null
                    ? [acknowledgedLaterClientKey]
                    : []),
                ];
                if (laterIntentClientKeys.length > 0) {
                  const cleared =
                    await clearRestTimerForSupersedingSourceClientKey(
                      window.localStorage,
                      { ownerId: props.ownerId, sessionId: props.sessionId },
                      clientKey,
                      laterIntentClientKeys,
                    );
                  return cleared !== "storage_error";
                }
                return writeRestTimer(window.localStorage, optimisticTimer);
              });
            if (!restPersisted) {
              toast.error(
                "Your set is kept on this device and will keep trying to save. The rest timer could not start; use another timer for this rest.",
              );
            }
          } else if (
            restAfterSec !== undefined &&
            (!restAfterSec || restAfterSec <= 0)
          ) {
            const cleared = await withOutboxLock(() => {
              const retainedEntries = getWorkoutSetOutboxSnapshot().entries;
              const retainedCommand = retainedEntries.find(
                (entry) =>
                  entry.clientKey === clientKey &&
                  entry.ownerId === props.ownerId &&
                  entry.sessionId === props.sessionId,
              );
              if (!retainedCommand) {
                // Reconciliation already owns the timer after this exact command
                // leaves the durable queue; do not let a delayed UI task replace it.
                return "stale" as const;
              }
              const receipt = getWorkoutRestIntentReceipt(
                window.localStorage,
                retainedCommand,
              );
              if (!receipt.ok) return "storage_error" as const;
              const acknowledgedLaterClientKey =
                receipt.receipt != null &&
                  workoutRestIntentReceiptSupersedesEntry(
                    receipt.receipt,
                    retainedCommand,
                  )
                  ? receipt.receipt.clientKey
                  : null;
              const laterIntentClientKeys = [
                ...laterWorkoutSetRestIntentClientKeys(
                  retainedEntries,
                  retainedCommand,
                ),
                ...(acknowledgedLaterClientKey != null
                  ? [acknowledgedLaterClientKey]
                  : []),
              ];
              return clearRestTimerForSupersedingSourceClientKey(
                window.localStorage,
                { ownerId: props.ownerId, sessionId: props.sessionId },
                clientKey,
                laterIntentClientKeys,
              );
            });
            if (cleared === "storage_error") {
              toast.error(
                "Your set will keep trying to save, but the previous rest timer could not be cleared.",
              );
            }
          }
        } catch {
          toast.error(
            "Your set will keep trying to save. The rest timer could not be confirmed; use another timer if needed.",
          );
        }
      })();
      return true;
    } finally {
      setRecordedEnqueueCount((count) => Math.max(0, count - 1));
    }
  }

  async function retrySet(clientKey: string) {
    const entry = sessionEntries.find((candidate) => candidate.clientKey === clientKey);
    if (!entry) {
      toast.error("This device copy changed. Reopen recovery and try again.");
      return;
    }
    const retried = await recoverDeviceSave({ kind: "set", entry }, "retry");
    if (!retried.ok) toast.error(retried.reason);
    else {
      window.setTimeout(
        () => window.dispatchEvent(new Event(WORKOUT_SET_OUTBOX_CHANGE_EVENT)),
        0
      );
    }
  }

  async function discardSet(clientKey: string) {
    const entry = sessionEntries.find((candidate) => candidate.clientKey === clientKey);
    if (!entry) {
      toast.error("This device copy changed. Reopen recovery and try again.");
      return;
    }
    const removed = await recoverDeviceSave({ kind: "set", entry }, "discard");
    if (!removed.ok) {
      toast.error(removed.reason);
      return;
    }
    setExercises((current) =>
      current.map((exercise) => ({
        ...exercise,
        sets: exercise.sets.filter((set) => set.clientKey !== clientKey),
      }))
    );
  }

  const transitionRestTimer = useCallback(async (
    expectedGenerationId: string,
    action: "end" | "continue",
  ) => {
    const result = await applyStoredRestTimerAction(
      window.localStorage,
      { ownerId: props.ownerId, sessionId: props.sessionId },
      expectedGenerationId,
      action,
      Date.now(),
    );
    if (result.status === "updated" || result.status === "unchanged") {
      setTimer(result.timer);
      setRestNow(Date.now());
    } else {
      await refreshRestTimer();
    }
  }, [
    props.ownerId,
    props.sessionId,
    refreshRestTimer,
    setRestNow,
    setTimer,
  ]);

  const clearMatchingRestTimer = useCallback(async (
    expectedGenerationId?: string,
  ) => {
    await clearRestTimerForIdentity(
      window.localStorage,
      { ownerId: props.ownerId, sessionId: props.sessionId },
      expectedGenerationId,
    );
    await refreshRestTimer();
  }, [props.ownerId, props.sessionId, refreshRestTimer]);

  const primeRestCue = useCallback(() => {
    cancelRestTonePatterns(audioContextRef.current);
    const preference = readRestAlertPreference(window.localStorage);
    if (!requestedRestCueChannels(preference).sound) {
      setRestSoundState("not_requested");
      return;
    }
    audioCueBlockedRef.current = false;
    try {
      const audioWindow = window as typeof window & {
        webkitAudioContext?: typeof AudioContext;
      };
      const AudioContextConstructor =
        audioWindow.AudioContext ?? audioWindow.webkitAudioContext;
      if (!AudioContextConstructor) {
        setRestSoundState("unavailable");
        return;
      }
      const context = prepareRestAudioContext(
        audioContextRef.current,
        AudioContextConstructor,
      );
      audioContextRef.current = context;
      if (context.state === "running") {
        setRestSoundState("requested");
      } else {
        void resumeRestAudioContext(context).then((running) => {
          if (audioContextRef.current !== context) return;
          audioCueBlockedRef.current = !running;
          setRestSoundState(running ? "requested" : "blocked");
        });
      }
    } catch {
      audioCueBlockedRef.current = true;
      setRestSoundState("blocked");
      // The persistent visual timer remains authoritative when audio is blocked.
    }
  }, []);

  function openCoach(
    sessionExerciseId: string | null,
    insight?: AthleteInsightCandidate,
  ) {
    setCoachExerciseId(sessionExerciseId);
    if (insight) {
      coachDraftSequenceRef.current += 1;
      setCoachDraft({
        id: `${insight.fingerprint}:${coachDraftSequenceRef.current}`,
        content: buildAthleteInsightCoachDraft(insight),
      });
    } else {
      setCoachDraft(null);
    }
    setCoachOpen(true);
  }

  const skipRest = useCallback(() => {
    cancelRestTonePatterns(audioContextRef.current);
    if (!timer) return;
    void transitionRestTimer(timer.generationId, "end");
  }, [timer, transitionRestTimer]);

  const restGenerationId = timer?.generationId;
  const continueRest = useCallback(() => {
    if (!restGenerationId) return;
    void transitionRestTimer(restGenerationId, "continue");
  }, [restGenerationId, transitionRestTimer]);

  const requestRestCue = useCallback((
    milestone: RestCueMilestone,
    preference: RestAlertPreference,
  ) => {
    const channels = requestedRestCueChannels(preference);
    let soundRequested = false;
    let vibrationRequested = false;

    if (channels.sound) {
      const audioWindow = window as typeof window & {
        webkitAudioContext?: typeof AudioContext;
      };
      const audioSupported = Boolean(
        audioWindow.AudioContext ?? audioWindow.webkitAudioContext,
      );
      const context = audioContextRef.current;
      if (context?.state === "running" && !audioCueBlockedRef.current) {
        try {
          if (milestone === "complete") {
            playRestTonePattern(context, REST_COMPLETION_TONE_PATTERN);
          } else {
            playRestTonePattern(
              context,
              milestone === "10"
                ? REST_COUNTDOWN_TICK_PATTERN
                : [
                    {
                      delaySec: 0,
                      frequencyHz: 660,
                      durationSec: 0.18,
                      peakGain: 0.24,
                      wave: "square",
                    },
                  ],
            );
          }
          soundRequested = true;
          audioCueBlockedRef.current = false;
          setRestSoundState("requested");
        } catch {
          soundRequested = false;
          setRestSoundState("blocked");
        }
      } else if (context == null) {
        setRestSoundState(restSoundChannelState({
          requested: true,
          audioSupported,
          contextState: null,
        }));
      } else {
        setRestSoundState("blocked");
      }
    }

    if (channels.vibration) {
      try {
        vibrationRequested = typeof navigator.vibrate === "function" &&
          navigator.vibrate(
            milestone === "complete" ? [180, 80, 180] : [100],
          );
      } catch {
        vibrationRequested = false;
      }
    }

    return restCueOutcome({
      preference,
      soundRequested,
      vibrationRequested,
      soundBlocked:
        channels.sound &&
        (audioCueBlockedRef.current || (Boolean(
          (window as typeof window & {
            webkitAudioContext?: typeof AudioContext;
          }).AudioContext ??
          (window as typeof window & {
            webkitAudioContext?: typeof AudioContext;
          }).webkitAudioContext,
        ) && !soundRequested) ||
          (audioContextRef.current != null &&
            audioContextRef.current.state !== "running" &&
            audioContextRef.current.state !== "closed")),
    });
  }, []);

  const ensureRestAudio = useCallback(async (
    preference: RestAlertPreference,
    { verifyProgress = false } = {},
  ) => {
    if (!requestedRestCueChannels(preference).sound) return;
    const context = audioContextRef.current;
    // The restored timer and request path distinguish missing support from
    // a supported device that still needs a user gesture.
    if (!context) return;
    const running = await ensureRestAudioProgress(context, { verifyProgress });
    if (audioContextRef.current !== context) return;
    audioCueBlockedRef.current = !running;
    setRestSoundState(running ? "requested" : "blocked");
  }, []);

  useEffect(() => {
    const resumeAudio = () => {
      if (document.visibilityState === "visible") {
        void ensureRestAudio(readRestAlertPreference(window.localStorage), { verifyProgress: true });
      } else {
        cancelRestTonePatterns(audioContextRef.current);
      }
    };
    return subscribeToRestVisibility(resumeAudio);
  }, [ensureRestAudio]);

  useEffect(() => {
    if (
      !timer ||
      timer.phase !== "ready" ||
      timer.completionContext !== "while_away" ||
      timer.completionCueOutcome?.completion !== "missed_while_away" ||
      !pageVisible
    ) {
      return;
    }
    const preference = readRestAlertPreference(window.localStorage);
    let disposed = false;
    const canDeliver = () => !disposed && document.visibilityState === "visible";
    void (async () => {
      await ensureRestAudio(preference, { verifyProgress: true });
      if (!canDeliver()) return;
      const result = await deliverMissedRestCompletionCue(
        window.localStorage,
        { ownerId: props.ownerId, sessionId: props.sessionId },
        timer.generationId,
        () => requestRestCue("complete", preference),
        canDeliver,
      );
      if (result.timer && canDeliver()) setTimer(result.timer);
    })();
    return () => { disposed = true; };
  }, [
    ensureRestAudio,
    pageVisible,
    props.ownerId,
    props.sessionId,
    requestRestCue,
    timer,
  ]);

  useEffect(() => {
    if (!timer || timer.phase !== "running") {
      previousRestRemainingRef.current = null;
      return;
    }

    let disposed = false;
    let tickInFlight = false;
    restWasVisibleRef.current = document.visibilityState === "visible";

    const tick = async (
      foreground = document.visibilityState === "visible",
    ) => {
      if (disposed || tickInFlight) return;
      tickInFlight = true;
      let now = Date.now();
      let currentRemainingSec = remainingRestSeconds(timer, now);
      const previousRemainingSec = previousRestRemainingRef.current ??
        Math.max(currentRemainingSec, timer.totalSec);
      const preference = readRestAlertPreference(window.localStorage);
      const plan = planRestCueTransition({
        previousRemainingSec,
        currentRemainingSec,
        attemptedMilestones: timer.attemptedMilestones,
        preference,
        foreground,
      });
      const countdownCueKey = restCountdownCueKey({
        generationId: timer.generationId,
        remainingSec: currentRemainingSec,
        previousCueKey: lastRestCountdownCueRef.current,
        preference,
        foreground,
        tenSecondMilestoneDue: plan.milestonesToAttempt.includes("10"),
      });
      try {
        if (foreground) {
          await ensureRestAudio(preference, { verifyProgress: currentRemainingSec === 0 });
          if (disposed) return;
          if (document.visibilityState !== "visible") {
            await refreshRestTimer();
            return;
          }
        }
        const sampledRemainingSec = currentRemainingSec;
        now = Date.now();
        currentRemainingSec = remainingRestSeconds(timer, now);
        if (countdownCueKey != null && sampledRemainingSec === currentRemainingSec) {
          const context = audioContextRef.current;
          if (context?.state === "running" && !audioCueBlockedRef.current) {
            try {
              playRestTonePattern(context, REST_COUNTDOWN_TICK_PATTERN);
              lastRestCountdownCueRef.current = countdownCueKey;
              audioCueBlockedRef.current = false;
            } catch {
              // The visual countdown remains authoritative if audio fails.
            }
          }
        }
        if (currentRemainingSec === 0) {
          if (!foreground) {
            await refreshRestTimer();
          } else {
            const fallback = restCueOutcome({
              preference,
              soundRequested: false,
              vibrationRequested: false,
            });
            const result = await completeForegroundRestTimer(
              window.localStorage,
              { ownerId: props.ownerId, sessionId: props.sessionId },
              timer.generationId,
              now,
              fallback,
              () => requestRestCue("complete", preference),
              () => !disposed && document.visibilityState === "visible",
            );
            if (disposed) return;
            if (result.status === "completed") {
              setTimer(result.timer);
            } else {
              await refreshRestTimer();
            }
          }
        } else if (plan.consumedMilestones.length > 0) {
          const claimed = await claimRestCueMilestones(
            window.localStorage,
            { ownerId: props.ownerId, sessionId: props.sessionId },
            timer.generationId,
            plan.consumedMilestones,
          );
          if (claimed.status === "updated" && claimed.timer) {
            setTimer(claimed.timer);
            for (const milestone of claimed.claimedMilestones) {
              if (plan.milestonesToAttempt.includes(milestone)) {
                requestRestCue(milestone, preference);
              }
            }
          } else if (claimed.status !== "unchanged") {
            await refreshRestTimer();
          }
        }
      } finally {
        previousRestRemainingRef.current = currentRemainingSec;
        setRestNow((current) =>
          Math.floor(current / 1000) === Math.floor(now / 1000)
            ? current
            : now,
        );
        tickInFlight = false;
      }
    };

    const onVisibilityChange = () => {
      const visible = document.visibilityState === "visible";
      const returnedFromBackground = visible && !restWasVisibleRef.current;
      restWasVisibleRef.current = visible;
      void tick(returnedFromBackground ? false : visible);
    };
    const onPageShow = (event: PageTransitionEvent) => {
      void tick(event.persisted ? false : document.visibilityState === "visible");
    };
    const onFocus = () => void tick(document.visibilityState === "visible");
    const interval = window.setInterval(() => void tick(), 250);
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("focus", onFocus);
    void tick();
    return () => {
      disposed = true;
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("focus", onFocus);
    };
  }, [
    ensureRestAudio,
    props.ownerId,
    props.sessionId,
    refreshRestTimer,
    requestRestCue,
    timer,
  ]);

  async function handleFinish() {
    if (finishing || finishNoteTooLong || unreadableFinish || finishConflictDetected) return;
    if (finishBlocked) {
      toast.error(
        skipConfirmationExerciseId != null
          ? "Wait while Repbook confirms the exercise skip before finishing."
          : skipRecoveryExerciseId != null
            ? "Resolve the exercise skip before finishing."
            : appendRecoveryMarker != null
              ? "Reload or wait while Repbook confirms the extra set before finishing."
          : "Retry save or discard the current workout's device copies below before finishing.",
      );
      return;
    }
    if (deploymentRecoveryRequired()) {
      setFinishError(
        "Reload to retry saving the workout.",
      );
      return;
    }
    if (
      finishRecoveryCommand == null &&
      (!durationReviewReady || effectiveDurationChoice == null)
    ) {
      setFinishError(
        timing.reviewRequired
          ? "Choose a defensible active time or explicitly keep it unknown."
          : "Review the workout timing before saving.",
      );
      return;
    }
    if (
      finishRecoveryCommand == null &&
      pendingPlannedOccurrences > 0 &&
      !finishReasonReady
    ) {
      setFinishError(
        "Choose why the remaining planned work was not completed. Repbook will preserve that reason without inferring it from elapsed time.",
      );
      return;
    }
    const command: FinishRecoveryCommand = finishRecoveryCommand ?? {
      version: 2,
      sessionId: props.sessionId,
      ...(finishNote ? { note: finishNote } : {}),
      ...(fatigue == null ? {} : { fatigue }),
      ...(pendingPlannedOccurrences > 0 && completionReason != null
        ? { completionReason }
        : {}),
      durationDecision:
        effectiveDurationChoice === "owner_reported"
          ? {
              basis: "owner_reported",
              activeDurationSeconds: ownerReportedSeconds!,
            }
          : { basis: effectiveDurationChoice! },
    };
    const stillCurrent = captureDeviceSession();
    setFinishing(true);
    setFinishError(null);
    try {
      const completion = await withOutboxLock(() =>
        withOccurrenceMutationOutboxLock(async () => {
          if (!stillCurrent()) return { blocked: true as const, result: null };
          const latestSetQueue = getWorkoutSetOutboxSnapshot();
          const latestOccurrenceQueue = getOccurrenceMutationOutboxSnapshot();
          const freshExitQueues: WorkoutExitQueues = {
            ...exitQueues,
            unsyncedSetCount: latestSetQueue.entries.filter(
              (entry) =>
                entry.ownerId === props.ownerId &&
                entry.sessionId === props.sessionId,
            ).length,
            quarantinedSetCount: latestSetQueue.quarantined.length,
            setHasError: latestSetQueue.error != null,
            unsyncedOccurrenceCount: latestOccurrenceQueue.entries.filter(
              (entry) =>
                entry.ownerId === props.ownerId &&
                entry.sessionId === props.sessionId,
            ).length,
            occurrenceHasError: latestOccurrenceQueue.error != null,
          };
          if (finishBlockedByRecordedWork(freshExitQueues)) {
            return { blocked: true as const, result: null };
          }
          const next = finishRecoveryCommand && finishRaw.current != null
            ? finishRaw.current
            : JSON.stringify(command);
          if (
            !writeFinishRecovery(
              window.localStorage,
              finishRecoveryKey,
              finishRaw.current,
              next,
            )
          ) {
            throw new Error("finish_recovery_storage_unavailable");
          }
          finishRaw.current = next;
          setFinishRecoveryCommand(command);
          if (legacyFinishRaw.current != null) {
            writeFinishRecovery(window.localStorage, legacyFinishRecoveryKey, legacyFinishRaw.current, null);
            legacyFinishRaw.current = null;
          }
          await clearMatchingRestTimer();
          if (!stillCurrent()) return { blocked: true as const, result: null };
          const { version: _recoveryVersion, ...completionInput } = command;
          void _recoveryVersion;
          const result = await withDocumentActionDeadline(
            completeSession(completionInput),
          );
          // Keep the original on network failure or conflict. Only a definitive
          // rejection can unlock edits. Keep timing reviews across a reload.
          if (stillCurrent() && result?.ok === false && result.code !== "finish_payload_conflict") {
            const needsTiming = result.code === "duration_review_required" ||
              result.code === "invalid_duration_review";
            const reviewed = needsTiming
              ? JSON.stringify({ ...command, timingReviewRequired: true })
              : null;
            if (writeFinishRecovery(window.localStorage, finishRecoveryKey, next, reviewed)) {
              finishRaw.current = reviewed;
            }
            if (needsTiming) {
              setServerNeedsTimingReview(true);
              setDurationChoice(null);
            }
            setFinishRecoveryCommand(null);
          }
          return { blocked: false as const, result };
        }),
      );
      if (!stillCurrent()) return;
      if (completion.blocked) {
        setFinishError(
          "A recorded workout change entered the device queue. Review it before finishing.",
        );
        setFinishing(false);
        return;
      }
      const result = completion.result;
      if (result?.ok === false) {
        setFinishConflictDetected(result.code === "finish_payload_conflict");
        setFinishError(result.message);
        if (result.code === "equipment_reason_unverified") {
          setCompletionReason(null);
          router.refresh();
        }
        setFinishing(false);
      }
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === "finish_recovery_storage_unavailable"
      ) {
        setFinishError(
          "Repbook could not keep these finish details. Nothing was sent. Check other tabs and device storage before you reload.",
        );
        setFinishing(false);
        return;
      }
      if (isDocumentActionTimeout(error)) {
        reportDocumentActionTimeout();
        setFinishError(
          "The workout finish could not be confirmed. Your details are kept. Reload to retry.",
        );
        setFinishing(false);
        return;
      }
      if (reportDeploymentMismatch(error)) {
        setFinishError(
          "Repbook was updated. Your finish details are kept on this device. Reload, then finish again.",
        );
        setFinishing(false);
        return;
      }
      setFinishError(
        "The workout finish could not be confirmed. Your details are kept. Try Save workout again or reload.",
      );
      setFinishing(false);
    }
  }

  async function applyOccurrenceMutation(
    occurrence: SessionOccurrenceData,
    operation: OccurrenceMutationOperation,
    input: {
      reason?: string | null;
      reasonCode?: IncompleteSessionReason | null;
      note?: string | null;
    } = {},
  ) {
    if (equipmentConfirmationBlocks(occurrence)) {
      toast.error("Wait for this exercise's equipment setup to be confirmed first.");
      return false;
    }
    const reason = input.reason?.trim() || null;
    const reasonCode = input.reasonCode ?? null;
    const note = input.note?.trim() || null;
    const existing = sessionOccurrenceEntries.find(
      (entry) => entry.occurrenceId === occurrence.id,
    );
    if (
      existing &&
      existing.expectedRevision === occurrence.revision &&
      existing.operation === operation &&
      existing.reason === reason &&
      (existing.reasonCode ?? null) === reasonCode &&
      existing.note === note
    ) {
      toast.info("This workout-item change is already saving.");
      return true;
    }
    if (existing || occurrenceEnqueueInFlightRef.current.has(occurrence.id)) {
      toast.error("Resolve the current workout-item change before making another.");
      return false;
    }
    occurrenceEnqueueInFlightRef.current.add(occurrence.id);
    setRecordedEnqueueCount((count) => count + 1);
    setAcknowledgedOccurrenceIds((current) =>
      current.filter((id) => id !== occurrence.id),
    );
    try {
      let clientKey: string;
      try {
        clientKey = createClientUuid();
      } catch {
        toast.error(
          "This browser could not create a secure workout-item identity. Nothing was saved.",
        );
        return false;
      }
      const queued = await enqueueOccurrenceMutation({
        occurrenceId: occurrence.id,
        clientKey,
        ownerId: props.ownerId,
        sessionId: props.sessionId,
        label:
          occurrence.label ??
          (occurrence.kind === "working_set" ? "Working set" : "Warm-up item"),
        expectedRevision: occurrence.revision,
        operation,
        reason,
        reasonCode,
        note,
        createdAtISO: new Date().toISOString(),
      });
      if (!queued.ok) {
        toast.error(queued.reason);
        return false;
      }
      return true;
    } finally {
      occurrenceEnqueueInFlightRef.current.delete(occurrence.id);
      setRecordedEnqueueCount((count) => Math.max(0, count - 1));
    }
  }

  function retryOccurrenceEntry(
    entry: (typeof sessionOccurrenceEntries)[number],
  ) {
    void recoverDeviceSave({ kind: "occurrence", entry }, "retry").then((retried) => {
      if (!retried.ok) toast.error(retried.reason);
    });
  }

  function discardOccurrenceEntry(
    entry: (typeof sessionOccurrenceEntries)[number],
  ) {
    void recoverDeviceSave({ kind: "occurrence", entry }, "discard").then((removed) => {
      if (!removed.ok) {
        toast.error(removed.reason);
        return;
      }
      setAcknowledgedOccurrenceIds((current) =>
        current.filter((id) => id !== entry.occurrenceId),
      );
    });
  }

  const appendInFlightRef = useRef(false);
  const handleAppendSet = useCallback(async (
    sessionExerciseId: string,
    occurrenceId: string,
    expectedSetNo: number,
  ) => {
    if (appendInFlightRef.current) return null;
    const tappedAt = Date.now();
    const retained = readAppendSetRecovery(
      window.localStorage,
      appendRecoveryKey,
    );
    if (retained != null && deploymentRecoveryRequired()) {
      setAppendRecoveryMarker(retained);
      toast.error("Reload to retry adding the set.");
      return null;
    }
    if (
      retained != null &&
      (retained.sessionExerciseId !== sessionExerciseId ||
        retained.expectedSetNo !== expectedSetNo)
    ) {
      setAppendRecoveryMarker(retained);
      toast.error(
        "Another extra set still needs confirmation. Reload to retry that exact set safely.",
      );
      return null;
    }
    const command: AppendSetRecoveryMarker = retained ?? {
      sessionExerciseId,
      occurrenceId,
      expectedSetNo,
    };
    if (
      retained == null &&
      !writeAppendSetRecovery(
        window.localStorage,
        appendRecoveryKey,
        command,
      )
    ) {
      toast.error(
        "This browser could not retain the extra-set request. Nothing was sent.",
      );
      return null;
    }
    setAppendRecoveryMarker(command);
    appendInFlightRef.current = true;
    try {
      // This is a deliberate device rest action, not a performed set. Its
      // generation is the retained append identity; replay never restarts it.
      if (retained == null) {
        // The user's extra-set editor owns focus while its rest begins.
        exerciseDisclosureGenerationRef.current += 1;
        const focusTarget = `exercise-${sessionExerciseId}`;
        actionFragment.cancel();
        lastConsumedWorkoutHashRef.current = focusTarget;
        window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.search}#${focusTarget}`);
        setExpandedId(sessionExerciseId);
        const preceding = occurrences.find((candidate) =>
          candidate.sessionExerciseId === sessionExerciseId &&
          candidate.kind === "working_set" &&
          candidate.kindOrdinal === expectedSetNo - 2,
        );
        const exercise = exercises.find((candidate) => candidate.id === sessionExerciseId);
        const seconds = preceding?.plannedRestSec ?? exercise?.restSec ?? 0;
        if (preceding?.outcome === "completed" && seconds > 0) {
          primeRestCue();
          const extraRest = createRestTimer({
            ownerId: props.ownerId, sessionId: props.sessionId,
            generationId: command.occurrenceId, now: tappedAt, seconds,
          });
          const stored = extraRest != null && await withOutboxLock(async () => {
            const receipt = recordWorkoutRestIntentReceipt(window.localStorage, {
              ownerId: props.ownerId, sessionId: props.sessionId,
              clientKey: command.occurrenceId,
              createdAtISO: new Date(tappedAt).toISOString(), restAfterSec: seconds,
            });
            return receipt.ok && (receipt.receipt.clientKey !== command.occurrenceId ||
              await writeRestTimer(window.localStorage, extraRest));
          });
          if (!stored) toast.error("The extra set will be requested, but its rest timer could not be stored on this device.");
          await refreshRestTimer();
        }
      }
      const result = await withDocumentActionDeadline(
        appendWorkoutSet(command),
      );
      if (!result.ok) {
        await clearRestTimerForIdentity(window.localStorage,
          { ownerId: props.ownerId, sessionId: props.sessionId }, command.occurrenceId);
        await refreshRestTimer();
        removeAppendSetRecovery(
          window.localStorage,
          appendRecoveryKey,
          command.occurrenceId,
        );
        setAppendRecoveryMarker(null);
        toast.error(result.message);
        return null;
      }
      const appended: SessionOccurrenceData = {
        id: result.occurrence.id,
        sessionExerciseId: result.occurrence.sessionExerciseId,
        kind: "working_set",
        origin: "ad_hoc",
        sequenceIdx: result.occurrence.sequenceIdx,
        kindOrdinal: result.occurrence.kindOrdinal,
        label: null,
        plannedExerciseId: result.occurrence.plannedExerciseId,
        plannedNote: result.occurrence.plannedNote,
        plannedRepsMin: result.occurrence.plannedRepsMin,
        plannedRepsMax: result.occurrence.plannedRepsMax,
        plannedLoad: result.occurrence.plannedLoad,
        plannedLoadUnit: result.occurrence.plannedLoadUnit,
        plannedLoadPercent: result.occurrence.plannedLoadPercent,
        plannedLoadText: result.occurrence.plannedLoadText,
        plannedRestSec: result.occurrence.plannedRestSec,
        groupSnapshotId: null,
        groupRound: null,
        groupMemberOrderIdx: null,
        outcome: "pending",
        outcomeReason: null,
        outcomeNote: null,
        revision: 0,
        resolvedAt: null,
        completedSetId: null,
      };
      setOccurrences((current) =>
        current.some((occurrence) => occurrence.id === appended.id)
          ? current
          : [...current, appended].sort(
              (left, right) => left.sequenceIdx - right.sequenceIdx,
            ),
      );
      removeAppendSetRecovery(
        window.localStorage,
        appendRecoveryKey,
        command.occurrenceId,
      );
      setAppendRecoveryMarker(null);
      return appended;
    } catch (error) {
      if (isDocumentActionTimeout(error)) {
        reportDocumentActionTimeout();
        toast.error(
          "Repbook did not confirm the extra set in time. Reload to retry the exact request safely.",
        );
      } else {
        toast.error(
          "Repbook could not confirm the extra set. Try Add extra set again to replay the exact request, or reload.",
        );
      }
      return null;
    } finally {
      appendInFlightRef.current = false;
    }
  }, [actionFragment, appendRecoveryKey, exercises, occurrences, primeRestCue, props.ownerId, props.sessionId, refreshRestTimer]);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const retained = readAppendSetRecovery(
        window.localStorage,
        appendRecoveryKey,
      );
      setAppendRecoveryHydrated(true);
      if (retained == null) return;
      setAppendRecoveryMarker(retained);
      if (
        occurrences.some(
          (occurrence) => occurrence.id === retained.occurrenceId,
        )
      ) {
        removeAppendSetRecovery(
          window.localStorage,
          appendRecoveryKey,
          retained.occurrenceId,
        );
        setAppendRecoveryMarker(null);
        return;
      }
      if (
        !exercises.some(
          (exercise) => exercise.id === retained.sessionExerciseId,
        )
      ) {
        removeAppendSetRecovery(
          window.localStorage,
          appendRecoveryKey,
          retained.occurrenceId,
        );
        setAppendRecoveryMarker(null);
        return;
      }
      void handleAppendSet(
        retained.sessionExerciseId,
        retained.occurrenceId,
        retained.expectedSetNo,
      );
    });
    return () => window.cancelAnimationFrame(frame);
  }, [appendRecoveryKey, exercises, handleAppendSet, occurrences]);

  const restRemainingSec = timer?.phase === "running"
    ? remainingRestSeconds(timer, restNow)
    : null;
  const currentOccurrence = guidance.current
    ? occurrences.find(
        (occurrence) => occurrence.id === guidance.current?.occurrenceId,
      ) ?? null
    : null;
  const currentActionOccurrenceId = actionOccurrenceId(currentStatusAction);
  const currentActionOccurrence = currentActionOccurrenceId
    ? occurrences.find(
        (occurrence) => occurrence.id === currentActionOccurrenceId,
      ) ?? null
    : null;
  const currentActionExercise = currentActionOccurrence?.sessionExerciseId
    ? shownExercises.find(
        (exercise) =>
          exercise.id === currentActionOccurrence.sessionExerciseId &&
          exercise.modificationType !== "skipped",
      ) ?? null
    : null;
  const retainedFailuresForCurrentExercise = currentActionExercise == null
    ? []
    : failedSetEntries.filter(
        (entry) => entry.sessionExerciseId === currentActionExercise.id,
      );
  function revealExerciseCard(exerciseId: string) {
    setExpandedId(exerciseId);
    if (!activeGroupMemberIds.has(exerciseId)) return;
    setCollapsedActiveGroupMemberState((current) => {
      const ids = current.groupId === activeGroupId
        ? new Set(current.ids)
        : new Set<string>();
      if (
        current.currentActionSessionExerciseId !==
          currentActionSessionExerciseId &&
        currentActionSessionExerciseId != null
      ) {
        ids.delete(currentActionSessionExerciseId);
      }
      ids.delete(exerciseId);
      return {
        groupId: activeGroupId,
        currentActionSessionExerciseId,
        ids,
      };
    });
  }

  function revealCurrentWorkoutAction() {
    const currentAction = currentStatusAction;
    if (!currentAction) return;
    const targetId = actionTargetId(currentAction);
    const occurrenceAction = currentAction.kind === "rest"
      ? currentAction.source
      : currentAction;
    if (occurrenceAction?.sessionExerciseId) {
      revealExerciseCard(occurrenceAction.sessionExerciseId);
    }
    setFinishOpen(false);
    actionFragment.cancel();
    lastConsumedWorkoutHashRef.current = targetId;
    staleWorkoutActionHashRef.current = false;
    window.history.replaceState(
      window.history.state,
      "",
      `${window.location.pathname}${window.location.search}#${targetId}`,
    );
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const target = document.getElementById(targetId);
        if (!target) return;
        revealWorkoutTarget(target, activeWorkoutScrollBehavior());
        const activeElement = document.activeElement;
        const currentCard = target.closest(
          '[data-testid="current-exercise-card"]',
        );
        if (
          activeElement instanceof HTMLElement &&
          currentCard instanceof HTMLElement &&
          currentCard.contains(activeElement)
        ) {
          return;
        }
        const stableFocusTarget = target.matches(
          "[data-active-workout-focus-target]",
        )
          ? target
          : target.querySelector<HTMLElement>(
              "[data-active-workout-focus-target]",
            );
        (stableFocusTarget ??
          firstVisibleFocusable(target) ??
          (target.matches("[tabindex]") ? target : null))?.focus({
            preventScroll: true,
          });
      });
    });
  }

  function revealSkippedExerciseRecovery() {
    if (skipRecoveryExerciseId == null) return;
    const targetId = `skip-recovery-description-${skipRecoveryExerciseId}`;
    setFinishOpen(false);
    setExpandedId(skipRecoveryExerciseId);
    requestAnimationFrame(() => {
      const target = document.getElementById(targetId);
      if (!target) return;
      // An unconfirmed skip offers a retry. A confirmed skip needs a choice,
      // so keep focus on its explanation until the user chooses an action.
      const destination = target.querySelector<HTMLButtonElement>(
        "button[data-skip-retry]:not(:disabled)",
      ) ?? target;
      revealWorkoutTarget(destination, activeWorkoutScrollBehavior());
      destination.focus({ preventScroll: true });
    });
  }

  function revealFinishCopy(kind: "set" | "change", clientKey: string) {
    if (kind === "set") {
      const stillRetained = getWorkoutSetOutboxSnapshot().entries.some((copy) =>
        copy.ownerId === props.ownerId && copy.sessionId === props.sessionId && copy.clientKey === clientKey,
      );
      if (!stillRetained) return;
      setUnmatchedSetCopy(clientKey);
    }
    setFinishOpen(true);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (!runnerActiveRef.current || isEditingWorkoutField()) return;
      const target = document.getElementById(`finish-${kind}-${clientKey}`);
      target?.scrollIntoView({ block: "center", behavior: "instant" });
      target?.focus({ preventScroll: true });
    }));
  }

  function afterFinishDismissal(targetId: string, focus: () => void) {
    // Wait for the drawer's focus trap and return-focus animation to release.
    const drawer = document.querySelector('[data-testid="finish-workout-scroll"]');
    const generation = ++exerciseDisclosureGenerationRef.current;
    setFinishOpen(false);
    actionFragment.cancel();
    lastConsumedWorkoutHashRef.current = targetId;
    staleWorkoutActionHashRef.current = false;
    // This is an explicit link. Let the router adopt the fragment so its
    // next refresh cannot replace it with the previous destination.
    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}${window.location.search}#${targetId}`,
    );
    let waitFrames = 120;
    const attempt = () => {
      if (!runnerActiveRef.current || generation !== exerciseDisclosureGenerationRef.current ||
          workoutHashTarget(window.location.hash) !== targetId) return;
      if (drawer?.isConnected && waitFrames-- > 0) {
        requestAnimationFrame(attempt);
        return;
      }
      if (!isEditingWorkoutField()) focus();
    };
    requestAnimationFrame(attempt);
  }

  function revealUnsavedSet(entry: WorkoutSetOutboxEntry) {
    const targetId = `exercise-${entry.sessionExerciseId}`;
    // Finish can contain retained work that no longer has a ledger row.
    // Never substitute another copy, even for the same exercise and set.
    if (!shownExercises.some((exercise) => exercise.id === entry.sessionExerciseId) ||
        (skipRecoveryExerciseId != null && skipRecoveryExerciseId !== entry.sessionExerciseId)) {
      revealFinishCopy("set", entry.clientKey);
      return;
    }
    revealExerciseCard(entry.sessionExerciseId);
    afterFinishDismissal(targetId, () => {
      const target = document.getElementById(`retained-set-${entry.clientKey}`);
      if (!target || !document.getElementById(targetId)?.contains(target) || !target.getClientRects().length) {
        revealFinishCopy("set", entry.clientKey);
        return;
      }
      revealWorkoutTarget(target, "instant");
      target.focus({ preventScroll: true });
    });
  }

  const reviewTrayCopy = useEffectEvent((event: Event) => {
    if (!(event instanceof CustomEvent)) return;
    const copy = sessionEntries.find((entry) => entry.clientKey === event.detail);
    if (copy) revealUnsavedSet(copy);
  });
  useEffect(() => {
    const review = (event: Event) => reviewTrayCopy(event);
    window.addEventListener(REVIEW_WORKOUT_SET_COPY, review);
    return () => window.removeEventListener(REVIEW_WORKOUT_SET_COPY, review);
  }, []);

  function revealOrderBlocker(targetId: string) {
    const blocker = workoutRecoveryDestination(targetId, shownExercises, occurrences, locallyRecordedOccurrenceIds);
    if (!blocker || blocker.kind === "exercise") {
      if (online) void checkWorkout();
      else toast.error("Reconnect to check the workout order.");
      return;
    }
    if (blocker.exerciseId) {
      revealExerciseCard(blocker.exerciseId);
    } else {
      setWarmupPlanOpen(true);
    }
    afterFinishDismissal(targetId, () => {
      const target = document.getElementById(targetId);
      if (!target) return;
      revealWorkoutTarget(target, activeWorkoutScrollBehavior());
      const focusTarget = blocker.kind === "warmup"
        ? pendingWarmupButton(target)
        : target;
      (focusTarget ?? target).focus({ preventScroll: true });
    });
  }

  async function adjustRest(delta: number) {
    if (!timer) return;
    const tappedAt = Date.now();
    const preference = readRestAlertPreference(window.localStorage);
    if (delta < 0) {
      // Join any wake recovery. Only a tap that can finish this rest needs
      // a fresh sample. The adjustment still uses the original tap time.
      await ensureRestAudio(preference, {
        verifyProgress: remainingRestSeconds(timer, tappedAt) <= -delta,
      });
      if (!runnerActiveRef.current) return;
    }
    const fallback = restCueOutcome({
      preference,
      soundRequested: false,
      vibrationRequested: false,
    });
    const result = await adjustStoredRestTimer(
      window.localStorage,
      { ownerId: props.ownerId, sessionId: props.sessionId },
      timer.generationId,
      delta,
      tappedAt,
      fallback,
      () => requestRestCue("complete", preference),
      () => runnerActiveRef.current && document.visibilityState === "visible",
    );
    if (!runnerActiveRef.current) return;
    if (result.status === "updated" || result.status === "completed") {
      setTimer(result.timer);
      setRestNow(Date.now());
    } else if (result.status !== "unchanged") {
      await refreshRestTimer();
    }
  }
  const contextualNoteScope: ContextualNoteScopeValue = (() => {
    const currentOccurrence = currentActionOccurrence;
    const restOccurrence = timer
      ? resolveRestTimerSourceOccurrence(timer, occurrences)
      : null;
    // A running/ready timer owns the note context. Never retarget its rest to
    // guidance.current, which normally advances to the next pending set.
    const occurrence = timer ? restOccurrence : currentOccurrence;
    const exercise = occurrence?.sessionExerciseId
      ? shownExercises.find((candidate) => candidate.id === occurrence.sessionExerciseId) ?? null
      : null;
    const occurrencePosition =
      occurrence?.kind === "working_set"
        ? workingSetDisplayPosition(occurrence, occurrences)
        : null;
    const workoutPhase = timer
      ? timer.phase === "running"
        ? "rest" as const
        : "working" as const
      : occurrence?.kind === "working_set"
        ? "working" as const
        : occurrence
          ? "warmup" as const
          : "review" as const;
    const attachments: ContextualNoteScopeValue["attachments"] = [];
    if (occurrence && exercise) {
      if (timer && occurrence.completedSetId) {
        attachments.push({
          key: `rest:${occurrence.id}`,
          kind: "rest",
          label: `Rest after ${exercise.name} ${occurrencePosition?.lowercaseLabel ?? `set ${occurrence.kindOrdinal + 1}`}`,
          sessionId: props.sessionId,
          sessionExerciseId: exercise.id,
          occurrenceId: occurrence.id,
          completedSetId: occurrence.completedSetId,
        });
      }
      attachments.push({
        key: `${occurrence.kind}:${occurrence.id}`,
        kind: occurrence.kind === "working_set" ? "set" : "occurrence",
        label:
          occurrence.kind === "working_set"
            ? `${exercise.name} ${occurrencePosition?.lowercaseLabel ?? `set ${occurrence.kindOrdinal + 1}`}`
            : occurrence.label ?? `${exercise.name} warm-up`,
        sessionId: props.sessionId,
        sessionExerciseId: exercise.id,
        occurrenceId: occurrence.id,
        completedSetId: occurrence.completedSetId,
      });
      attachments.push({
        key: `exercise:${exercise.id}`,
        kind: "exercise",
        label: `Current exercise · ${exercise.name}`,
        sessionId: props.sessionId,
        sessionExerciseId: exercise.id,
      });
    }
    attachments.push({
      key: `workout:${props.sessionId}`,
      kind: "workout",
      label: `Entire workout · ${props.templateName}`,
      sessionId: props.sessionId,
    });
    attachments.push({ key: "general", kind: "general", label: "General training note" });
    return {
      scopeId: `active-workout:${props.sessionId}:${occurrence?.id ?? "none"}:${timer?.generationId ?? "no-rest"}:${timer?.phase ?? "none"}`,
      capturedContext: {
        schemaVersion: 1,
        destination: "workout",
        workflow: occurrence && exercise
          ? `${props.templateName} · ${exercise.name} · ${occurrence.kind === "working_set" ? occurrencePosition?.lowercaseLabel ?? `set ${occurrence.kindOrdinal + 1}` : occurrence.label ?? "warm-up"}`
          : props.templateName,
        workoutPhase,
        originatedFromSimulation: false,
        programDay: null,
        plannedExercise: occurrence?.plannedExerciseId && exercise
          ? { id: occurrence.plannedExerciseId, name: exercise.plannedExerciseName ?? exercise.name }
          : null,
        performedExercise: exercise
          ? { id: exercise.exerciseId, name: exercise.name }
          : null,
        occurrence: occurrence
          ? {
              id: occurrence.id,
              kind: occurrence.kind,
              ordinal: occurrence.kindOrdinal,
              outcome: occurrence.outcome,
            }
          : null,
        loadRepetitions: occurrence
          ? {
              plannedLoad: occurrence.plannedLoad,
              plannedLoadUnit: occurrence.plannedLoadUnit,
              plannedLoadPercent: occurrence.plannedLoadPercent,
              plannedLoadText: occurrence.plannedLoadText,
              plannedRepsMin: occurrence.plannedRepsMin,
              plannedRepsMax: occurrence.plannedRepsMax,
            }
          : null,
        restContext: timer
          ? {
              plannedSeconds: timer.totalSec,
              remainingSeconds: restRemainingSec,
              state: timer.phase === "running" ? "resting" : "ready",
            }
          : null,
        reviewContext: null,
      },
      attachments,
      defaultAttachmentKey: attachments[0]?.key ?? "general",
    };
  })();
  const currentWorkingAction =
    currentStatusAction?.kind === "working_set"
      ? currentStatusAction
      : null;
  const currentWorkingExercise =
    currentWorkingAction
      ? shownExercises.find(
          (exercise) => exercise.id === currentWorkingAction.sessionExerciseId,
        ) ?? null
      : null;
  const currentWorkingSetRevealed =
    currentWorkingExercise != null &&
    (activeGroupMemberIds.has(currentWorkingExercise.id)
      ? !collapsedActiveGroupMemberIds.has(currentWorkingExercise.id)
      : expandedId === currentWorkingExercise.id);
  const currentCardOwnsNextAction = currentWorkingSetRevealed;
  // On a phone the open card's heading can scroll out of sight. Keep the
  // fields labelled with that exercise. The dock still owns the next action.
  const viewedExerciseName = currentWorkingExercise && !currentWorkingSetRevealed &&
    !guidance.activeGroup && !skipRecoveryExerciseId && expandedId
    ? shownExercises.find((exercise) => exercise.id === expandedId)?.name : undefined;
  const activeGroupProjection = guidance.activeGroup;
  const activeGroupUpNextAction = activeGroupProjection
    ? guidance.actions.find((action) => {
        const group = action.group;
        return action.truth === "pending" &&
          group?.id === activeGroupProjection.groupId &&
          group.round >= activeGroupProjection.currentRound &&
          group.member === activeGroupProjection.upNextMemberOrder;
      }) ?? null
    : null;
  const activeGroupUpNextExercise = activeGroupUpNextAction
    ? shownExercises.find(
        (exercise) => exercise.id === activeGroupUpNextAction.sessionExerciseId,
      ) ?? null
    : null;
  const activeGroupUpNextOccurrence = activeGroupUpNextAction
    ? occurrences.find(
        (occurrence) => occurrence.id === activeGroupUpNextAction.occurrenceId,
      ) ?? null
    : null;
  const activeGroupUpNextLoadPreview = activeGroupUpNextExercise &&
      activeGroupUpNextAction
    ? resolveSetStartingLoad({
        exercise: activeGroupUpNextExercise,
        setNumber: activeGroupUpNextAction.planned.setNumber,
        unit: props.unit,
        loadEntryMeaning:
          equipmentLoadMeanings[activeGroupUpNextExercise.id] ??
          safeEquipmentSetups[activeGroupUpNextExercise.id]?.loadEntryMeaning ??
          null,
        occurrence: activeGroupUpNextOccurrence,
        comparisonTemporarilyUnavailable:
          comparisonUnavailableByExerciseId[activeGroupUpNextExercise.id] ?? true,
      })
    : null;
  const hasAcknowledgedWork = occurrences.some(
    (occurrence) =>
      occurrence.outcome === "completed" ||
      occurrence.outcome === "skipped" ||
      occurrence.outcome === "abandoned",
  );
  const hasWorkoutFlowStarted = hasAcknowledgedWork ||
    sessionEntries.length > 0 ||
    sessionOccurrenceEntries.some(
      (entry) => entry.operation === "complete" || entry.operation === "skip",
    );
  const sessionPreparationChangedOptimistically = shownExercises.some(
    (exercise) =>
      props.exercises.find((source) => source.id === exercise.id)?.exerciseId !==
        exercise.exerciseId,
  ) || shownExercises.length !== props.exercises.length;
  const sessionPreparation = sessionPreparationChangedOptimistically
    ? createUpdatingSessionEquipmentProjection()
    : props.sessionPreparation;
  const preparationWarmupAction =
    guidance.currentAction?.kind === "day_warmup" ||
    guidance.currentAction?.kind === "exercise_warmup"
      ? guidance.currentAction
      : guidance.nextAction?.kind === "day_warmup" ||
          guidance.nextAction?.kind === "exercise_warmup"
        ? guidance.nextAction
        : null;
  const preparationTargetId = preparationWarmupAction
    ? actionTargetId(preparationWarmupAction)
    : currentActionTargetId;
  const preparationContinueLabel = preparationWarmupAction
    ? "Go to warm-up"
    : guidance.currentAction?.kind === "rest"
      ? "Go to rest"
      : guidance.currentAction?.kind === "working_set"
        ? hasWorkoutFlowStarted
          ? "Go to current exercise"
          : "Go to first exercise"
        : guidance.currentAction
          ? "Go to warm-up"
          : "Go to finish workout";
  const setOrderBlockers = useMemo(() => {
    const blockers: Record<string, SetOrderBlocker> = {};
    for (const entry of failedSetEntries) {
      const blocker = entry.orderBlocker;
      if (!blocker) continue;
      blockers[entry.clientKey] = {
        blockerOccurrenceId: blocker.occurrenceId,
        blockerLabel: blocker.kind === "day_warmup"
          ? "Warm-up"
          : blocker.kind === "exercise_warmup"
            ? "Preparation set"
            : blocker.isAddedSet
            ? "Added set"
            : blocker.groupRound == null
              ? `Set ${blocker.setNo}`
              : `Round ${blocker.groupRound} · Set ${blocker.setNo}`,
        blockerExerciseName: blocker.exerciseName,
        blockerTargetId: occurrences.some((row) => row.id === blocker.occurrenceId)
          ? workoutSetOrderBlockerTargetId(blocker) ?? undefined
          : undefined,
      };
    }
    return blockers;
  }, [failedSetEntries, occurrences]);
  const setReviewRequired = useMemo(
    () => Object.fromEntries(
      failedSetEntries
        .filter((entry) => entry.reviewRequired === "stale_occurrence")
        .map((entry) => [entry.clientKey, true]),
    ),
    [failedSetEntries],
  );
  const currentActionIsWorkingSet =
    guidance.currentAction?.kind === "working_set";
  const currentPreparationBlocker = currentWorkingAction == null
    ? null
    : nextByExercise.get(currentWorkingAction.sessionExerciseId)?.preparation ?? null;
  const currentMetricType = currentWorkingExercise == null
    ? null
    : resolveFutureSetWriterMetricType({
        metricType: currentWorkingExercise.metricType ?? "weight_reps",
        loadSemantics: currentWorkingExercise.loadSemantics,
      });
  const currentEquipmentDecision = currentWorkingExercise == null
    ? null
    : safeEquipmentSetups[currentWorkingExercise.id]?.decisionState ?? null;
  function getCurrentSetBlocker(): CurrentSetBlocker | null {
    if (unresolvedExerciseSkip) {
      return { kind: "exercise_skip", reason: "Resolve the exercise skip before continuing." };
    }
    if (!currentWorkingAction || !currentWorkingExercise) return null;
    if (currentPreparationBlocker) {
      return {
        kind: "preparation",
        targetId: `warmup-occurrence-${currentPreparationBlocker.id}`,
        reason: `Complete ${plannedExerciseNameForOccurrence(currentPreparationBlocker) ?? currentWorkingExercise.name} preparation first.`,
      };
    }
    const failed = retainedFailuresForCurrentExercise.find((entry) =>
      entry.reviewRequired != null || entry.orderBlocker?.occurrenceId !== currentWorkingAction.occurrenceId,
    );
    if (failed) {
      return {
        kind: "failed_set",
        clientKey: failed.clientKey,
        reason: "Retry or discard the unsaved copy before logging this set.",
      };
    }
    if (currentEquipmentDecision === "unavailable" || currentEquipmentDecision === "incompatible") {
      return {
        kind: "replace_equipment",
        reason: currentEquipmentDecision === "unavailable"
          ? "Equipment unavailable. Replace for today or skip exercise."
          : "Equipment setup incompatible. Replace for today or skip exercise.",
      };
    }
    if (currentEquipmentDecision === "configuration_incomplete") {
      return { kind: "complete_setup", reason: "Complete equipment setup before logging this set." };
    }
    if (currentActionOccurrence && equipmentConfirmationBlocks(currentActionOccurrence)) {
      const selection = latestEquipmentEntry.get(currentWorkingExercise.id);
      if (selection || comparisonRefreshTargets[currentWorkingExercise.id]) {
        const reason = selection?.status === "needs_attention"
          ? "Review the equipment change before logging."
          : !online ? "Reconnect to confirm the setup."
          : !selection && equipmentReadFailed ? "Try loading the updated setup again."
          : "Waiting for the setup to save.";
        return { kind: "check_equipment", reason };
      }
      return { kind: "choose_equipment", reason: "Choose equipment before logging this set." };
    }
    if (currentMetricType && !isSupportedSetWriterSemanticDefinition({
      metricType: currentMetricType,
      loadSemantics: currentWorkingExercise.loadSemantics,
    })) {
      return { kind: "measurement", reason: "Measurement setup needs attention. See the exercise for recovery options." };
    }
    return null;
  }
  const currentSetBlocker = getCurrentSetBlocker();
  const currentActionBlockingReason = currentSetBlocker?.reason ?? null;
  const currentSetCommitOccurrence =
    currentWorkingAction == null || currentWorkingExercise == null
      ? null
      : nextByExercise.get(currentWorkingExercise.id)?.loggable ?? null;
  const currentSetFormId =
    currentWorkingSetRevealed &&
    currentActionBlockingReason == null &&
    currentWorkingExercise != null &&
    currentSetCommitOccurrence != null &&
    currentSetCommitOccurrence?.id === currentWorkingAction?.occurrenceId
      ? activeSetCommitFormId(
          currentWorkingExercise.id,
          currentSetCommitOccurrence.id,
        )
      : null;
  useEffect(() => {
    // Only recover focus when a form becomes available for an action
    // already shown. The action effect owns initial entry and transitions.
    if (
      currentSetFormId == null ||
      failedSetRecoverySignature !== "" ||
      previousCurrentActionIdRef.current !== currentActionId ||
      manuallyScrolledActionRef.current === currentActionId
    ) return;
    const disclosureGeneration = exerciseDisclosureGenerationRef.current;
    const focusFrame = window.requestAnimationFrame(() => {
      if (exerciseDisclosureGenerationRef.current !== disclosureGeneration) return;
      const active = document.activeElement;
      const transitionOwnsFocus =
        active == null ||
        active === document.body ||
        (active instanceof HTMLElement &&
          active.dataset.testid === "active-log-set");
      if (!transitionOwnsFocus) return;
      const target = document.getElementById(currentActionTargetId);
      if (!target) return;
      revealWorkoutTarget(target, activeWorkoutScrollBehavior());
      const stableFocusTarget = target.matches(
        "[data-active-workout-focus-target]",
      )
        ? target
        : target.querySelector<HTMLElement>(
            "[data-active-workout-focus-target]",
          );
      (stableFocusTarget ??
        firstVisibleFocusable(target) ??
        (target.matches("[tabindex]") ? target : null))?.focus({
          preventScroll: true,
        });
    });
    return () => window.cancelAnimationFrame(focusFrame);
  }, [
    currentActionId,
    currentActionTargetId,
    currentSetFormId,
    failedSetRecoverySignature,
  ]);
  const completionBlocker = !finishBlocked
    ? null
    : unresolvedExerciseSkip
      ? "Resolve the exercise skip before finishing."
      : !appendRecoveryHydrated || !finishRecoveryHydrated
        ? "Checking unsaved workout changes…"
        : appendRecoveryMarker != null
          ? "Check that the extra set was added before finishing."
          : unreadableRecordedCopiesPending
            ? "Review unreadable recorded-work copies before finishing."
            : "Retry or discard unsaved workout changes before finishing.";
  // The dock, Coach and notes read the live countdown directly. Rebuild
  // the queue for new guidance (including rest phase changes), not each second.
  const activeWorkoutViewModel = useMemo(
    () => projectActiveWorkoutViewModel({
      guidance,
      exercises: shownExercises,
      occurrences: exerciseLedger,
      unit: props.unit,
      loadEntryMeaningByExerciseId: Object.fromEntries(
        shownExercises.map((exercise) => [
          exercise.id,
          equipmentLoadMeanings[exercise.id] ??
            safeEquipmentSetups[exercise.id]?.loadEntryMeaning ??
            null,
        ]),
      ),
      comparisonUnavailableByExerciseId,
      currentActionBlockingReason,
      finishBlocked,
      completionBlocker,
      failedSetCopies: failedSetEntries,
      failedWorkoutChanges: sessionOccurrenceEntries,
      unreadableRecordedWork: outbox.quarantined.length > 0 || outbox.error != null,
      occurrenceQueueError: occurrenceOutbox.error != null,
      unresolvedExerciseSkip,
      skipRecoveryExerciseId,
    }),
    [
      comparisonUnavailableByExerciseId,
      completionBlocker,
      currentActionBlockingReason,
      equipmentLoadMeanings,
      finishBlocked,
      guidance,
      failedSetEntries,
      sessionOccurrenceEntries,
      outbox.quarantined.length,
      outbox.error,
      skipRecoveryExerciseId,
      occurrenceOutbox.error,
      exerciseLedger,
      props.unit,
      safeEquipmentSetups,
      shownExercises,
      unresolvedExerciseSkip,
    ],
  );
  // Only compare evidence while the preview is open. The ticking countdown
  // updates the estimate, but a replaced or adjusted timer invalidates it.
  const rehearsalInput: Omit<WorkoutRehearsalInput, "minutes" | "busyExerciseIds"> = {
    exercises: shownExercises,
    occurrences,
    guidance,
    equipmentSetups: safeEquipmentSetups,
    intents: props.rehearsalSource?.intentBySessionExerciseId ?? {},
    holdExerciseIds: props.rehearsalSource?.restrictedSessionExerciseIds ?? [],
    equipmentItemBySessionExerciseId: props.rehearsalSource?.equipmentItemBySessionExerciseId,
    restRemainingSec: !restTimerHydrated || restTimerInvalid ? null : restRemainingSec ?? 0,
    pendingSave: finishBlocked || equipmentGuidancePending || !equipmentOutboxHydrated ||
      finishRecoveryCommand != null || Object.keys(comparisonRefreshTargets).length > 0,
    failedSave: activeWorkoutViewModel.recovery.length > 0 ||
      sessionEquipmentEntries.some((entry) => entry.status === "needs_attention") ||
      equipmentSelectionOutbox.quarantined.length > 0 || equipmentSelectionOutbox.error != null,
  };
  // A blocked preview has no shorter plan to invalidate. Establish its
  // baseline only once the pending command and its acknowledgement settle.
  function currentRehearsalKey() {
    if (rehearsalInput.pendingSave || rehearsalInput.failedSave || !restTimerHydrated ||
        props.rehearsalSource == null || shownExercises.some((exercise) =>
          exercise.sets.some((set) => set.saveState && set.saveState !== "saved"))) return null;
    return JSON.stringify([
      props.sessionId, props.historyRevision, timer?.generationId, timer?.endsAt,
      restTimerInvalid, workoutRehearsalEvidenceKey(rehearsalInput),
    ]);
  }
  const previewKey = rehearsalOpen ? currentRehearsalKey() : null;
  if (rehearsal?.key === null && previewKey != null) {
    setRehearsal({ ...rehearsal, key: previewKey });
  }
  const explicitSetRecoveryOccurrence =
    explicitSetRecoveryOccurrenceId == null
      ? null
      : occurrences.find(
          (occurrence) =>
            occurrence.id === explicitSetRecoveryOccurrenceId &&
            occurrence.kind === "working_set" &&
            occurrence.outcome === "pending",
        ) ?? null;
  const continueFromPreparation = useCallback(
    (event: ReactMouseEvent<HTMLAnchorElement>) => {
      event.preventDefault();
      if (
        preparationTargetId !== "workout-warmup" &&
        currentActionSessionExerciseId
      ) {
        setExpandedId(currentActionSessionExerciseId);
      }
      actionFragment.cancel();
      lastConsumedWorkoutHashRef.current = preparationTargetId;
      window.history.replaceState(
        null,
        "",
        `${window.location.pathname}${window.location.search}#${preparationTargetId}`,
      );
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          const target = document.getElementById(preparationTargetId);
          if (!target) return;
          revealWorkoutTarget(target, activeWorkoutScrollBehavior());
          const pendingWarmupControl = preparationWarmupAction
            ? target.querySelector<HTMLElement>(
                '[role="checkbox"][aria-checked="false"]',
              )
            : null;
          const focusTarget = pendingWarmupControl ??
            firstVisibleFocusable(target) ??
            (target.matches("[tabindex]") ? target : null);
          focusTarget?.focus({ preventScroll: true });
        });
      });
    }, [
      actionFragment,
      currentActionSessionExerciseId,
      preparationWarmupAction,
      preparationTargetId,
      setExpandedId,
    ],
  );

  function renderWarmupItems(items: SessionOccurrenceData[], inline: boolean) {
    const firstPending = items.find((item) => item.outcome === "pending");
    return items.map((occurrence) => {
      const occurrenceExercise = occurrence.sessionExerciseId
        ? shownExercises.find(
            (exercise) => exercise.id === occurrence.sessionExerciseId,
          )
        : null;
      const exerciseName = plannedExerciseNameForOccurrence(
        occurrence,
      );
      const aggregateRestoreBlocked =
        occurrenceExercise?.modificationType === "skipped" ||
        (occurrence.kind === "exercise_warmup" &&
          occurrence.plannedExerciseId != null &&
          occurrence.plannedExerciseId !==
            occurrenceExercise?.exerciseId) ||
        occurrence.outcomeReason?.startsWith("exercise:") === true;
      const aggregateRestoreDirection =
        occurrence.outcomeReason?.startsWith(
          "exercise:substituted:",
        ) ||
        (occurrence.kind === "exercise_warmup" &&
          occurrence.plannedExerciseId != null &&
          occurrence.plannedExerciseId !==
            occurrenceExercise?.exerciseId)
          ? "Undo the exercise alternative to restore this action."
          : "Un-skip the exercise to restore this action.";
      const prescription = formatOccurrencePrescription(occurrence);
      const equipmentChangePending = equipmentConfirmationBlocks(occurrence);
      const restDestination = actionOccurrenceId(activeRestAction?.destination ?? null) === occurrence.id;
      const waitingForRest = timer?.phase === "running" && occurrence.outcome === "pending" &&
        (restDestination || (inline && expandedId === occurrence.sessionExerciseId));
      const restingBeforeWarmup = waitingForRest && (restDestination || firstPending === occurrence);
      const occurrenceMutation =
        sessionOccurrenceEntries.find(
          (entry) => entry.occurrenceId === occurrence.id,
        ) ?? null;
      const occurrenceAcknowledged =
        acknowledgedOccurrenceIds.includes(occurrence.id);
      const overtakenByWorkingSet =
        warmupOccurrenceWasOvertaken({
          occurrence,
          occurrences,
          locallyRecordedOccurrenceIds,
        });
      return (
        <li
          key={occurrence.id}
          id={`warmup-occurrence-${occurrence.id}`}
          tabIndex={-1}
          aria-current={
            actionOccurrenceId(guidance.currentAction) === occurrence.id
              ? "step"
              : undefined
          }
          className={cn(
            "scroll-mt-40 flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-background/80 px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
            !inline && !warmupPlanOpen &&
              actionOccurrenceId(guidance.currentAction) !== occurrence.id &&
              occurrenceMutation == null &&
              !(
                completedWarmupsOpen &&
                occurrence.outcome === "completed"
              ) &&
              "hidden",
          )}
        >
          <div className="min-w-0 flex-1">
            <p className="font-medium">
              {occurrence.kind === "exercise_warmup" && exerciseName
                ? `${exerciseName} — Preparation set`
                : occurrence.label ?? "Warm-up item"}
            </p>
            {occurrence.kind === "exercise_warmup" && (
              <p className="text-xs text-muted-foreground">
                {occurrence.label ?? "Exercise-specific preparation"}
              </p>
            )}
            {prescription && (
              <p className="text-xs font-medium text-foreground">
                {prescription}
              </p>
            )}
            {occurrence.plannedNote && (
              <p className="text-xs text-muted-foreground">
                Plan: {occurrence.plannedNote}
              </p>
            )}
            {occurrence.outcomeNote && (
              <p className="text-xs text-muted-foreground">
                Note: {occurrence.outcomeNote}
              </p>
            )}
            {occurrence.outcome !== "pending" && (
              <p className="text-xs capitalize text-muted-foreground">
                {occurrence.outcome.replace("_", " ")}
              </p>
            )}
            {occurrence.outcome === "pending" &&
              overtakenByWorkingSet && (
              <p className="mt-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-xs font-medium text-amber-950 dark:text-amber-100">
                A later working set is already recorded. Resolve this
                preparation set now; Repbook will not move a rest
                timer backwards to it.
              </p>
            )}
          </div>
          {restingBeforeWarmup && (
            <div className="basis-full rounded-md bg-muted p-2" role="status">
              <p>Rest before this warm-up. The countdown is rest time.</p>
              <Button type="button" variant="outline" className="mt-2 min-h-11" onClick={skipRest}>
                End rest to start warm-up
              </Button>
            </div>
          )}
          {occurrence.outcome === "pending" ? (
            <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap">
              <Button
                type="button"
                size="sm"
                className="h-auto min-h-[44px] min-w-0 w-full whitespace-normal px-1.5 py-1 text-center leading-tight sm:w-auto sm:px-2.5"
                variant="outline"
                disabled={
                  equipmentChangePending ||
                  occurrenceMutation != null
                }
                onClick={() =>
                  setOccurrenceAction({
                    occurrenceId: occurrence.id,
                    mode: "note",
                  })
                }
              >
                {occurrence.outcomeNote ? "Edit note" : "Add note"}
              </Button>
              <Button
                type="button"
                size="sm"
                className="h-auto min-h-[44px] min-w-0 w-full whitespace-normal px-1.5 py-1 text-center leading-tight sm:w-auto sm:px-2.5"
                variant="secondary"
                disabled={
                  equipmentChangePending ||
                  occurrenceMutation != null
                }
                onClick={() => void applyOccurrenceMutation(
                  occurrence,
                  "skip",
                  {
                    reason: "Skip due to time",
                    reasonCode: "time_limit_reached",
                  },
                )}
              >
                Skip due to time
              </Button>
              <Button
                type="button"
                size="sm"
                className="h-auto min-h-[44px] min-w-0 w-full whitespace-normal px-1.5 py-1 text-center leading-tight sm:w-auto sm:px-2.5"
                variant="ghost"
                aria-label="Other skip reason"
                disabled={
                  equipmentChangePending ||
                  occurrenceMutation != null
                }
                onClick={() =>
                  setOccurrenceAction({
                    occurrenceId: occurrence.id,
                    mode: "skip",
                  })
                }
              >
                Other
              </Button>
              <Button
                type="button"
                size="sm"
                className="h-auto min-h-[44px] min-w-0 w-full whitespace-normal px-1.5 py-1 text-center leading-tight sm:w-auto sm:px-2.5"
                variant="outline"
                role="checkbox"
                aria-checked="false"
                aria-label={`Mark ${occurrence.label ?? "warm-up item"} complete`}
                disabled={
                  waitingForRest || equipmentChangePending ||
                  occurrenceMutation != null
                }
                onClick={() =>
                  void applyOccurrenceMutation(occurrence, "complete")
                }
              >
                <span aria-hidden className="size-4 rounded border-2 border-current" />
                Complete
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {occurrence.outcome === "completed" && (
                <>
                  <span
                    role="checkbox"
                    aria-checked="true"
                    aria-label={`${occurrence.label ?? "Warm-up item"} complete`}
                    className="inline-flex min-h-11 items-center gap-2 rounded-md border border-emerald-600/50 bg-emerald-500/10 px-3 text-sm font-medium text-emerald-900 dark:text-emerald-100"
                  >
                    <span aria-hidden className="flex size-4 items-center justify-center rounded border-2 border-current text-[10px] leading-none">✓</span>
                    Complete
                  </span>
                  {!aggregateRestoreBlocked && (
                    <Button
                      type="button"
                      size="sm"
                      className="min-h-11"
                      variant="outline"
                      disabled={
                        occurrenceMutation != null ||
                        overtakenByWorkingSet
                      }
                      onClick={() =>
                        void applyOccurrenceMutation(occurrence, "restore")
                      }
                    >
                      Undo completion
                    </Button>
                  )}
                </>
              )}
              <Button
                type="button"
                size="sm"
                className="min-h-11"
                variant="outline"
                disabled={occurrenceMutation != null}
                onClick={() =>
                  setOccurrenceAction({
                    occurrenceId: occurrence.id,
                    mode: "note",
                  })
                }
              >
                {occurrence.outcomeNote ? "Edit note" : "Add note"}
              </Button>
              {occurrence.outcome === "skipped" &&
                !aggregateRestoreBlocked && (
                <Button
                  type="button"
                  size="sm"
                  className="min-h-11"
                  variant="outline"
                  disabled={
                    occurrenceMutation != null ||
                    overtakenByWorkingSet
                  }
                  onClick={() =>
                    void applyOccurrenceMutation(occurrence, "restore")
                  }
                >
                  Restore
                </Button>
              )}
              {aggregateRestoreBlocked && (
                <p className="basis-full text-xs text-muted-foreground">
                  {aggregateRestoreDirection}
                </p>
              )}
              {!aggregateRestoreBlocked &&
                overtakenByWorkingSet && (
                  <p className="basis-full text-xs text-muted-foreground">
                    A later working set is already recorded, so this
                    earlier warm-up cannot be restored.
                  </p>
                )}
            </div>
          )}
          <OccurrenceSaveStatus
            entry={occurrenceMutation}
            runtimeState={
              occurrenceMutation
                ? occurrenceRuntimeSaveStates[
                    occurrenceMutation.clientKey
                  ] ?? null
                : null
            }
            saved={
              occurrenceAcknowledged ||
              occurrence.outcome !== "pending"
            }
            onRetry={retryOccurrenceEntry}
            onDiscard={discardOccurrenceEntry}
          />
        </li>
      );
    });
  }

  return (
    <main
      data-ui-core-surface="active-workout"
      data-workout-view={workoutView}
      onFocusCapture={(event) => {
        const target = event.target;
        if (!(target instanceof HTMLElement) || target.closest('[role="dialog"]')) return;
        // Preserve the deliberate landing for focusable section landmarks.
        // Only interactive controls need the extra dock-clearance correction.
        if (!target.matches(
          "input, textarea, select, button, summary, a[href], [role='button'], [role='checkbox'], [role='radio'], [contenteditable='true']",
        )) return;
        requestAnimationFrame(() => {
          if (!target.isConnected || document.activeElement !== target) return;
          const dock = document.getElementById("workout-rest-status");
          if (!dock || dock.contains(target)) return;
          const rect = target.getBoundingClientRect();
          const saves = document.querySelector('[aria-label="Device save status"]')?.getBoundingClientRect();
          const covered = saves && saves.right > rect.left && saves.left < rect.right;
          const delta = workoutFocusScrollDelta({
            targetTop: rect.top, targetBottom: rect.bottom,
            dockTop: Math.min(dock.getBoundingClientRect().top, covered ? saves.top : Infinity),
          });
          if (delta > 0) window.scrollBy({ top: delta, behavior: "instant" });
        });
      }}
      className="athlete-workflow one-next-workout mx-auto flex max-w-3xl flex-col gap-2 p-3 pb-[calc(var(--active-workout-overlay-bottom,calc(8rem+env(safe-area-inset-bottom)))+1rem)] min-[361px]:gap-3 sm:p-5 sm:pb-[calc(var(--active-workout-overlay-bottom,calc(8rem+env(safe-area-inset-bottom)))+1.25rem)] lg:px-8 lg:pt-8"
    >
      <ContextualNoteScope value={contextualNoteScope} />
      <p
        data-testid="set-save-announcement"
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="sr-only"
      >
        {latestSetAcknowledgement
          ? `${latestSetAcknowledgement.exerciseName}, set ${latestSetAcknowledgement.set.setNo} saved.`
          : ""}
      </p>
      <header className="flex flex-wrap items-center justify-between gap-2 px-1">
        <a
          href="/today"
          aria-label="Back to Today"
          className={buttonVariants({
            variant: "outline",
            size: "sm",
            className: "min-h-11 min-w-11 p-0 min-[361px]:hidden",
          })}
        >
          <ArrowLeft aria-hidden="true" className="size-5" />
        </a>
        <div className="min-w-0 max-[360px]:w-full">
          <h1 className="ui-section-title max-[360px]:sr-only">
            {props.templateName}
          </h1>
          <p className="text-xs text-muted-foreground max-[360px]:hidden">
            {timing.reviewRequired
              ? `Timing review · wall ${elapsed}`
              : `Active ${elapsed} · wall ${elapsed}`} · {plannedPerformed}/{totalPlanned || "?"} planned
            {extraPerformed > 0 ? ` · ${extraPerformed} extra` : ""}
            {workoutOnlyPerformed > 0
              ? ` · ${workoutOnlyPerformed} workout-only`
              : ""}
          </p>
        </div>
        <div className="ml-auto flex items-center gap-1 max-[360px]:hidden">
          <a
            href="/today"
            className={buttonVariants({
              variant: "outline",
              size: "sm",
              className: "min-h-11 lg:hidden",
            })}
          >
            Back to Today
          </a>
          <div className="max-[360px]:hidden">
            <WorkoutMeasurementsDrawer />
          </div>
        </div>
      </header>

      <div
        data-testid="active-workout-sticky-summary"
        className="sticky top-[env(safe-area-inset-top)] z-20 -mx-1 bg-background/95 py-1 backdrop-blur max-[360px]:py-0"
      >
        <WorkoutGuidanceSummary
          guidance={guidance}
          compact
          viewedExerciseName={viewedExerciseName}
          deferCurrentActionToCockpit={
            activeWorkoutViewModel.displayMode !== "finish"
          }
          deferNextActionToCurrentCard={
            currentCardOwnsNextAction ||
            activeWorkoutViewModel.displayMode === "rest"
          }
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-x-1">
        <Button type="button" variant="ghost" className="one-next-speak px-1" onClick={() => openContextualNoteComposer()}>
          <MessageSquareText aria-hidden="true" /> Speak or type a note
        </Button>
        {props.rehearsalSource != null && (
          <Button
            type="button"
            ref={rehearsalTrigger}
            variant="ghost"
            className="min-h-11 px-1 text-primary"
            aria-label="Short on time? Preview a shorter workout"
            aria-haspopup="dialog"
            onClick={() => setRehearsal({
              key: currentRehearsalKey(),
              draftLimits: pendingSetDraftLimits(workoutViewKey, new Map(
                occurrences.filter((step) => step.outcome === "pending")
                  .map((step) => [step.id, step.sessionExerciseId]),
              )),
            })}
          >
            <Timer aria-hidden="true" /> Short on time?
          </Button>
        )}
      </div>
      {rehearsalOpen && (
        <WorkoutRehearsal
          open
          onOpenChange={(open) => { if (!open) setRehearsal(null); }}
          triggerRef={rehearsalTrigger}
          input={{
            ...rehearsalInput,
            holdExerciseIds: [...rehearsalInput.holdExerciseIds, ...rehearsal.draftLimits],
          }}
          stale={props.rehearsalSource == null ||
            (rehearsal.key != null && previewKey != null && rehearsal.key !== previewKey)}
          onRefresh={props.rehearsalSource == null ? undefined : () => setRehearsal({
            ...rehearsal, key: previewKey,
          })}
        />
      )}
      <div className="one-next-view-switch" role="group" aria-label="Workout view">
        <Button type="button" variant="ghost" aria-pressed={workoutView === "focused"}
          onClick={() => setWorkoutView("focused")}>Current set</Button>
        <Button type="button" variant="ghost" aria-pressed={workoutView === "overview"}
          onClick={() => setWorkoutView("overview")}>Full workout</Button>
      </div>

      <WorkoutRecoveryStatus
        items={activeWorkoutViewModel.recovery}
        offline={!online && (sessionEntries.length > 0 || sessionOccurrenceEntries.length > 0)}
        onResolve={(item) => {
          switch (item.kind) {
            case "unreadable_recorded_work":
              document.getElementById("review-workout-set-copies")?.click();
              return;
            case "occurrence_queue_error":
              document.getElementById("review-workout-change-copies")?.click();
              return;
            case "failed_change":
              revealFinishCopy("change", item.clientKey);
              return;
            case "unresolved_exercise_skip":
              revealSkippedExerciseRecovery();
              return;
            case "failed_set": {
              const entry = failedSetEntries.find((copy) => copy.clientKey === item.clientKey);
              if (entry) revealUnsavedSet(entry);
            }
          }
        }}
      />

      {workoutRefreshFailed && failedSetEntries.length > 0 && (
        <div role="status" className="ui-state px-3 py-2 text-sm" data-ui-state="retained">
          <p>Repbook couldn’t check the workout. Your set is still on this device.</p>
          <Button type="button" variant="outline" className="mt-2 min-h-11" disabled={!online}
            onClick={() => void checkWorkout()}>
            Check workout again
          </Button>
        </div>
      )}

      {timing.reviewRequired && (
        <section
          role="status"
          data-testid="active-workout-timing-warning"
          data-ui-state="retained"
          className="ui-state px-3 py-2.5 text-sm"
        >
          <p className="font-semibold">
            Timing needs review · wall clock {elapsed}
          </p>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            Active time is unavailable until you review the interruption.
            Recorded source timestamps will stay unchanged.
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-2 min-h-11 w-full bg-background"
            onClick={() => setFinishOpen(true)}
          >
            Review timing
          </Button>
        </section>
      )}

      {props.rehearsalSource?.dayGuidance && (
        <section aria-label="Day guidance" className="rounded-xl border bg-muted/30 px-3 py-2 text-sm">
          <h2 className="font-semibold">Day guidance</h2>
          <p className="whitespace-pre-line [overflow-wrap:anywhere]">{props.rehearsalSource.dayGuidance}</p>
        </section>
      )}

      {!!props.dayPreparationReference?.length && (
        <section className="rounded-xl border px-3 py-2 text-sm [overflow-wrap:anywhere]">
          <h2 className="font-semibold">Day warm-up · reference only</h2>
          <ol className="list-decimal pl-5">
            {props.dayPreparationReference.map((line, index) => <li key={index}>{line}</li>)}
          </ol>
        </section>
      )}
      {(dayWarmupOccurrences.length > 0 || Boolean(props.dayWarmupNotes?.trim())) && (
      <WarmupPanel
        completed={dayWarmupOccurrences.filter((item) => item.outcome === "completed").length}
        skipped={dayWarmupOccurrences.filter((item) => item.outcome === "skipped").length}
        planned={dayWarmupOccurrences.length}
        remaining={dayWarmupOccurrences.filter((item) => item.outcome === "pending").length}
      >
        {props.dayWarmupNotes ? (
          <details className="order-3 mt-2 rounded-md border border-violet-300/50 bg-background/60 text-sm">
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 rounded-md px-3 py-2 font-medium text-violet-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 dark:text-violet-200">
              <span>Day guidance · reference only</span>
              <span className="text-xs text-muted-foreground">Show</span>
            </summary>
            <p className="whitespace-pre-line border-t px-3 py-2 leading-6 text-muted-foreground">
              {props.dayWarmupNotes}
            </p>
          </details>
        ) : shouldShowMissingWarmupMessage({
          dayWarmupNotes: props.dayWarmupNotes,
          hasStructuredWarmup,
        }) ? (
          <p className="mt-1 text-sm leading-6 text-muted-foreground">
            No day warm-up guidance was saved with this workout. A checkable warm-up sequence is not available yet.
          </p>
        ) : null}
        {dayWarmupOccurrences.length > 0 && (
          <>
            <div className="order-2 mt-2 flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-medium text-violet-800 dark:text-violet-200">
                {guidance.currentAction?.kind === "day_warmup"
                  ? "Complete the highlighted warm-up action."
                  : dayWarmupOccurrences.some((item) => item.outcome === "pending")
                    ? "Day warm-up actions remain."
                    : "Warm-up actions are accounted for."}
              </p>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="min-h-11"
                aria-expanded={warmupPlanOpen}
                aria-controls="workout-warmup-plan"
                onClick={() => setWarmupPlanOpen((open) => !open)}
              >
                {warmupPlanOpen ? "Hide full plan" : "Review full plan"}
              </Button>
            </div>
            {dayWarmupOccurrences.some((item) => item.outcome === "completed") && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="order-2 mt-2 min-h-11 w-full justify-between"
                aria-expanded={completedWarmupsOpen}
                aria-controls="workout-warmup-plan"
                onClick={() => setCompletedWarmupsOpen((open) => !open)}
              >
                <span>
                  Completed warm-ups · {dayWarmupOccurrences.filter((item) => item.outcome === "completed").length}
                </span>
                <span className="text-xs text-muted-foreground">
                  {completedWarmupsOpen ? "Hide" : "Show"}
                </span>
              </Button>
            )}
            <ul id="workout-warmup-plan" className="order-1 mt-2 space-y-2">
              {renderWarmupItems(dayWarmupOccurrences, false)}
            </ul>
          </>
        )}
      </WarmupPanel>
      )}

      {!currentActionIsWorkingSet &&
      activeWorkoutViewModel.displayMode !== "rest" &&
      activeWorkoutViewModel.equipmentAttention.length > 0 ? (
      <SessionPreparationPanel
        sessionId={props.sessionId}
        projection={sessionPreparation}
        hasAcknowledgedWork={hasWorkoutFlowStarted}
        continueTargetId={preparationTargetId}
        continueLabel={preparationContinueLabel}
        onContinue={continueFromPreparation}
      />
      ) : null}

      <ExerciseQueue items={activeWorkoutViewModel.queue} focused={workoutView === "focused"}>
        {activeWorkoutViewModel.queue.map((queueItem) => {
          const exercise = shownExercises.find(
            (candidate) => candidate.id === queueItem.sessionExerciseId,
          );
          if (!exercise) return null;
          const rows = exerciseLedger.byExercise.get(exercise.id);
          const next = nextByExercise.get(exercise.id);
          const workingOccurrences = rows?.workingOccurrences ?? [];
          const exerciseWarmups = rows?.exerciseWarmups ?? [];
          const pendingWarmups = exerciseWarmups.filter((item) => item.outcome === "pending");
          const resolvedWarmups = exerciseWarmups.filter((item) => item.outcome !== "pending");
          const expanded = skipRecoveryExerciseId != null
            ? skipRecoveryExerciseId === exercise.id
            : activeGroupMemberIds.has(exercise.id)
              ? !collapsedActiveGroupMemberIds.has(exercise.id)
              : expandedId === exercise.id;
          const updatingEquipment = comparisonRefreshTargets[exercise.id] != null;
          const equipmentSetup = props.equipmentSetups[exercise.id] ?? null;
          const equipmentSetupMatches = equipmentSetup != null &&
            sessionEquipmentSetupMatchesExercise(exercise, equipmentSetup);
          const equipmentSetupNeedsAttention = sessionEquipmentEntries.some(
            (entry) =>
              entry.sessionExerciseId === exercise.id &&
              (entry.status === "queued" || entry.status === "needs_attention"),
          );
          const equipmentProjectionNeedsAttention =
            exercise.modificationType !== "skipped" &&
            activeWorkoutViewModel.equipmentAttention.some(
              (item) => item.sessionExerciseId === exercise.id,
            );
          const equipmentSetupForcedOpen =
            exercise.modificationType !== "skipped" &&
            (updatingEquipment || equipmentProjectionNeedsAttention ||
              equipmentSetupNeedsAttention ||
              (equipmentSetup != null &&
                equipmentSetup.decisionState !== "ready") ||
              ((equipmentSetup?.options.length ?? 0) > 0 &&
                (equipmentSetup?.currentSnapshotId == null ||
                  !equipmentSetup.currentSelectionAvailable)) ||
              !equipmentSetupMatches);
          const futureProgramReplacement = futureProgramReplacementOption({
            sourceProgramId: props.sourceProgramId,
            sourceDayLineageId: props.sourceDayLineageId,
            dayName: props.templateName,
            exercise,
          });
          const equipmentPanel = updatingEquipment && !equipmentSetupNeedsAttention ? (
            <section aria-label={`Equipment setup for ${exercise.name}`} className="p-3 text-sm">
              <p role="status">{!online
                ? "Equipment changed. Reconnect to check the setup before logging this exercise."
                : equipmentReadFailed
                  ? "The updated equipment setup couldn’t be loaded. Your entries are still here."
                  : "Updating equipment setup…"}</p>
              {online && equipmentReadFailed && (
                <Button type="button" variant="outline" className="mt-2 min-h-11" onClick={retryEquipmentRead}>
                  Check equipment again
                </Button>
              )}
            </section>
          ) : exercise.modificationType !== "skipped" && equipmentSetupMatches ? (
            <EquipmentSetupPanel
              sessionExerciseId={exercise.id}
              exerciseName={exercise.name}
              ownerId={props.ownerId}
              sessionId={props.sessionId}
              setup={equipmentSetup}
              loadEntryMeaning={
                equipmentLoadMeanings[exercise.id] ??
                equipmentSetup.loadEntryMeaning ??
                "legacy_unknown"
              }
              onLoadEntryMeaningChange={(meaning) => {
                const snapshotId = equipmentSetup.currentSnapshotId;
                if (!snapshotId || latestEquipmentEntry.has(exercise.id)) return;
                setEquipmentChoices((current) => ({
                  ...current,
                  [exercise.id]: { snapshotId, meaning },
                }));
              }}
              onReplaceForToday={() => {
                setExpandedId(exercise.id);
                setAdjustment({
                  exerciseId: exercise.id,
                  intent: "replace_equipment",
                });
              }}
              onSkipExercise={() => {
                setExpandedId(exercise.id);
                setAdjustment({
                  exerciseId: exercise.id,
                  intent: "skip_equipment",
                });
              }}
              futureProgramReplacement={futureProgramReplacement}
            />
          ) : exercise.modificationType !== "skipped" && equipmentSetup ? (
            <p className="rounded-xl border border-dashed bg-muted/30 p-3 text-sm text-muted-foreground">
              Updating equipment guidance… Old implement and plate details are
              withheld.
            </p>
          ) : null;
          return (
          <div
            key={exercise.id}
            role="listitem"
            data-active-superset-member={
              activeGroupMemberIds.has(exercise.id) ? "true" : undefined
            }
            className={cn(
              "flex flex-col gap-2",
              activeGroupMemberIds.has(exercise.id) &&
                "rounded-xl bg-violet-100/60 p-1.5 ring-2 ring-violet-400/60 dark:bg-violet-950/25",
            )}
          >
          {firstActiveGroupMemberId === exercise.id &&
          guidance.activeGroup ? (
            <WorkoutGroupContext
              guidance={guidance}
              upNextLoadPreview={activeGroupUpNextLoadPreview}
              onRevealExercise={revealExerciseCard}
            />
          ) : null}
          <ExerciseCard
            draftScope={workoutViewKey}
            onRestoreSkippedSet={(occurrence) => applyOccurrenceMutation(occurrence, "restore")}
            focused={workoutView === "focused"}
            key={`${exercise.id}:${exercise.exerciseId}:${exercise.metricType}:${exercise.loadType}:${exercise.loadSemantics}`}
            exercise={exercise}
            warmupPending={pendingWarmups.length > 0}
            warmupContent={exerciseWarmups.length > 0 ? (
              <section aria-label={`Warm-up for ${exercise.name}`} className="space-y-2 border-t p-3">
                {pendingWarmups.length > 0 && <>
                  <h3 className="font-semibold">Warm-up</h3>
                  <ul className="space-y-2">{renderWarmupItems(pendingWarmups, true)}</ul>
                </>}
                {resolvedWarmups.length > 0 && (
                  <details>
                    <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                      Earlier warm-ups · {resolvedWarmups.length} · Show details
                    </summary>
                    <ul className="space-y-2">{renderWarmupItems(resolvedWarmups, true)}</ul>
                  </details>
                )}
              </section>
            ) : null}
            comparisonTemporarilyUnavailable={
              comparisonUnavailableByExerciseId[exercise.id] ?? true
            }
            historyRevision={effectiveHistoryRevision}
            progress={
              guidance.exercises.find(
                (item) => item.sessionExerciseId === exercise.id,
              )!
            }
            expanded={expanded}
            equipmentDecision={equipmentPanel ? (
              equipmentSetupForcedOpen ? (
                <div
                  id={`equipment-setup-${exercise.id}`}
                  tabIndex={-1}
                  data-testid="exercise-equipment-setup"
                  data-ui-surface={
                    equipmentSetup?.decisionState === "ready"
                      ? "inset"
                      : "attention"
                  }
                  className={cn(
                    "border-t",
                    equipmentSetup?.decisionState === "ready"
                      ? "bg-[var(--surface-inset)]"
                      : "bg-[var(--surface-attention)]",
                  )}
                >
                  {equipmentPanel}
                </div>
              ) : expanded && equipmentSetup && (
                equipmentSetup.options.length > 1 || equipmentSetup.loadEntryMeaningChoices.length > 0
              ) ? (
                <details className="border-t text-sm" data-testid="change-equipment">
                  <summary className="min-h-11 cursor-pointer content-center px-3 py-2 font-medium text-primary [overflow-wrap:anywhere]">
                    Equipment · {equipmentSetup.currentEquipmentLabel ?? "Change setup"}
                    {equipmentSetup.currentAttachmentLabel && <> · {equipmentSetup.currentAttachmentLabel}</>}
                  </summary>
                  {equipmentPanel}
                </details>
              ) : (
                <div hidden aria-hidden="true">
                  {equipmentPanel}
                </div>
              )
            ) : null}
            equipmentReasonAvailable={
              equipmentSetup != null &&
              equipmentSetupMatches &&
              (equipmentSetup.decisionState === "unavailable" ||
                equipmentSetup.decisionState === "incompatible")
            }
            onToggle={() => {
              if (skipRecoveryExerciseId != null) {
                setExpandedId(skipRecoveryExerciseId);
                return;
              }
              if (activeGroupMemberIds.has(exercise.id)) {
                setCollapsedActiveGroupMemberState((current) => {
                  const next = current.groupId === activeGroupId
                    ? new Set(current.ids)
                    : new Set<string>();
                  if (
                    current.currentActionSessionExerciseId !==
                      currentActionSessionExerciseId &&
                    currentActionSessionExerciseId != null
                  ) {
                    next.delete(currentActionSessionExerciseId);
                  }
                  if (next.has(exercise.id)) next.delete(exercise.id);
                  else next.add(exercise.id);
                  return {
                    groupId: activeGroupId,
                    currentActionSessionExerciseId,
                    ids: next,
                  };
                });
                return;
              }
              exerciseDisclosureGenerationRef.current += 1;
              // An explicit disclosure choice owns this handoff. Consume any
              // queued automatic reveal so later reconciliation cannot undo
              // the owner's newer choice.
              previousCurrentActionIdRef.current = currentActionId;
              previousCurrentActionKindRef.current = currentActionKind;
              previousCurrentActionSessionExerciseIdRef.current =
                currentActionSessionExerciseId;
              if (activeRestAction && timer) {
                const destinationId = actionIdentity(currentStatusAction);
                setManualRestChoice(destinationId && expandedId !== exercise.id &&
                  currentActionSessionExerciseId !== exercise.id
                  ? { generationId: timer.generationId, destinationId }
                  : null);
              }
              setExpandedId(expandedId === exercise.id ? null : exercise.id);
            }}
            plateConfigs={safePlateConfigs}
            weightSetup={latestEquipmentEntry.has(exercise.id)
              ? equipmentLoadMeanings[exercise.id] && equipmentLoadMeanings[exercise.id] !== "legacy_unknown"
                ? "pending"
                : "checking"
              : updatingEquipment || equipmentSetup?.cableSetupChanged ? "checking" : "ready"}
            machineLoadConfig={
              safeEquipmentSetups[exercise.id]?.machineLoadConfig ?? null
            }
            cableLoadConfig={
              safeEquipmentSetups[exercise.id]?.cableLoadConfig ?? null
            }
            incrementals={props.incrementals}
            unit={props.unit}
            loadEntryMeaning={
              equipmentLoadMeanings[exercise.id] ??
              safeEquipmentSetups[exercise.id]?.loadEntryMeaning ??
              null
            }
            activeOccurrence={
              activeWorkoutViewModel.displayMode === "rest" &&
              explicitSetRecoveryOccurrence?.sessionExerciseId === exercise.id
                ? explicitSetRecoveryOccurrence
                : next?.loggable ?? null
            }
            preparationBlocker={(() => {
              const preparation = next?.preparation;
              return preparation
                ? {
                    blockerOccurrenceId: preparation.id,
                    blockerLabel: "preparation set",
                    blockerExerciseName:
                      plannedExerciseNameForOccurrence(preparation) ?? exercise.name,
                    blockerTargetId: `warmup-occurrence-${preparation.id}`,
                  }
                : null;
            })()}
            futureProgramRemoval={futureProgramRemovalOption({
              sourceProgramId: props.sourceProgramId,
              sourceDayLineageId: props.sourceDayLineageId,
              dayName: props.templateName,
              exercise,
            })}
            workingOccurrences={workingOccurrences}
            occurrenceMutationEntries={sessionOccurrenceEntries.filter(
              (entry) =>
                occurrences.some(
                  (occurrence) =>
                    occurrence.id === entry.occurrenceId &&
                    occurrence.sessionExerciseId === exercise.id,
                ),
            )}
            occurrenceRuntimeSaveStates={occurrenceRuntimeSaveStates}
            acknowledgedOccurrenceIds={acknowledgedOccurrenceIds}
            isCurrentExercise={
              activeWorkoutViewModel.displayMode === "rest"
                ? (explicitSetRecoveryOccurrence ?? currentOccurrence)
                    ?.sessionExerciseId === exercise.id
                : currentOccurrence?.sessionExerciseId === exercise.id
            }
            fixedPrimaryActionAvailable={
              currentSetFormId != null &&
              currentSetCommitOccurrence?.sessionExerciseId === exercise.id
            }
            nextActionLabel={
              guidance.currentAction?.kind === "working_set" &&
              guidance.currentAction.sessionExerciseId === exercise.id
                ? guidance.nextAction
                  ? guidance.nextAction.kind === "working_set"
                    ? `${guidance.nextAction.actualExerciseName} · ${guidance.nextAction.position.lowercaseLabel}`
                    : formatSessionGuidanceAction(guidance.nextAction)
                  : "No further unresolved work"
                : null
            }
            warmupResolved={exerciseWarmups.length > 0 && pendingWarmups.length === 0}
            groupContext={groupContextByExerciseId[exercise.id] ?? null}
            occurrenceChangesBlocked={
              sessionEquipmentEntries.some(
                (entry) => entry.sessionExerciseId === exercise.id,
              ) || (next != null && equipmentConfirmationBlocks(next.pending))
            }
            onSetRestored={(set) => {
              if (!runnerActiveRef.current) return;
              setExercises((current) => current.map((candidate) =>
                candidate.id === exercise.id
                  ? { ...candidate, sets: restoreAcknowledgedSet(candidate.sets, set) }
                  : candidate,
              ));
            }}
            onPatch={(patch) => {
              if (!runnerActiveRef.current) return;
              patchExercise(exercise.id, patch);
              const exerciseIdentityChanged = Object.hasOwn(
                patch,
                "exerciseId",
              );
              if (patch.modificationType === "skipped") {
                writeSkipRecovery(
                  window.sessionStorage,
                  skipRecoveryKey,
                  {
                    exerciseId: exercise.id,
                    pageTimeOrigin: window.performance.timeOrigin,
                    runnerInstanceId: skipRecoveryRunnerInstanceId,
                    reason: skipRecoveryReason(patch.skipReason),
                    phase: "pending",
                    expectedHistoryRevision: effectiveHistoryRevision,
                  },
                );
                setSkipConfirmationExerciseId(null);
                setSkipConfirmationError((current) =>
                  current?.exerciseId === exercise.id ? null : current,
                );
                setSkipRecoveryExerciseId(exercise.id);
                setExpandedId(exercise.id);
                setOccurrences((current) => current.map((occurrence) =>
                  occurrence.sessionExerciseId === exercise.id &&
                  occurrence.outcome === "pending"
                    ? {
                        ...occurrence,
                        outcome: "skipped",
                        outcomeReason: `exercise:${patch.skipReason ?? "other"}`,
                        revision: occurrence.revision + 1,
                        resolvedAt: new Date().toISOString(),
                      }
                    : occurrence,
                ));
              } else if (
                exerciseIdentityChanged &&
                patch.modificationType === "substituted"
              ) {
                clearSkipRecovery(exercise.id);
                setOccurrences((current) => current.map((occurrence) => {
                  if (occurrence.sessionExerciseId !== exercise.id) {
                    return occurrence;
                  }
                  if (
                    occurrence.kind === "exercise_warmup" &&
                    occurrence.outcome === "pending"
                  ) {
                    return {
                      ...occurrence,
                      outcome: "skipped",
                      outcomeReason: "exercise:substituted:optimistic",
                      revision: occurrence.revision + 1,
                      resolvedAt: new Date().toISOString(),
                    };
                  }
                  if (
                    occurrence.kind === "working_set" &&
                    occurrence.outcome === "skipped" &&
                    occurrence.outcomeReason?.startsWith("exercise:") &&
                    !occurrence.outcomeReason.startsWith(
                      "exercise:substituted:",
                    )
                  ) {
                    return {
                      ...occurrence,
                      outcome: "pending",
                      outcomeReason: null,
                      revision: occurrence.revision + 1,
                      resolvedAt: null,
                    };
                  }
                  return occurrence;
                }));
              } else if (
                exerciseIdentityChanged &&
                patch.modificationType === "as_planned"
              ) {
                setOccurrences((current) => current.map((occurrence) =>
                  occurrence.sessionExerciseId === exercise.id &&
                  occurrence.kind === "exercise_warmup" &&
                  occurrence.outcome === "skipped" &&
                  occurrence.outcomeReason?.startsWith(
                    "exercise:substituted:",
                  )
                    ? {
                        ...occurrence,
                        outcome: "pending",
                        outcomeReason: null,
                        revision: occurrence.revision + 1,
                        resolvedAt: null,
                      }
                    : occurrence,
                ));
              } else if (
                patch.modificationType === "as_planned" ||
                patch.modificationType === "substituted"
              ) {
                clearSkipRecovery(exercise.id);
                setOccurrences((current) => current.map((occurrence) =>
                  occurrence.sessionExerciseId === exercise.id &&
                  occurrence.outcome === "skipped" &&
                  occurrence.outcomeReason?.startsWith("exercise:") &&
                  !occurrence.outcomeReason.startsWith(
                    "exercise:substituted:",
                  )
                    ? {
                        ...occurrence,
                        outcome: "pending",
                        outcomeReason: null,
                        revision: occurrence.revision + 1,
                        resolvedAt: null,
                      }
                    : occurrence,
                ));
              }
            }}
            onQueueSet={(set, occurrence) =>
              queueSet(
                exercise,
                set,
                occurrence
                  ? restTimerSecondsAfterQueuedSet({
                      plannedRestSeconds:
                        guidance.actions.find(
                          (action) => action.occurrenceId === occurrence.id,
                        )?.restAfter.seconds ?? null,
                      pendingActionCount:
                        guidance.completion.pendingActions,
                    })
                  : exercise.restSec,
                occurrence,
              )
            }
            onPrepareSetLog={(occurrence) => {
              const restAfterSec = occurrence
                ? restTimerSecondsAfterQueuedSet({
                    plannedRestSeconds:
                      guidance.actions.find(
                        (action) => action.occurrenceId === occurrence.id,
                      )?.restAfter.seconds ?? null,
                    pendingActionCount: guidance.completion.pendingActions,
                  })
                : exercise.restSec;
              if (restAfterSec != null && restAfterSec > 0) primeRestCue();
            }}
            onAppendSet={(occurrenceId, expectedSetNo) =>
              handleAppendSet(exercise.id, occurrenceId, expectedSetNo)
            }
            onSkipSet={async ({ reason, reasonCode, note }, requestedOccurrence) => {
              const occurrence = requestedOccurrence ?? next?.pending;
              if (!occurrence) {
                return false;
              }
              const skipped = await applyOccurrenceMutation(
                occurrence,
                "skip",
                { reason, reasonCode, note },
              );
              if (skipped) toast.info("Set skip is saving.");
              return skipped;
            }}
            onRetryOccurrenceMutation={retryOccurrenceEntry}
            onDiscardOccurrenceMutation={discardOccurrenceEntry}
            onRetrySet={retrySet}
            onDiscardSet={discardSet}
            setOrderBlockers={setOrderBlockers}
            setReviewRequired={setReviewRequired}
            onRevealBlocker={revealOrderBlocker}
            onRefreshWorkout={() => void checkWorkout()}
            onHistoryRevisionChange={setHistoryRevision}
            onOpenCoach={() => openCoach(exercise.id)}
            onExplainInsight={(insight) => openCoach(exercise.id, insight)}
            onSkipRequestStart={(reason) => {
              skipUnconfirmedRef.current.delete(exercise.id);
              const pageTimeOrigin = window.performance.timeOrigin;
              skipRequestRunnerInstanceRef.current[exercise.id] =
                skipRecoveryRunnerInstanceId;
              writeSkipRecovery(
                window.sessionStorage,
                skipRecoveryKey,
                {
                  exerciseId: exercise.id,
                  pageTimeOrigin,
                  runnerInstanceId: skipRecoveryRunnerInstanceId,
                  reason,
                  phase: "pending",
                  expectedHistoryRevision: effectiveHistoryRevision,
                },
              );
              setSkipRecoveryExerciseId(exercise.id);
              setSkipConfirmationExerciseId(exercise.id);
              setSkipConfirmationError((current) =>
                current?.exerciseId === exercise.id ? null : current,
              );
              setExpandedId(exercise.id);
            }}
            onSkipRequestFailure={(reason) => {
              if (
                pageUnloadingRef.current ||
                !runnerActiveRef.current ||
                skipRequestRunnerInstanceRef.current[exercise.id] !==
                  skipRecoveryRunnerInstanceId
              ) {
                return false;
              }
              failSkipRecovery(
                exercise.id,
                reason,
                `Repbook did not confirm the ${skipRecoveryReasonLabel(reason)} skip. Review the exercise, then try again or return to the current set.`,
              );
              return true;
            }}
            skipConfirmationPending={
              skipConfirmationExerciseId === exercise.id
            }
            skipRecoverySettlementPending={
              skipRecoverySettlementPending &&
              skipRecoveryExerciseId === exercise.id
            }
            skipConfirmationError={
              skipConfirmationError?.exerciseId === exercise.id
                ? skipConfirmationError.message
                : null
            }
            onSkipConfirmationErrorDismiss={() =>
              returnFromUnconfirmedSkip(exercise)
            }
            onSkipComplete={() => {
              clearSkipRecovery(exercise.id);
              advanceAfterExercise(exercise.id);
            }}
            adjustIntent={
              adjustment?.exerciseId === exercise.id
                ? adjustment.intent
                : null
            }
            onAdjustIntentChange={(intent) =>
              setAdjustment(intent ? { exerciseId: exercise.id, intent } : null)
            }
          />
          {currentActionIsWorkingSet &&
          activeWorkoutViewModel.equipmentAttention.length > 0 &&
          currentOccurrence?.sessionExerciseId === exercise.id ? (
            <SessionPreparationPanel
              sessionId={props.sessionId}
              projection={sessionPreparation}
              hasAcknowledgedWork={hasWorkoutFlowStarted}
              continueTargetId={preparationTargetId}
              continueLabel={preparationContinueLabel}
              onContinue={continueFromPreparation}
            />
          ) : null}
          </div>
          );
        })}
      </ExerciseQueue>

      <AddWorkoutExercise
        ownerId={props.ownerId}
        sessionId={props.sessionId}
      />

      <section
        id="finish-workout"
        data-ui-surface="primary"
        className="ui-surface scroll-mt-4 p-4"
      >
        <p className="mb-3 text-center text-sm text-muted-foreground">
          {totalPerformed} set{totalPerformed === 1 ? "" : "s"} performed · {timing.reviewRequired
            ? `active time unavailable · wall clock ${elapsed}`
            : `active ${elapsed} · wall clock ${elapsed}`}
        </p>
        <Button
          type="button"
          variant="outline"
          className="mb-2 h-auto min-h-9 w-full whitespace-normal py-2"
          onClick={() => openCoach(null)}
        >
          <MessageSquareText className="size-4" /> Ask Coach about this workout
        </Button>
        <Button
          size="lg"
          className="w-full"
          onClick={() => setFinishOpen(true)}
        >
          <CheckCircle2 className="size-4" /> Finish workout
        </Button>
      </section>

      <Drawer open={finishOpen} onOpenChange={setFinishOpen}>
        <DrawerContent className="m-0 [--drawer-content-height:100dvh] [--drawer-content-max-height:100dvh] [border-radius:0] [&_button]:min-h-11 [&_button]:min-w-11 [&_textarea]:min-h-11">
          <DrawerHeader className="border-b pb-3 pt-[max(1rem,env(safe-area-inset-top))] text-left">
            <div className="flex items-start gap-3">
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="shrink-0"
                onClick={() => setFinishOpen(false)}
                aria-label="Back to workout"
              >
                <ArrowLeft className="size-5" />
              </Button>
              <div className="min-w-0">
                <DrawerTitle className="text-lg">Finish workout</DrawerTitle>
              </div>
            </div>
          </DrawerHeader>
          <div
            data-testid="finish-workout-scroll"
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4"
          >
            <div className="flex flex-col gap-3 pt-3">
            <DrawerDescription className="text-left">
              {plannedPerformed} of {totalPlanned} planned sets done. Wall clock {elapsed}.
              {extraPerformed > 0
                ? ` ${extraPerformed} extra set${extraPerformed === 1 ? "" : "s"} performed.`
                : ""}
              {workoutOnlyPerformed > 0
                ? ` ${workoutOnlyPerformed} workout-only set${workoutOnlyPerformed === 1 ? "" : "s"} performed.`
                : ""}
            </DrawerDescription>
            <div className="rounded-md border bg-muted/30 p-3 text-sm">
              <p>
                {nonPerformedSummary ? `${nonPerformedSummary}.` : "All planned sets are accounted for."}
              </p>
              {warmupOccurrences.length > 0 && (
                <p className="mt-1 text-xs text-muted-foreground">
                  Warm-up: {completedWarmups} of {warmupOccurrences.length} completed.
                </p>
              )}
              {groupRoundSummary.length > 0 && (
                <details className="mt-2 rounded-md border bg-background/70">
                  <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 rounded-md px-3 py-2 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2">
                    <span>Group-round details</span>
                    <span className="text-muted-foreground">
                      {groupRoundSummary.length} rounds
                    </span>
                  </summary>
                  <ul className="flex flex-col gap-1 border-t px-3 py-2 text-xs text-muted-foreground">
                    {groupRoundSummary.map((round) => (
                      <li key={round.key}>
                        {round.groupName}, round {round.round}: {round.completed} of {round.planned} performed
                        {round.skipped > 0 ? ` · ${round.skipped} skipped` : ""}
                        {round.pending > 0 ? ` · ${round.pending} still pending` : ""}
                        {round.abandoned > 0 ? ` · ${round.abandoned} abandoned` : ""}
                        {round.completedWithoutResult > 0
                          ? ` · ${round.completedWithoutResult} missing a saved result`
                          : ""}
                        {round.legacyUnknown > 0
                          ? ` · ${round.legacyUnknown} result unknown`
                          : ""}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
            {finishBlocked && (
              <div
                id="finish-unsaved-details"
                tabIndex={-1}
                role="region"
                aria-label="Unsaved workout recovery"
                className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-950 dark:text-amber-100"
              >
                <p role="alert" className="font-medium">
                  {skipConfirmationExerciseId != null
                    ? "Repbook is confirming an exercise skip. Set logging and Finish remain paused until the saved workout state is known."
                    : skipConfirmationError?.exerciseId === skipRecoveryExerciseId
                      ? "Repbook could not confirm the exercise skip. Review that exercise, retry the skip, or return to the current set before finishing."
                      : skipRecoveryExerciseId != null
                        ? "Resolve the skipped exercise by replacing it or continuing without a replacement before finishing."
                    : appendRecoveryMarker != null
                      ? "The extra set has not been confirmed yet. Reload to check before finishing."
                    : failedSetEntries.length > 0
                    ? `${failedSetEntries.length} ${failedSetEntries.length === 1 ? "set failed" : "sets failed"} to save. Your recorded ${failedSetEntries.length === 1 ? "attempt is" : "attempts are"} still on this device.`
                    : sessionOccurrenceEntries.length > 0
                      ? `${sessionOccurrenceEntries.length} workout-item ${sessionOccurrenceEntries.length === 1 ? "device copy is" : "device copies are"} waiting to save.`
                    : workoutSaveQueueMessage({
                        // Equipment guidance no longer blocks finishing, so it is
                        // excluded from this blocking message and shown separately.
                        equipmentError: null,
                        occurrenceError: null,
                        setError: null,
                        occurrenceCount: sessionOccurrenceEntries.length,
                        occurrenceQuarantineCount: 0,
                        equipmentCount: 0,
                        equipmentQuarantineCount: 0,
                        setCount: sessionEntries.length,
                        setQuarantineCount: 0,
                      })}
                </p>
                {guidance.currentAction && sessionEntries.length > 0 && (
                  <div className="mt-3 rounded-md border border-amber-700/25 bg-background/70 p-3 text-foreground">
                    <p className="text-xs font-semibold uppercase tracking-[0.1em] text-muted-foreground">
                      Workout order currently requires
                    </p>
                    <p className="mt-1 font-medium">
                      {formatSessionGuidanceAction(guidance.currentAction)}
                    </p>
                    <Button
                      type="button"
                      className="mt-3 w-full"
                      onClick={revealCurrentWorkoutAction}
                    >
                      Go to required action
                    </Button>
                  </div>
                )}
                {sessionEntries.length > 0 && (
                  <ul className="mt-3 flex flex-col gap-2">
                    {sessionEntries.map((entry) => (
                      <li
                        key={entry.clientKey}
                        id={`finish-set-${entry.clientKey}`}
                        tabIndex={-1}
                        className="rounded-md border border-amber-700/25 bg-background/70 p-3 text-foreground"
                      >
                        <p className="font-medium">
                          {entry.exerciseName} · Set {entry.setNo}
                        </p>
                        <p className="mt-1 break-words text-sm">
                          {formatRetainedMeasurement(entry)}{formatRetainedContext(entry)}
                        </p>
                        {unmatchedSetCopy === entry.clientKey && (
                          <p className="mt-1 text-sm">
                            This copy has no visible set in the workout. Check the recorded details here.
                          </p>
                        )}
                        <p className="mt-1 text-xs text-muted-foreground">
                          {entry.status === "needs_attention"
                            ? "Save failed — copy kept on this device"
                            : "Waiting to save"}
                        </p>
                        {entry.lastError && (
                          <p className="mt-2 text-sm text-destructive">
                            {entry.lastError}
                          </p>
                        )}
                        {entry.orderBlocker && (
                          <p className="mt-2 text-sm font-medium">
                            Required first: {entry.orderBlocker.label}. Retry
                            unlocks after that exact action is completed or skipped.
                          </p>
                        )}
                        <div className="mt-3 flex flex-col gap-2 min-[420px]:flex-row">
                          {entry.orderBlocker ? (
                            <Button
                              type="button"
                              className="flex-1"
                              disabled={
                                workoutSetOrderBlockerTargetId(
                                  entry.orderBlocker,
                                ) == null
                              }
                              onClick={() =>
                                workoutSetOrderBlockerTargetId(
                                  entry.orderBlocker!,
                                ) &&
                                revealOrderBlocker(
                                  workoutSetOrderBlockerTargetId(
                                    entry.orderBlocker!,
                                  )!,
                                )
                              }
                            >
                              Go to required action
                            </Button>
                          ) : entry.status === "needs_attention" &&
                            entry.reviewRequired !== "stale_occurrence" ? (
                            <Button
                              type="button"
                              variant="outline"
                              className="flex-1"
                              onClick={() => void retrySet(entry.clientKey)}
                            >
                              Retry save
                            </Button>
                          ) : null}
                          {unmatchedSetCopy !== entry.clientKey && (
                            <Button
                              type="button"
                              variant="outline"
                              className="flex-1"
                              onClick={() => revealUnsavedSet(entry)}
                            >
                              Review device copy
                            </Button>
                          )}
                          {entry.status === "needs_attention" && (
                            <Button
                              type="button"
                              variant="ghost"
                              className="flex-1 text-destructive"
                              onClick={() => void discardSet(entry.clientKey)}
                            >
                              Discard device copy
                            </Button>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
                {sessionOccurrenceEntries.length > 0 && (
                  <ul className="mt-3 flex flex-col gap-2">
                    {sessionOccurrenceEntries.map((entry) => (
                      <li
                        key={entry.clientKey}
                        id={`finish-change-${entry.clientKey}`}
                        tabIndex={-1}
                        className="rounded-md border border-amber-700/25 bg-background/70 p-3 text-foreground"
                      >
                        <p className="font-medium">{entry.label}</p>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {entry.operation === "complete"
                            ? "Mark done"
                            : entry.operation === "skip"
                              ? "Skip"
                              : entry.operation === "restore"
                                ? "Restore"
                                : "Update note"}
                          {entry.status === "needs_attention"
                            ? " · Save failed — copy kept on this device"
                            : " · Waiting to save"}
                        </p>
                        {entry.lastError && (
                          <p className="mt-2 text-sm text-destructive">
                            {entry.lastError}
                          </p>
                        )}
                        <div className="mt-3 flex flex-col gap-2 min-[420px]:flex-row">
                          {entry.status === "needs_attention" && (
                            <Button
                              type="button"
                              variant="outline"
                              className="flex-1"
                              onClick={() => retryOccurrenceEntry(entry)}
                            >
                              Retry save
                            </Button>
                          )}
                          <Button
                            type="button"
                            variant="ghost"
                            className="flex-1 text-destructive"
                            onClick={() => discardOccurrenceEntry(entry)}
                          >
                            Discard device copy
                          </Button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            {unreadableRecordedCopiesPending && (
              <p className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-950 dark:text-amber-100">
                Some unsaved work could not be matched to a workout. Close Finish and check the unsaved copies before finishing, so nothing is lost.
              </p>
            )}
            {foreignDeviceCopiesPending && (
              <p className="rounded-md border border-sky-500/40 bg-sky-500/10 p-3 text-sm text-sky-950 dark:text-sky-100">
                Repbook also found an identified device copy for another
                workout or account. It does not block Finish and will not be
                deleted here. Review it separately under the device-copy tray.
              </p>
            )}
            {equipmentGuidancePending && (
              <p className="rounded-md border border-muted-foreground/25 bg-muted/40 p-3 text-sm text-muted-foreground">
                An equipment choice is still saving. You can finish now; it
                only affects suggestions for future sets and will keep trying
                in the background.
              </p>
            )}
            {unreadableFinish && (
              <div id="unreadable-finish" tabIndex={-1} className="rounded-lg border p-3 text-sm">
                <p>Reload to check your finish details. Your saved sets are unchanged.</p>
                {unreadableFinish.raw != null && (
                  <FinishCopyRemoval
                    storageKey={unreadableFinish.key ?? finishRecoveryKey}
                    raw={unreadableFinish.raw}
                    onRemoved={() => {
                      finishRaw.current = null;
                      setUnreadableFinish(null);
                    }}
                  />
                )}
              </div>
            )}
            {!timingFirst && finishReasonField}
            <ActiveWorkoutTimingReview
              wallClockLabel={elapsed}
              wallClockSeconds={timing.wallClockSeconds}
              reviewRequired={timingNeedsReview}
              choice={effectiveDurationChoice}
              ownerReportedMinutes={ownerReportedMinutes}
              readOnly={finishing || finishRecoveryCommand != null}
              retryPending={finishRecoveryCommand != null && !finishing && !finishConflictDetected}
              onChoiceChange={(choice) => {
                setDurationChoice(choice);
                setFinishError(null);
              }}
              onOwnerReportedMinutesChange={(value) => {
                setOwnerReportedMinutes(value);
                setFinishError(null);
              }}
            />
            {timingFirst && finishReasonField}
            {finishError && (
              <div id="finish-conflict-details" tabIndex={-1} className="space-y-3 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
                <p role="alert">{finishError}</p>
                {finishConflictDetected && (
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => router.push(`/history/${props.sessionId}`)}
                    >
                      Review saved workout
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => {
                        const stillCurrent = captureDeviceSession();
                        void withOutboxLock(() => {
                          if (!stillCurrent()) return;
                          if (!writeFinishRecovery(window.localStorage, finishRecoveryKey, finishRaw.current, null)) {
                            setFinishError("The copy on this device changed. Reload to review it.");
                            return;
                          }
                          finishRaw.current = null;
                          router.replace(`/history/${props.sessionId}`);
                        });
                      }}
                    >
                      Discard unsaved change
                    </Button>
                  </div>
                )}
              </div>
            )}
            <details className="rounded-lg border bg-background">
              <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 rounded-lg px-3 py-2 font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2">
                <span>Optional note and fatigue</span>
                <span className="text-xs text-muted-foreground">
                  {finishNoteTooLong ? "Over limit" : finishNote.trim() || fatigue != null ? "Added" : "Skip if not useful"}
                </span>
              </summary>
              <div className="space-y-4 border-t p-3">
                <Textarea
                  id="finish-note"
                  className="max-h-40 overflow-y-auto"
                  aria-label="Session note (optional)"
                  aria-describedby="finish-note-count"
                  aria-invalid={finishNoteTooLong}
                  placeholder="Session note (optional) — how did it go?"
                  value={finishNote}
                  onChange={(e) => setFinishNote(e.target.value)}
                  rows={2}
                  disabled={finishRecoveryCommand != null || finishing}
                />
                <p id="finish-note-count" className="text-xs text-muted-foreground">
                  {finishNote.length.toLocaleString("en-CA")} / 2,000 characters
                </p>
                <div>
                  <p
                    id={fatigueLabelId}
                    className="mb-2 text-sm text-muted-foreground"
                  >
                    Overall fatigue
                  </p>
                  <div
                    role="group"
                    aria-labelledby={fatigueLabelId}
                    className="flex gap-2"
                  >
                    {[1, 2, 3, 4, 5].map((n) => (
                      <Button
                        key={n}
                        variant={fatigue === n ? "default" : "outline"}
                        size="touch"
                        className="flex-1"
                        aria-pressed={fatigue === n}
                        disabled={finishRecoveryCommand != null || finishing}
                        onClick={() => setFatigue(fatigue === n ? null : n)}
                      >
                        {n}
                      </Button>
                    ))}
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    1 = fresh · 5 = wiped out
                  </p>
                </div>
              </div>
            </details>
            </div>
          </div>
          <DrawerFooter className="max-h-[48dvh] overflow-y-auto overscroll-contain border-t bg-popover pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
            {finishBlocker && (
              <div id="finish-save-blocker" className="flex flex-wrap items-center justify-between gap-x-2 text-sm" role="status">
                <p>{finishBlocker.message}</p>
                {finishBlocker.target && (
                  <Button type="button" variant="link" size="touch" className="max-w-full px-0" onClick={() => {
                    const target = document.getElementById(finishBlocker.target!);
                    if (target?.id === "finish-note") {
                      const section = target.closest("details");
                      if (section) section.open = true;
                    }
                    target?.scrollIntoView({ block: "start", behavior: activeWorkoutScrollBehavior() });
                    target?.focus({ preventScroll: true });
                  }}>
                    Review required step
                  </Button>
                )}
              </div>
            )}
            <Button
              onClick={handleFinish}
              disabled={finishBlocker != null}
              aria-describedby={finishBlocker ? "finish-save-blocker" : undefined}
              size="lg"
            >
              {finishing ? "Saving workout…" : "Save workout"}
            </Button>
            <div className="border-t pt-2">
            <ActiveWorkoutDiscard
              ownerId={props.ownerId}
              sessionId={props.sessionId}
              sessionName={props.templateName}
              triggerLabel="Discard workout"
              onDiscardingChange={setDiscarding}
              onBeforeDiscard={() =>
                clearMatchingRestTimer()
              }
            />
            </div>
          </DrawerFooter>
        </DrawerContent>
      </Drawer>

      <LiveCoachDrawer
        open={coachOpen}
        onOpenChange={setCoachOpen}
        ownerId={props.ownerId}
        sessionId={props.sessionId}
        context={
          coachExerciseId
            ? {
                sessionExerciseId: coachExerciseId,
                exerciseName:
                  shownExercises.find((exercise) => exercise.id === coachExerciseId)?.name ??
                  "Exercise",
              }
            : null
        }
        initialMessages={props.coachMessages}
        exerciseNames={Object.fromEntries(
          shownExercises.map((exercise) => [exercise.id, exercise.name])
        )}
        activeRestTimerSeconds={restRemainingSec}
        draft={coachDraft}
      />
      {restTimerHydrated && (
        <WorkoutStatusBar
          action={currentStatusAction}
          exercise={currentActionExercise}
          timer={timer}
          restRemainingSec={restRemainingSec}
          restAlertPreference={restAlertPreference}
          restSoundState={restSoundState}
          onEnableRestSound={() => {
            primeRestCue();
            const preference = readRestAlertPreference(window.localStorage);
            void ensureRestAudio(preference, { verifyProgress: true }).then(() => {
              if (document.visibilityState === "visible") requestRestCue("10", preference);
            });
          }}
          restDestinationLabel={
            extraRestDestinationLabel ?? activeWorkoutViewModel.rest?.destinationLabel ?? null
          }
          restResumeLabel={
            restResumeAction == null
              ? null
              : formatSessionGuidanceAction(restResumeAction)
          }
          onShowCurrent={() => {
            revealCurrentWorkoutAction();
          }}
          currentWorkingSetRevealed={
            currentStatusAction?.kind !== "working_set" ||
            currentWorkingSetRevealed
          }
          currentSetFormId={currentSetFormId}
          currentSetBlocker={currentSetBlocker}
          onPrimaryAction={() => {
            if (currentStatusAction?.kind === "working_set" && currentWorkingExercise && currentSetBlocker) {
              switch (currentSetBlocker.kind) {
                case "exercise_skip":
                  revealSkippedExerciseRecovery();
                  return;
                case "preparation":
                  revealOrderBlocker(currentSetBlocker.targetId);
                  return;
                case "failed_set": {
                  const entry = failedSetEntries.find((copy) => copy.clientKey === currentSetBlocker.clientKey);
                  if (entry) revealUnsavedSet(entry);
                  return;
                }
                case "replace_equipment":
                  revealExerciseCard(currentWorkingExercise.id);
                  setAdjustment({ exerciseId: currentWorkingExercise.id, intent: "replace_equipment" });
                  return;
                case "measurement":
                case "complete_setup":
                case "check_equipment":
                case "choose_equipment": {
                  const target = currentSetBlocker.kind === "measurement"
                    ? document.getElementById(actionTargetId(currentStatusAction))
                    : document.getElementById(`equipment-setup-${currentWorkingExercise.id}`);
                  if (!target) {
                    revealCurrentWorkoutAction();
                    return;
                  }
                  const selector = currentSetBlocker.kind === "measurement"
                    ? "[data-workout-measurement-error]"
                    : currentSetBlocker.kind === "complete_setup"
                      ? '[data-testid="complete-equipment-setup"]'
                      : currentSetBlocker.kind === "check_equipment"
                        ? "button:not([disabled])"
                        : "select:not([disabled])";
                  const field = target.querySelector<HTMLElement>(selector) ?? target;
                  revealWorkoutTarget(field, activeWorkoutScrollBehavior());
                  field.focus({ preventScroll: true });
                  return;
                }
              }
            }
            if (
              currentStatusAction != null &&
              currentStatusAction.kind !== "working_set" &&
              currentStatusAction.kind !== "rest"
            ) {
              const target = document.getElementById(
                actionTargetId(currentStatusAction),
              );
              const warmup = target?.querySelector<HTMLButtonElement>(
                '[role="checkbox"][aria-checked="false"]',
              );
              if (warmup && !warmup.disabled) warmup.click();
              else revealCurrentWorkoutAction();
              return;
            }
            revealCurrentWorkoutAction();
          }}
          checkingExerciseSkip={
            (skipConfirmationExerciseId ??
              (skipRecoverySettlementPending
                ? skipRecoveryExerciseId
                : null)) == null
              ? null
              : shownExercises.find(
                  (exercise) => exercise.id === (
                    skipConfirmationExerciseId ?? skipRecoveryExerciseId
                  ),
                )?.name ?? "exercise"
          }
          recoveringSkippedExercise={
            skipConfirmationExerciseId != null ||
            skipRecoverySettlementPending ||
            skipRecoveryExerciseId == null
              ? null
              : shownExercises.find(
                  (exercise) => exercise.id === skipRecoveryExerciseId,
                )?.name ?? "exercise"
          }
          skippedExerciseRecoveryFailed={
            skipRecoveryExerciseId != null &&
            skipConfirmationError?.exerciseId === skipRecoveryExerciseId
          }
          onResolveSkippedExercise={revealSkippedExerciseRecovery}
          onRestAdjust={adjustRest}
          onRestSkip={skipRest}
          onRestContinue={
            timer?.completionContext === "while_away" && !pageVisible
              ? null
              : continueRest
          }
          onAddNote={openContextualNoteComposer}
          onFinish={() => setFinishOpen(true)}
          finishReady={guidance.currentAction == null && !finishBlocked}
          pendingPlannedCount={pendingPlannedOccurrences}
        />
      )}
      {(() => {
        if (!occurrenceAction) return null;
        const occurrence = occurrences.find(
          (candidate) => candidate.id === occurrenceAction.occurrenceId,
        );
        if (!occurrence) return null;
        const exerciseName = plannedExerciseNameForOccurrence(occurrence);
        const itemLabel = [exerciseName, occurrence.label ?? "warm-up item"]
          .filter(Boolean)
          .join(": ");
        return (
          <OccurrenceMutationDialog
            key={`${occurrence.id}:${occurrenceAction.mode}:${occurrence.outcomeNote ?? ""}`}
            open
            onOpenChange={(open) => {
              if (!open) setOccurrenceAction(null);
            }}
            mode={occurrenceAction.mode}
            itemLabel={itemLabel}
            initialNote={occurrence.outcomeNote}
            onConfirm={({ reason, reasonCode, note }) =>
              applyOccurrenceMutation(
                occurrence,
                occurrenceAction.mode === "skip" ? "skip" : "note",
                { reason, reasonCode, note },
              )
            }
          />
        );
      })()}
    </main>
  );
}
