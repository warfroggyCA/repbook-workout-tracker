"use client";

import { useContext, useEffect, useMemo, useState } from "react";
import { NoteComposerOpen } from "@/components/contextual-notes/composer-state";
import { captureDeviceSession } from "@/lib/device-session";
import { sessionEquipmentSetupMatchesExercise } from "@/lib/session-guidance";
import { pendingEquipmentComparison, type EquipmentComparisonTarget } from "@/lib/session-runner";
import type { SessionEquipmentGuidance } from "@/services/session-equipment-guidance";
import type { SessionRunnerProps } from "./types";

type Targets = Record<string, EquipmentComparisonTarget>;
type Source = Pick<SessionEquipmentGuidance, "equipmentSetups" | "occurrences">;

function stillWaiting(source: Source, targets: Targets) {
  return Object.fromEntries(Object.entries(targets).filter(([id, pending]) =>
    pendingEquipmentComparison({
      sessionExerciseId: id,
      serverSnapshotId: source.equipmentSetups[id]?.currentSnapshotId ?? null,
      serverOccurrences: source.occurrences,
      pending,
    }) != null,
  ));
}

function matchesComparison(
  previous: SessionEquipmentGuidance["previousComparableByExercise"][string] | undefined,
  exercise: SessionRunnerProps["exercises"][number],
  meaning?: "per_stack" | "combined_stacks",
) {
  return previous?.currentSessionExerciseId === exercise.id &&
    ((previous.status === "unavailable" && previous.reason !== "current_exercise_unavailable") ||
      (previous.status === "available" && previous.exerciseId === exercise.exerciseId &&
        Array.isArray(previous.sets) && !!previous.source && !!previous.semantics &&
        (meaning == null || previous.semantics.loadEntryMeaning === meaning)));
}

// Treat an older deployment, an interrupted read or a changed workout as
// unknown. Never infer an equipment choice from a label or a queued edit.
export function matchesEquipmentRead(
  source: SessionRunnerProps,
  targets: Targets,
  guidance: SessionEquipmentGuidance,
) {
  if (guidance?.sessionId !== source.sessionId || guidance.unit !== source.unit ||
      guidance.historyRevision !== source.historyRevision ||
      !Array.isArray(guidance.occurrences) || !guidance.equipmentSetups ||
      !guidance.plateConfigs || !guidance.incrementals || !guidance.previousComparableByExercise ||
      Object.keys(guidance.exerciseIds ?? {}).length !== source.exercises.length) return false;
  const rows = new Map(guidance.occurrences.map((row) => [row.id, row]));
  if (rows.size !== guidance.occurrences.length || !source.occurrences.every((row) => {
    const next = rows.get(row.id);
    return next?.sessionExerciseId === row.sessionExerciseId &&
      Number.isSafeInteger(next.revision) && next.revision >= row.revision;
  })) return false;
  if (!Object.entries(targets).every(([id, target]) =>
    target.occurrenceStates.every((row) => {
      const next = rows.get(row.id);
      return next?.sessionExerciseId === id && next.revision >= row.revision;
    }),
  )) return false;
  return source.exercises.every((exercise) => {
    const setup = guidance.equipmentSetups[exercise.id];
    if (guidance.exerciseIds[exercise.id] !== exercise.exerciseId ||
        (setup == null ? !!source.equipmentSetups[exercise.id] : (
          !sessionEquipmentSetupMatchesExercise(exercise, setup) ||
          !Array.isArray(setup.options) || !Array.isArray(setup.loadEntryMeaningChoices)
        ))) return false;
    const dual = setup?.currentSnapshotId != null && setup.loadEntryMeaningChoices.includes("combined_stacks");
    const combined = guidance.previousCombinedByExercise?.[exercise.id];
    return matchesComparison(guidance.previousComparableByExercise[exercise.id], exercise, dual ? "per_stack" : undefined) &&
      (dual ? matchesComparison(combined, exercise, "combined_stacks") : combined == null);
  }) && Object.keys(stillWaiting(guidance, targets)).length === 0;
}

