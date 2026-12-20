"use client";

import { Check, Plus } from "lucide-react";
import { LARGE_GROUP_SIZE } from "@/lib/program-group-review";
import { memo, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  addSupersetGroup,
  canCreateSuperset,
  gatherProgramSlots,
} from "@/lib/program-editor-client";
import type { ProgramDocumentDayV3 } from "@/lib/program-document";

export const SupersetControls = memo(function SupersetControls({
  day,
  exerciseById,
  dayIndex,
  pairingDayId,
  pairingSlotIds,
  setPairingDayId,
  setPairingSlotIds,
  updateDay,
}: {
  day: ProgramDocumentDayV3;
  exerciseById: ReadonlyMap<string, { name: string }>;
  dayIndex: number;
  pairingDayId: string | null;
  pairingSlotIds: string[];
  setPairingDayId: (value: string | null) => void;
  setPairingSlotIds: (value: string[]) => void;
  updateDay: (
    dayIndex: number,
    updater: (day: ProgramDocumentDayV3) => ProgramDocumentDayV3,
  ) => void;
}) {
  const [approval, setApproval] = useState<{ day: ProgramDocumentDayV3; selection: string[] } | null>(null);
  const members = day.exercises.filter(slot => !slot.supersetKey && pairingSlotIds.includes(slot.lineageId));
  const large = members.length >= LARGE_GROUP_SIZE;
  const approved = approval?.day === day && approval.selection === pairingSlotIds;
  const canGroup = members.length >= 2 && members.length === pairingSlotIds.length && (!large || approved);
  return (
    <>
      {pairingDayId !== day.lineageId && (
        <Button
          type="button"
          variant="outline"
          className="min-h-11"
          disabled={!canCreateSuperset(day)}
          onClick={() => {
            setPairingDayId(day.lineageId);
            setPairingSlotIds([]);
          }}
        >
          <Plus /> Group exercises
        </Button>
      )}

      {pairingDayId === day.lineageId && (
        <div className="rounded-lg border border-primary/30 bg-background p-3">
          <p className="font-medium">
            Select at least two unpaired exercises below.
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            {pairingSlotIds.length} selected
          </p>
          {large && (
            <div className="mt-3 space-y-2 text-sm [overflow-wrap:anywhere]">
              <p className="font-semibold">Large group · {members.length} exercises</p>
              <ol className="list-inside list-decimal">
                {members.map(member => <li key={member.lineageId}>{exerciseById.get(member.exerciseId)?.name ?? "Unavailable exercise"}</li>)}
              </ol>
              <p>{members[0].sets} {members[0].sets === 1 ? "round" : "rounds"} · 0s between exercises · 90s after each round</p>
              {members.some(member => member.sets !== members[0].sets) && (
                <p>Set counts will change. Notes on removed sets will be lost from this draft.</p>
              )}
              <label className="flex min-h-11 items-center gap-3 font-medium">
                <input type="checkbox" className="size-5 shrink-0" checked={approved}
                  onChange={event => setApproval(event.target.checked ? { day, selection: pairingSlotIds } : null)} />
                Group all {members.length} exercises together
              </label>
            </div>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              type="button"
              disabled={!canGroup}
              onClick={() => {
                if (!canGroup) return;
                const key = crypto.randomUUID();
                updateDay(dayIndex, (current) => {
                  const plannedRounds = current.exercises.find((slot) =>
                    pairingSlotIds.includes(slot.lineageId),
                  )?.sets ?? 3;
                  const grouped = addSupersetGroup(current, {
                    key,
                    name: `Superset ${current.supersets.length + 1}`,
                    structureStatus: "canonical",
                    plannedRounds,
                    restBetweenMembersSec: 0,
                    restBetweenRoundsSec: 90,
                    restAfterRoundSec: 90,
                  }, pairingSlotIds);
                  const selected = grouped.exercises.map((slot) =>
                    pairingSlotIds.includes(slot.lineageId)
                      ? {
                          ...slot,
                          sets: plannedRounds,
                          setNotes: Array.from(
                            { length: plannedRounds },
                            (_, index) => slot.setNotes[index] ?? null,
                          ),
                        }
                      : slot,
                  );
                  return {
                    ...grouped,
                    exercises: gatherProgramSlots(
                    selected,
                    pairingSlotIds,
                    key,
                  ),
                  };
                });
                setPairingDayId(null);
                setPairingSlotIds([]);
              }}
            >
              <Check /> Make superset
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setPairingDayId(null);
                setPairingSlotIds([]);
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
    </>
  );
});
