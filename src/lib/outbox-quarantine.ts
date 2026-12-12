// Shared device queues can contain malformed or duplicate entries from another
// account. Keep legacy copies with no owner recoverable, but never infer that a
// known owner is the current user. Only call this on the parsed storage value.
export function canReviewQuarantinedCopy(raw: unknown, ownerId: string): boolean {
  if (typeof ownerId !== "string" || !ownerId.trim()) return false;
  while (raw && typeof raw === "object") {
    if ("ownerId" in raw && typeof raw.ownerId === "string" &&
        raw.ownerId.trim() && raw.ownerId !== ownerId) return false;
    // A damaged quarantine wrapper can itself be quarantined on the next save.
    if (!("quarantine" in raw && "raw" in raw)) break;
    raw = raw.raw;
  }
  return true;
}
