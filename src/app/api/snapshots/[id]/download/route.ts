import { z } from "zod";
import { getDb } from "@/db";
import { BACKUP_DIGEST_HEADER } from "@/lib/backup-download";
import { sha256Hex } from "@/services/snapshot-crypto";
import { sensitiveResponse } from "@/lib/http-security";
import { getRouteUser } from "@/lib/route-auth";
import {
  categorizeDiagnosticError,
  logDiagnosticEvent,
} from "@/lib/server-log";
import { readVerifiedDataSnapshot } from "@/services/snapshots";
import { runExpensiveOperation } from "@/services/expensive-operations";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getRouteUser();
  if (!user) return sensitiveResponse("Unauthorized", { status: 401 });
  const { id: rawId } = await context.params;
  const parsed = z.string().uuid().safeParse(rawId);
  if (!parsed.success) return sensitiveResponse("Not found", { status: 404 });

  try {
    const db = await getDb();
    const controlled = await runExpensiveOperation(
      db,
      user.id,
      "snapshot",
      () => readVerifiedDataSnapshot(db, user.id, parsed.data)
    );
    if (!controlled.ok) {
      return sensitiveResponse(controlled.reason, {
        status: 429,
        headers: { "Retry-After": String(controlled.retryAfterSeconds) },
      });
    }
    const { plaintext } = controlled.value;
    return sensitiveResponse(Buffer.from(plaintext), {
      headers: {
        [BACKUP_DIGEST_HEADER]: sha256Hex(plaintext),
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="workout-tracker-snapshot-${parsed.data}.json"`,
      },
    });
  } catch (error) {
    logDiagnosticEvent("snapshot.download_unavailable", {
      errorCategory: categorizeDiagnosticError(error, "storage"),
    });
    return sensitiveResponse("Verified snapshot is unavailable.", { status: 404 });
  }
}
