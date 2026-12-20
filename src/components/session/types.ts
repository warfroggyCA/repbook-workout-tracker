import type { WorkoutRehearsalSource } from "@/services/workout-rehearsal-source";
import type { FroggyFormDemo } from "@/lib/froggy-form-demo";
import type { PlateMathConfig, IncrementalLoadConfig } from "@/engine/plate-math";
import type { RoutineWarmupSet } from "@/db/schema/user";
import type { LiveCoachMessage } from "@/services/live-coaching";
import type { ExerciseMediaPreview } from "@/lib/exercise-discovery";
import type { LoadUnit } from "@/lib/units";
import type { WorkoutSetLoadEntryMeaning } from "@/lib/workout-set-outbox";
import type { MachineLoadConfig } from "@/engine/machine-load-math";
import type { CableLoadConfig } from "@/engine/cable-load-selection";
import type { PerformedMetricType } from "@/lib/set-metric-semantics";
import type {
  LimitationCause,
  SetPainContext,
  TechniqueIssue,
} from "@/lib/set-exception-context";
import type { PreviousComparableSetResult } from "@/services/previous-comparable-sets";
import type { SessionPreparationEquipmentProjection } from "@/lib/session-equipment-requirements";
import type { ActiveSetVersionEvidence } from "@/lib/active-set-version-evidence";
import type { ExerciseAlternativeReason } from "@/lib/exercise-alternatives";

export type LoggedSet = {
  id: string;
  clientKey: string | null;
  /** Exact planned action owned by an optimistic device command. */
  occurrenceId?: string | null;
  setNo: number;
  /** Performed setup, never inferred from the currently selected equipment. */
  performedSemanticsVersion?: number | null;
  performedLoadType?: string | null;
  performedLoadSemantics?: string | null;
  performedExerciseId?: string;
  equipmentSnapshotId?: string | null;
  loadEntryMeaning?: string | null;
  /** Derived for this render only. Never written to the set or its outbox. */
  matchesCurrentSetup?: boolean;
  weight: number | null;
  weightUnit: LoadUnit | null;
  reps: number | null;
  metricType?: PerformedMetricType;
  distanceKm?: number | null;
  durationSeconds?: number | null;
  rpe: number | null;
  rir?: number | null;
  techniqueIssue?: TechniqueIssue | null;
  limitationCause?: LimitationCause | null;
  pain?: SetPainContext | null;
  note: string | null;
  correctionCount?: number;
  saveState?: "pending" | "saving" | "retrying" | "failed" | "saved";
  lastError?: string | null;
};

export type SetAcknowledgementReceipt = {
  sessionExerciseId: string;
  exerciseName: string;
  metricType: PerformedMetricType;
  set: LoggedSet;
};

export type SessionExerciseData = {
  formDemo?: FroggyFormDemo | null;
  id: string;
  exerciseId: string;
  /** Stable Program-slot identity retained when this workout was started. */
  sourceSlotLineageId?: string | null;
  name: string;
  family: string | null;
  loadType: string;
  loadSemantics: string;
  metricType?: PerformedMetricType;
  movementPattern: string;
  orderIdx: number;
  supersetKey: string | null;
  restSec: number;
  modificationType: "as_planned" | "substituted" | "added" | "skipped";
  skipReason: string | null;
  substitutedForExerciseId: string | null;
  substitutionReason: ExerciseAlternativeReason | null;
  substitutedAt: string | null;
  plannedExerciseName: string | null;
  targetSets: number | null;
  timedPrescription?: import("@/lib/program-document").TimedPrescription | null;
  targetRepsMin: number | null;
  targetRepsMax: number | null;
  targetLoad: number | null;
  targetLoadUnit: LoadUnit | null;
  notes: string | null;
  warmupNotes: string | null;
  warmupSets: RoutineWarmupSet[];
  preparationReference?: string[];
  setNotes: Array<string | null>;
  cautionBodyParts: string[];
  media: ExerciseMediaPreview | null;
  sets: LoggedSet[];
  /** Immutable correction and restore evidence keyed by saved set id. */
  versionEvidenceBySetId?: Readonly<Record<string, ActiveSetVersionEvidence>>;
  previousComparable?: PreviousComparableSetResult;
  last: {
    dateISO: string;
    sets: Array<{
      weight: number | null;
      weightUnit: LoadUnit | null;
      reps: number;
      rpe: number | null;
    }>;
  } | null;
};