// A later selection can supersede the broadcast before this read completes.
// Use its pending revision for the next set, leaving all actual outcomes and
// queued local mutations to the normal occurrence reconciliation.
export function equipmentOccurrenceRevisions(
  server: SessionRunnerProps["occurrences"],
  guidance?: SessionEquipmentGuidance,
) {
  if (!guidance) return server;
  const observed = new Map(guidance.occurrences.map((row) => [row.id, row]));
  return server.map((row) => {
    const next = observed.get(row.id);
    return row.outcome === "pending" && next?.outcome === "pending" &&
        row.sessionExerciseId === next.sessionExerciseId && next.revision > row.revision
      ? { ...row, revision: next.revision }
      : row;
  });
}

// The saving tab normally gets all of this in the selection action response.
// A tab still waiting for an acknowledgement needs a read, never router.refresh():
// an interrupted RSC refresh falls back to a full document navigation.
export function useSessionEquipment(
  source: SessionRunnerProps,
  acknowledgements: Targets,
  canRefresh: boolean,
  automaticSetupPending: boolean,
) {
  const noteOpen = useContext(NoteComposerOpen);
  const [read, setRead] = useState<{
    base: SessionRunnerProps["equipmentSetups"];
    guidance: SessionEquipmentGuidance;
  }>();
  const [failed, setFailed] = useState<Targets>();
  const [attempt, setAttempt] = useState(0);
  const guidance = read?.base === source.equipmentSetups ? read.guidance : undefined;
  const occurrences = useMemo(
    () => equipmentOccurrenceRevisions(source.occurrences, guidance),
    [source.occurrences, guidance],
  );
  const equipmentSetups = guidance?.equipmentSetups ?? source.equipmentSetups;
  const equipmentOccurrences = guidance?.occurrences ?? source.occurrences;
  const targets = useMemo(
    () => stillWaiting({ equipmentSetups, occurrences: equipmentOccurrences }, acknowledgements),
    [equipmentSetups, equipmentOccurrences, acknowledgements],
  );
  useEffect(() => {
    if (noteOpen || !canRefresh || !Object.keys(targets).length) return;
    const current = captureDeviceSession();
    const controller = new AbortController();
    let stopped = false;
    let deadline: number | undefined;
    // On Start, auto-selected exercises save in order. Coalesce adjacent
    // acknowledgements into one read. A slow or blocked sibling must never
    // hold a confirmed setup indefinitely. Retries use the normal delay.
    const delay = automaticSetupPending ? 500 : 150;
    const timer = window.setTimeout(async () => {
      if (!current() || !navigator.onLine) return;
      deadline = window.setTimeout(() => controller.abort(), 12_000);
      try {
        const params = new URLSearchParams({
          sessionId: source.sessionId, revision: String(source.historyRevision),
        });
        const response = await fetch(`/api/session/equipment?${params}`, {
          cache: "no-store", redirect: "error", signal: controller.signal,
        });
        const result = response.ok ? await response.json() : null;
        if (stopped || !current()) return;
        if (!controller.signal.aborted && result?.ok === true &&
            matchesEquipmentRead(source, targets, result.guidance)) {
          setRead({ base: source.equipmentSetups, guidance: result.guidance });
        } else {
          setFailed(targets);
        }
      } catch {
        if (!stopped && current()) setFailed(targets);
      } finally {
        window.clearTimeout(deadline);
      }
    }, delay);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      window.clearTimeout(deadline);
      controller.abort();
    };
  }, [attempt, automaticSetupPending, canRefresh, noteOpen, source, targets]);
  return {
    guidance,
    occurrences,
    equipmentOccurrences,
    targets,
    failed: failed === targets,
    retry: () => {
      setFailed(undefined);
      setAttempt((value) => value + 1);
    },
  };
}
