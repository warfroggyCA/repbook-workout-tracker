import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { BACKUP_DIGEST_HEADER, checkBackupResponse } from "@/lib/backup-download";

const id = "00000000-0000-4000-8000-123456789abc";
const current = "workout-tracker-backup-2026-03-31.json";
const snapshot = `workout-tracker-snapshot-${id}.json`;
const original = JSON.stringify({ title: "Sample · Élan" }, null, 2);
const digest = createHash("sha256").update(original).digest("hex");

function attachment({
  body = original,
  type = "application/json; charset=utf-8",
  filename = current,
  checksum = digest,
} = {}) {
  return new Response(body, {
    headers: {
      "Content-Type": type,
      "Content-Disposition": `attachment; filename="${filename}"`,
      [BACKUP_DIGEST_HEADER]: checksum,
    },
  });
}

describe("private backup files", () => {
  it.each([401, 403, 404, 429, 500, 503])("never saves the body of a %i", async (status) => {
    const response = new Response("internal details", { status });
    const result = await checkBackupResponse(response, null);
    expect(result.ok).toBe(false);
    expect(response.bodyUsed).toBe(false);
    expect(result).not.toHaveProperty("file");
    if (!result.ok) expect(result.reason).not.toContain("internal details");
  });

  it("rejects a partial, redirected, unmarked or mismatched response", async () => {
    const redirected = attachment();
    Object.defineProperty(redirected, "redirected", { value: true });
    const partial = new Response(original, { status: 206, headers: attachment().headers });
    for (const response of [
      redirected, partial, attachment({ body: original.slice(0, -1) }),
      attachment({ body: "" }), attachment({ checksum: "" }), new Response(original),
      attachment({ type: "text/html" }), attachment({ filename: "../" + current }),
      attachment({ filename: snapshot }), attachment({ checksum: "0".repeat(64) }),
    ]) {
      expect((await checkBackupResponse(response, null)).ok).toBe(false);
    }
    expect((await checkBackupResponse(attachment(), id)).ok).toBe(false);
    expect((await checkBackupResponse(attachment({ filename: snapshot }), crypto.randomUUID())).ok).toBe(false);
  });

  it("checks the exact bytes and filename for current and saved copies", async () => {
    for (const [filename, requested] of [[current, null], [snapshot, id]] as const) {
      const result = await checkBackupResponse(attachment({ filename }), requested);
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error("Valid attachment was withheld");
      expect(result.filename).toBe(filename);
      expect(await result.file.text()).toEqual(original);
      expect(result.file.type).toBe("application/json");
    }
  });
});
