import { sql, type SQLWrapper } from "drizzle-orm";
import {
  parseProgramScheduleDocument,
  programScheduleCompletionDate,
} from "@/lib/program-schedule";
import { localDateDifference } from "@/lib/workout-calendar";
import { canonicalJson, sha256Hex } from "@/services/snapshot-crypto";

// One scalar in the existing Today read. A started workout, superseded row,
// missing day or incomplete sequence must never look like a finished cycle.
export function resolvedScheduleDays(versionId: SQLWrapper) {
  return sql<number>`(
    SELECT CASE WHEN min(e.sequence_no) = 1 AND max(e.sequence_no) = count(*)
      AND bool_and(e.status IN ('completed', 'skipped', 'abandoned')
        AND e.resolved_at IS NOT NULL)
      THEN count(*)::integer ELSE 0 END
    FROM scheduled_program_events e
    WHERE e.schedule_version_id = ${versionId}
  )`;
}

export function scheduleLengthMatches(
  version: { document: unknown; contentHash: string },
  days: number,
) {
  if (!days || days > 3650) return false;
  try {
    const document = parseProgramScheduleDocument(version.document);
    return localDateDifference(programScheduleCompletionDate(document), document.startsOn) + 1 === days &&
      sha256Hex(Buffer.from(canonicalJson(document), "utf8")) === version.contentHash;
  } catch {
    return false;
  }
}
