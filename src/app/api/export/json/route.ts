import { getDb } from "@/db";
import { BACKUP_DIGEST_HEADER } from "@/lib/backup-download";
import { sha256Hex } from "@/services/snapshot-crypto";
import { sensitiveResponse } from "@/lib/http-security";
import { getRouteUser } from "@/lib/route-auth";
import { buildJsonBackup, recordExport } from "@/services/export";
import { runExpensiveOperation } from "@/services/expensive-operations";

export async function GET() {
  const user = await getRouteUser();
  if (!user) return sensitiveResponse("Unauthorized", { status: 401 });

  const db = await getDb();
  const controlled = await runExpensiveOperation(
    db,
    user.id,
    "backup",
    async () => {
      const backup = await buildJsonBackup(db, user.id);
      await recordExport(db, user.id, "json", { full: true });
      return backup;
    }
  ).catch(() => null);
  if (!controlled) {
    return sensitiveResponse("The backup could not be prepared. Try again.", { status: 503 });
  }
  if (!controlled.ok) {
    return sensitiveResponse(controlled.reason, {
      status: 429,
      headers: { "Retry-After": String(controlled.retryAfterSeconds) },
    });
  }

  const bytes = Buffer.from(JSON.stringify(controlled.value, null, 2));
  return sensitiveResponse(bytes, {
    headers: {
      [BACKUP_DIGEST_HEADER]: sha256Hex(bytes),
      "Content-Type": "application/json",
      "Content-Disposition": `attachment; filename="workout-tracker-backup-${new Date().toISOString().slice(0, 10)}.json"`,
    },
  });
}
