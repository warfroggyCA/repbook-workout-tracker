import { withTrainingReviewInstructions } from "@/lib/llm-training-report";
import { getDb } from "@/db";
import { withConsistentRead } from "@/db/transaction";
import { parseMarkdownExportRequest } from "@/lib/export-request";
import { sensitiveResponse } from "@/lib/http-security";
import { getRouteUser } from "@/lib/route-auth";
import { buildTrainingDigest, renderCoachingBrief } from "@/services/digest";
import { recordExport, sinceDate } from "@/services/export";
import { runExpensiveOperation } from "@/services/expensive-operations";

export async function GET(request: Request) {
  const user = await getRouteUser();
  if (!user) return sensitiveResponse("Unauthorized", { status: 401 });

  const url = new URL(request.url);
  const parsed = parseMarkdownExportRequest(url);
  if (!parsed.ok) {
    return sensitiveResponse("Invalid export request", { status: 400 });
  }
  const { weeks, download } = parsed;
  const now = new Date();
  const since = sinceDate(weeks, now)!;

  const db = await getDb();
  const controlled = await runExpensiveOperation(
    db,
    user.id,
    "export",
    async () => {
      const digest = await withConsistentRead(db, (tx) =>
        buildTrainingDigest(tx, user.id, since, now)
      );
      const brief = withTrainingReviewInstructions(renderCoachingBrief(digest));
      await recordExport(db, user.id, "markdown", { weeks });
      return { brief, reportDate: digest.range.untilLocalDate };
    }
  ).catch(() => null);
  if (!controlled) {
    return sensitiveResponse("The training brief could not be prepared. Try again.", { status: 503 });
  }
  if (!controlled.ok) {
    return sensitiveResponse(controlled.reason, {
      status: 429,
      headers: { "Retry-After": String(controlled.retryAfterSeconds) },
    });
  }

  return sensitiveResponse(controlled.value.brief, {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      ...(download
        ? {
            "Content-Disposition": `attachment; filename="repbook-training-brief-${controlled.value.reportDate}.md"`,
          }
        : {}),
    },
  });
}
