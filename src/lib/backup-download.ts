// Hash the original JSON bytes, independently of transfer compression.
// This detects incomplete or changed responses. Ownership stays server-side.
export const BACKUP_DIGEST_HEADER = "X-Repbook-Backup-SHA256";

const badFile = "We couldn’t verify the backup file. Reload this page and try again.";

export async function checkBackupResponse(
  response: Response,
  snapshotId: string | null,
): Promise<{ ok: true; file: Blob; filename: string } | { ok: false; reason: string }> {
  if (response.status === 401 || response.status === 403) {
    return { ok: false, reason: "Sign in again before downloading this backup." };
  }
  if (response.status === 429) {
    return { ok: false, reason: "Another request just started. Wait a moment, then try again." };
  }
  if (response.status !== 200 || response.redirected) {
    return { ok: false, reason: "The backup is unavailable. Check your connection and try again." };
  }

  const filename = response.headers.get("Content-Disposition")
    ?.match(/^attachment; filename="([a-z0-9-]+\.json)"$/i)?.[1];
  const digest = response.headers.get(BACKUP_DIGEST_HEADER);
  if (
    !filename ||
    (snapshotId == null
      ? !/^workout-tracker-backup-\d{4}-\d{2}-\d{2}\.json$/.test(filename)
      : filename !== `workout-tracker-snapshot-${snapshotId}.json`) ||
    !/^application\/json(?:;|$)/i.test(response.headers.get("Content-Type") ?? "") ||
    !digest || !/^[0-9a-f]{64}$/.test(digest)
  ) {
    return { ok: false, reason: badFile };
  }
  const bytes = await response.arrayBuffer();
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  const actual = Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
  if (!bytes.byteLength || digest !== actual) return { ok: false, reason: badFile };
  return { ok: true, file: new Blob([bytes], { type: "application/json" }), filename };
}
