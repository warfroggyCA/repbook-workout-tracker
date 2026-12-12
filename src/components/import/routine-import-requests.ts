import type {
  checkImportPublication,
  confirmImport,
  ConfirmImportInput,
  parseRoutineText,
  RoutineParseResponse,
} from "@/app/actions/import";

export type ParseMethod = "manual" | "ai";

/** Reuse a lost request's identity only for that paste and processing choice. */
export class RoutineParseRequests {
  private ids: Partial<Record<ParseMethod, string>> = {};
  private current: symbol | null = null;

  reset() {
    this.ids = {};
    this.current = null;
  }

  async request(
    text: string,
    method: ParseMethod,
    parse: typeof parseRoutineText,
  ): Promise<RoutineParseResponse | null> {
    const token = Symbol();
    this.current = token;
    const clientImportId = this.ids[method] ??= crypto.randomUUID();
    try {
      const result = await parse({
        text,
        clientImportId,
        ...(method === "ai" ? { allowAI: true } : {}),
      });
      if (this.current !== token) return null;
      if (!result.ok && result.discarded) delete this.ids[method];
      return result;
    } catch {
      if (this.current !== token) return null;
      return {
        ok: false,
        reason:
          "Repbook could not open the review. Your Program has not changed. Check your connection and retry this paste.",
      };
    }
  }
}

/** On transport failure only read the receipt. A second write needs a new click. */
export async function resolveRoutinePublication(
  review: ConfirmImportInput,
  action: "publish" | "check",
  publish: typeof confirmImport,
  check: typeof checkImportPublication,
) {
  if (action === "publish") {
    try {
      return await publish(review);
    } catch {
      // The write may have committed. Look up the original reviewed choices below.
    }
  }
  try {
    const receipt = await check(review);
    if (receipt.ok) return receipt;
  } catch {
    // An unavailable receipt cannot establish whether the write failed.
  }
  return {
    ok: false as const,
    uncertain: true as const,
    reason:
      "Repbook could not confirm publication. Your Program may already have changed. Check again or retry the same review. Keep this page open to preserve your edits.",
  };
}
