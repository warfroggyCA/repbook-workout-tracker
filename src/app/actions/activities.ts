"use server";

import { randomUUID } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/db";
import { healthActivities } from "@/db/schema";
import type { ActivityInput, ActivityReview } from "@/lib/activities";
import { getCurrentUser } from "@/lib/user";
import { createActivityWithAudit, type ActivityEdit } from "@/services/activity-writes";
import { normalizeActivityInput } from "@/services/activities";
import {
  archiveActivityRecord,
  archiveAllManualActivityRecords,
  getBulkActivityArchivePreview,
  STALE_ACTIVITY_ARCHIVE,
  type ArchiveActionResult,
  type BulkActivityArchiveConfirmation,
} from "@/services/archive";
import { createAutomaticSafetySnapshot } from "@/services/snapshots";
import { updateActivityWithVersion } from "@/services/record-versions";

export type ActivityActionResult =
  | { ok: true; id: string }
  | { ok: false; reason: string; conflict?: ActivityReview; uncertain?: boolean };

function activityValidationError(error: unknown) {
  if (error instanceof z.ZodError) {
    return error.issues[0]?.message ?? "Check the activity details.";
  }
  if (
    error instanceof Error &&
    [
      "Choose an activity date after 1900.",
      "Activities cannot be recorded in the future.",
    ].includes(error.message)
  ) {
    return error.message;
  }
  return null;
}

function revalidateActivityPages(id?: string) {
  revalidatePath("/history");
  revalidatePath("/today");
  revalidatePath("/export");
  if (id) revalidatePath(`/activity/${id}`);
}

function saveError(error: unknown): ActivityActionResult {
  const reason = activityValidationError(error);
  if (reason) {
    return { ok: false, reason };
  }
  return { ok: false, uncertain: true, reason: "We couldn’t confirm the save. Retrying keeps the same details." };
}

export async function createActivity(
  input: ActivityInput,
  clientMutationId: string = randomUUID(),
): Promise<ActivityActionResult> {
  try {
    const key = z.string().uuid().parse(clientMutationId);
    const values = normalizeActivityInput(input);
    const user = await getCurrentUser();
    const result = await createActivityWithAudit(await getDb(), user.id, values, key);
    if (!result.ok) return result;
    revalidateActivityPages(result.id);
    return { ok: true, id: result.id };
  } catch (error) {
    return saveError(error);
  }
}

export async function updateActivity(
  activityId: string,
  input: ActivityInput,
  edit: ActivityEdit,
): Promise<ActivityActionResult> {
  try {
    const id = z.string().uuid().parse(activityId);
    const request = z.object({
      clientMutationId: z.string().uuid(),
      expectedRevision: z.string().regex(/^[0-9a-f]{64}$/),
    }).safeParse(edit);
    if (!request.success) {
      return { ok: false, reason: "Reopen this activity to check its latest details before editing." };
    }
    const values = normalizeActivityInput(input);
    const user = await getCurrentUser();
    const result = await updateActivityWithVersion(await getDb(), user.id, id, values, request.data);
    if (!result.ok) return result;
    revalidateActivityPages(id);
    return { ok: true, id };
  } catch (error) {
    return saveError(error);
  }
}

export async function archiveActivity(
  activityId: string
): Promise<
  | { ok: true; id: string; operationId: string }
  | { ok: false; reason: string }
> {
  try {
    const id = z.string().uuid().parse(activityId);
    const user = await getCurrentUser();
    const db = await getDb();
    const activity = await db.query.healthActivities.findFirst({
      where: and(
        eq(healthActivities.id, id),
        eq(healthActivities.userId, user.id),
        isNull(healthActivities.archivedAt)
      ),
    });
    if (!activity) return { ok: false, reason: "Activity not found." };
    if (activity.source !== "manual") {
      return {
        ok: false,
        reason: "Imported activities must be removed through their import record.",
      };
    }

    const archived = await archiveActivityRecord(db, user.id, id);
    if (!archived.ok) return archived;
    revalidateActivityPages(id);
    revalidatePath("/archive");
    return { ok: true, id, operationId: archived.operationId };
  } catch (error) {
    return { ok: false, reason: activityValidationError(error) ?? "Check History to see whether the activity was archived." };
  }
}

/**
 * Check the reviewed activities before creating a safety snapshot and check
 * again under row locks in case an activity changed during protection.
 */
export async function resetActivityHistory(
  confirmation: BulkActivityArchiveConfirmation
): Promise<ArchiveActionResult> {
  const user = await getCurrentUser();
  const expected = z.object({
    activities: z.number().int().positive(),
    fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  }).safeParse(confirmation);
  if (!expected.success) return { ok: false, reason: STALE_ACTIVITY_ARCHIVE };
  const db = await getDb();
  const preview = await getBulkActivityArchivePreview(db, user.id);
  if (preview.activities !== expected.data.activities ||
      preview.fingerprint !== expected.data.fingerprint) {
    return { ok: false, reason: STALE_ACTIVITY_ARCHIVE };
  }
  const safety = await createAutomaticSafetySnapshot(
    db,
    user.id,
    "pre_bulk_archive",
    `Automatic protection created before archiving ${preview.activities} manual activit${preview.activities === 1 ? "y" : "ies"}.`
  );
  if (!safety.ok) {
    return {
      ok: false as const,
      reason: `Nothing was archived because the safety snapshot could not be verified: ${safety.reason}`,
    };
  }
  const result = await archiveAllManualActivityRecords(db, user.id, expected.data);
  if (result.ok) {
    revalidateActivityPages();
    revalidatePath("/archive");
    revalidatePath("/coach");
    revalidatePath("/recovery");
  }
  return result;
}
