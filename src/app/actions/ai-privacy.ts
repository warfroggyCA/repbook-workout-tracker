"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/user";
import {
  archiveAIHistory,
  BUSY_AI_HISTORY,
  getAIHistoryArchivePreview,
  STALE_AI_HISTORY,
  type AIHistoryArchivePreview,
} from "@/services/ai-privacy";
import { createAutomaticSafetySnapshot } from "@/services/snapshots";

const previewSchema = z
  .object({
    coachingInsights: z.number().int().nonnegative(),
    parsingInputs: z.number().int().nonnegative(),
    membershipDigest: z.string().regex(/^[0-9a-f]{64}$/),
    liveCoachBusy: z.boolean(),
  })
  .refine((value) => value.coachingInsights + value.parsingInputs > 0);

export async function archiveAIHistoryAction(
  expectedPreview: AIHistoryArchivePreview
) {
  const user = await getCurrentUser();
  const parsed = previewSchema.safeParse(expectedPreview);
  const stale = { ok: false as const, reason: STALE_AI_HISTORY };
  if (!parsed.success) return stale;
  const expected = parsed.data;
  try {
    const db = await getDb();
    const current = await getAIHistoryArchivePreview(db, user.id);
    if (current.liveCoachBusy) return { ok: false as const, reason: BUSY_AI_HISTORY };
    if (
      expected.liveCoachBusy ||
      current.membershipDigest !== expected.membershipDigest ||
      current.coachingInsights !== expected.coachingInsights ||
      current.parsingInputs !== expected.parsingInputs
    ) return stale;
    const safety = await createAutomaticSafetySnapshot(
      db,
      user.id,
      "pre_ai_history_archive",
      `Automatic protection created before archiving ${expected.coachingInsights} Coach records and clearing ${expected.parsingInputs} retained AI inputs.`
    );
    if (!safety.ok) {
      return {
        ok: false as const,
        reason: `Nothing was changed because the safety snapshot could not be verified. ${safety.reason}`,
      };
    }
    const result = await archiveAIHistory(db, user.id, expected);
    if (result.ok) {
      for (const path of [
        "/settings",
        "/archive",
        "/coach",
        "/today",
        "/history",
        "/export",
        "/recovery",
      ]) {
        revalidatePath(path);
      }
      revalidatePath("/session/[id]", "page");
      revalidatePath("/history/[id]", "page");
    }
    return result;
  } catch {
    return {
      ok: false as const,
      reason: "We couldn’t confirm the result. Check Settings and Archive before trying again.",
    };
  }
}
