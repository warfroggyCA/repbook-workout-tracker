import { z } from "zod";
import { getDb } from "@/db";
import { withConsistentRead } from "@/db/transaction";
import { sensitiveResponse } from "@/lib/http-security";
import { isProgramEditorEnabled } from "@/lib/program-editor-feature";
import { getRouteUser } from "@/lib/route-auth";
import {
  getOwnedProgramVersionDocument,
  listProgramVersionHistory,
} from "@/services/program-documents";
import { hashProgramDocument } from "@/services/program-document-hash";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  if (!isProgramEditorEnabled()) return sensitiveResponse("Not found", { status: 404 });
  const user = await getRouteUser();
  if (!user) return sensitiveResponse("Unauthorized", { status: 401 });
  const parsed = z.string().uuid().safeParse((await context.params).id);
  if (!parsed.success) return sensitiveResponse("Not found", { status: 404 });
  const db = await getDb();
  const evidence = await withConsistentRead(db, async (tx) => {
    const document = await getOwnedProgramVersionDocument(tx, user.id, parsed.data);
    if (!document) return null;
    const history = await listProgramVersionHistory(tx, user.id, document.programId);
    const version = history.find((entry) => entry.id === parsed.data);
    return version ? { document, version } : null;
  }).catch(() => undefined);
  if (evidence === undefined) {
    return sensitiveResponse("The Program could not be downloaded. Try again.", { status: 503 });
  }
  if (!evidence) return sensitiveResponse("Not found", { status: 404 });
  const { document, version } = evidence;
  const body = {
    format: "workout-tracker-program-version",
    schemaVersion: 2,
    exportedAt: new Date().toISOString(),
    privacy: "Contains only this Program version and its activation metadata.",
    version: {
      ...version,
      documentSchemaVersion: document.schemaVersion,
      documentHash: hashProgramDocument(document),
    },
    document,
  };
  return sensitiveResponse(`${JSON.stringify(body, null, 2)}\n`, {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="workout-tracker-program-v${version.versionNo}.json"`,
    },
  });
}