export type SessionEquipmentOption = {
  key: string;
  cableRevision?: string;
  equipmentItemId: string;
  equipmentLabel: string;
  attachmentItemId: string | null;
  attachmentLabel: string | null;
  guidance: string | null;
  loadEntryMeaning?: Exclude<WorkoutSetLoadEntryMeaning, "legacy_unknown"> | null;
  loadEntryMeaningChoices?: Array<"per_stack" | "combined_stacks">;
};

export type SessionEquipmentSetup = {
  /** Exercise and target identity used to calculate every setup guidance string. */
  sourceExerciseId: string;
  sourceTargetLoad: number | null;
  sourceTargetLoadUnit: LoadUnit | null;
  exact: boolean;
  /** Current, owner-scoped action state; never reused as historical cause evidence. */
  decisionState:
    | "ready"
    | "configuration_incomplete"
    | "unavailable"
    | "incompatible";
  status: "available" | "unavailable";
  /** Exact saved items that match the exercise but still lack required setup facts. */
  configurationIssues?: Array<{
    equipmentItemId: string;
    equipmentLabel: string;
    missingFields: string[];
  }>;
  selectionRequired: boolean;
  currentSnapshotId: string | null;
  currentEquipmentLabel: string | null;
  currentAttachmentLabel: string | null;
  currentGuidance: string | null;
  currentGuidanceByLoadEntryMeaning: Partial<
    Record<"per_stack" | "combined_stacks", string>
  >;
  currentSelectionAvailable: boolean;
  cableSetupChanged?: boolean;
  loadEntryMeaning: Exclude<WorkoutSetLoadEntryMeaning, "legacy_unknown"> | null;
  loadEntryMeaningChoices: Array<"per_stack" | "combined_stacks">;
  /** Immutable current-session machine geometry used by live set guidance. */
  machineLoadConfig?: MachineLoadConfig | null;
  cableLoadConfig?: CableLoadConfig | null;
  options: SessionEquipmentOption[];
};

export type SessionOccurrenceData = {
  id: string;
  sessionExerciseId: string | null;
  kind: "day_warmup" | "exercise_warmup" | "working_set";
  origin: "planned" | "ad_hoc" | "imported" | "legacy";
  sequenceIdx: number;
  kindOrdinal: number;
  label: string | null;
  plannedExerciseId: string | null;
  plannedNote: string | null;
  plannedRepsMin: number | null;
  plannedRepsMax: number | null;
  plannedLoad: number | null;
  plannedLoadUnit: LoadUnit | null;
  plannedLoadPercent: number | null;
  plannedLoadText: string | null;
  plannedRestSec: number | null;
  groupSnapshotId: string | null;
  groupRound: number | null;
  groupMemberOrderIdx: number | null;
  outcome: "pending" | "completed" | "skipped" | "abandoned" | "legacy_unrecorded";
  outcomeReason: string | null;
  outcomeNote: string | null;
  revision: number;
  resolvedAt: string | null;
  completedSetId: string | null;
};

export type SessionExerciseGroupData = {
  id: string;
  name: string;
  plannedRounds: number | null;
  memberCount: number | null;
  orderIdx: number;
};

export type SessionRunnerProps = {
  rehearsalSource?: WorkoutRehearsalSource | null;
  ownerId: string;
  sessionId: string;
  historyRevision: number;
  templateName: string;
  /** Stable Program/day identities retained when this workout was started. */
  sourceProgramId?: string | null;
  sourceDayLineageId?: string | null;
  dayWarmupNotes: string | null;
  dayPreparationReference?: string[];
  occurrences: SessionOccurrenceData[];
  exerciseGroups: SessionExerciseGroupData[];
  startedAtISO: string;
  initialWallClockSeconds?: number;
  initialTimingReviewRequired?: boolean;
  /** Opens the finish drawer at the timing-review step after stale recovery. */
  initialTimingReviewOpen?: boolean;
  exercises: SessionExerciseData[];
  /** keyed by session exercise id; never by broad load type. */
  plateConfigs: Record<string, PlateMathConfig>;
  equipmentSetups: Record<string, SessionEquipmentSetup>;
  /** Separate evidence for explicitly combined cable loads, keyed by slot. */
  previousCombinedByExercise?: Record<string, PreviousComparableSetResult>;
  /** Server-derived from retained exercise requirements and saved inventory. */
  sessionPreparation: SessionPreparationEquipmentProjection;
  /** keyed by loadType: "dumbbell" | "kettlebell" */
  incrementals: Record<string, IncrementalLoadConfig>;
  unit: LoadUnit;
  coachMessages: LiveCoachMessage[];
};
