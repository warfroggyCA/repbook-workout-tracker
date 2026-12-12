import "server-only";

import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@/db";
import { analysisPackageManifests, programs, users } from "@/db/schema";
import {
  ANALYSIS_PACKAGE_SCHEMA_VERSION,
  ANALYSIS_PACKAGE_SEMANTIC_VERSION,
  ANALYSIS_QUESTIONS,
  analysisPackageRetainedSourceBindingsSchema,
  analysisQuestionSchema,
  analysisWindowDaysSchema,
  type AnalysisPackageSourceBindingEntity,
} from "@/lib/analysis-package";
import type { AnalysisPackageSourceBinding } from "@/db/schema";
import type { ExternalAnalysisResponseBinding } from "@/lib/external-analysis-response";
import {
  analysisPackageOwnerNamespace,
  loadAnalysisEvidenceRevision,
  loadAnalysisSourceBindingState,
} from "@/services/analysis-package";

const manifestScopeSchema = z
  .object({
    questionId: analysisQuestionSchema,
    windowDays: analysisWindowDaysSchema,
    windowStart: z.string().datetime(),
    evidenceCutoff: z.string().datetime(),
    timezone: z.string().min(1),
    sourceEvidenceRevision: z.string().regex(/^\d+$/),
  })
  .strict();

export type ExternalAnalysisManifestLookup =
  | {
      ok: true;
      binding: ExternalAnalysisResponseBinding;
      sourceBindings: AnalysisPackageSourceBinding[];
      sourceVersionTokens: Array<{
        entity: string;
        id: string;
        token: string;
      }>;
      sourceEvidenceRevision: string;
    }
  | {
      ok: false;
      reason:
        | "not_found"
        | "expired"
        | "stale_program"
        | "stale_evidence"
        | "invalid_manifest";
    };

function idsFor(
  bindings: z.infer<typeof analysisPackageRetainedSourceBindingsSchema>,
  entity: string,
): string[] {
  return bindings.find((binding) => binding.entity === entity)?.ids ?? [];
}

export type ExternalAnalysisSourceBindingFreshness =
  | { ok: true }
  | {
      ok: false;
      reason: "stale_program" | "stale_evidence" | "invalid_manifest";
    };

type FreshnessRequest = {
  bindings: unknown;
  expectedSourceEvidenceRevision: string;
};

/**
 * A single owner's list can cite the same workouts many times. Share only
 * these reads, never a verdict. Every receipt still needs its own exact
 * Program, evidence revision, hashes and mutation tokens.
 */
export async function getExternalAnalysisSourceBindingFreshnessBatch(
  db: Db,
  userId: string,
  requests: readonly FreshnessRequest[],
): Promise<ExternalAnalysisSourceBindingFreshness[]> {
  const parsed = requests.map(({ bindings }) => {
    const result = analysisPackageRetainedSourceBindingsSchema.safeParse(bindings);
    if (!result.success) return null;
    const programIds = idsFor(result.data, "programs");
    const versionIds = idsFor(result.data, "program_versions");
    if (programIds.length > 1 || versionIds.length > 1) return null;
    return { bindings: result.data, programId: programIds[0], versionId: versionIds[0] };
  });
  if (parsed.every((item) => !item)) {
    return requests.map(() => ({ ok: false, reason: "invalid_manifest" }));
  }

  // Observe the Program and the evidence revision in the same snapshot.
  const heads = await db
    .select({
      revision: users.analysisEvidenceRevision,
      programId: programs.id,
      versionId: programs.currentVersionId,
    })
    .from(users)
    .leftJoin(programs, and(
      eq(programs.userId, users.id),
      eq(programs.status, "active"),
      isNull(programs.archivedAt),
    ))
    .where(eq(users.id, userId))
    .limit(2);
  const head = heads[0];
  const results: ExternalAnalysisSourceBindingFreshness[] = [];
  const pending = new Map<number, z.infer<typeof analysisPackageRetainedSourceBindingsSchema>>();
  const ids = new Map<AnalysisPackageSourceBindingEntity, Set<string>>();
  for (const [index, item] of parsed.entries()) {
    if (!item) {
      results.push({ ok: false, reason: "invalid_manifest" });
      continue;
    }
    if (
      heads.length !== 1 ||
      (head.programId
        ? item.programId !== head.programId || item.versionId !== head.versionId
        : item.programId != null || item.versionId != null)
    ) {
      results.push({ ok: false, reason: "stale_program" });
      continue;
    }
    results.push({ ok: false, reason: "stale_evidence" });
    if (String(head.revision) !== requests[index].expectedSourceEvidenceRevision) continue;
    pending.set(index, item.bindings);
    for (const binding of item.bindings) {
      const group = ids.get(binding.entity) ?? new Set<string>();
      for (const id of binding.ids) group.add(id);
      ids.set(binding.entity, group);
    }
  }
  if (!pending.size) return results;

  const live = await loadAnalysisSourceBindingState(
    db,
    Array.from(ids, ([entity, group]) => ({ entity, ids: [...group] })),
  );
  // A newly inserted source might not be one of the retained IDs.
  if (await loadAnalysisEvidenceRevision(db, userId) !== String(head.revision)) return results;

  const liveById = new Map(live.map((item) => [`${item.entity}:${item.id}`, item]));
  for (const [index, bindings] of pending) {
    const current = bindings.every((binding) => {
      for (const retained of binding.revisions ?? []) {
        if (liveById.get(`${binding.entity}:${retained.id}`)?.revision !== retained.revision) {
          return false;
        }
      }
      const retainedVersions = new Map(
        (binding.versionTokens ?? []).map((item) => [item.id, item.token]),
      );
      return binding.contentHashes.every((retained) => {
        const source = liveById.get(`${binding.entity}:${retained.id}`);
        return (
          source?.contentHash === retained.hash &&
          (binding.versionTokens == null || source.versionToken === retainedVersions.get(retained.id))
        );
      });
    });
    if (current) results[index] = { ok: true };
  }
  return results;
}

export async function getExternalAnalysisSourceBindingFreshness(
  db: Db,
  userId: string,
  bindings: unknown,
  expectedSourceEvidenceRevision: string,
): Promise<ExternalAnalysisSourceBindingFreshness> {
  const [result] = await getExternalAnalysisSourceBindingFreshnessBatch(
    db, userId, [{ bindings, expectedSourceEvidenceRevision }],
  );
  return result;
}

export async function getExternalAnalysisResponseBinding(
  db: Db,
  userId: string,
  packageId: string,
  now = new Date(),
): Promise<ExternalAnalysisManifestLookup> {
  const manifest = await db.query.analysisPackageManifests.findFirst({
    where: and(
      eq(analysisPackageManifests.id, packageId),
      eq(analysisPackageManifests.userId, userId),
    ),
  });
  if (!manifest) return { ok: false, reason: "not_found" };
  if (manifest.expiresAt <= now) return { ok: false, reason: "expired" };

  const scope = manifestScopeSchema.safeParse(manifest.scope);
  const sourceBindings = analysisPackageRetainedSourceBindingsSchema.safeParse(
    manifest.sourceBindings,
  );
  if (
    !scope.success ||
    !sourceBindings.success ||
    sourceBindings.data.some((binding) => binding.versionTokens == null) ||
    manifest.schemaVersion !== ANALYSIS_PACKAGE_SCHEMA_VERSION ||
    manifest.semanticVersion !== ANALYSIS_PACKAGE_SEMANTIC_VERSION ||
    manifest.packageNamespace !== analysisPackageOwnerNamespace(userId) ||
    manifest.digestAlgorithm !== "sha256" ||
    manifest.evidenceCutoff.toISOString() !== scope.data.evidenceCutoff
  ) {
    return { ok: false, reason: "invalid_manifest" };
  }

  const freshness = await getExternalAnalysisSourceBindingFreshness(
    db,
    userId,
    sourceBindings.data,
    scope.data.sourceEvidenceRevision,
  );
  if (!freshness.ok) return freshness;

  const evidenceIds = new Set<string>();
  for (const sourceBinding of sourceBindings.data) {
    for (const id of sourceBinding.ids) evidenceIds.add(id);
    for (const revision of sourceBinding.revisions ?? []) {
      evidenceIds.add(revision.id);
    }
  }

  return {
    ok: true,
    sourceBindings: sourceBindings.data.map((sourceBinding) =>
      sourceBinding.entity === "programs"
        ? Object.fromEntries(
            Object.entries(sourceBinding).filter(
              ([key]) => key !== "versionTokens",
            ),
          ) as AnalysisPackageSourceBinding
        : sourceBinding,
    ),
    sourceVersionTokens: sourceBindings.data.flatMap((sourceBinding) =>
      (sourceBinding.versionTokens ?? []).map((item) => ({
        entity: sourceBinding.entity,
        id: item.id,
        token: item.token,
      })),
    ),
    sourceEvidenceRevision: scope.data.sourceEvidenceRevision,
    binding: {
      packageId: manifest.id,
      packageNamespace: manifest.packageNamespace,
      schemaVersion: ANALYSIS_PACKAGE_SCHEMA_VERSION,
      semanticVersion: ANALYSIS_PACKAGE_SEMANTIC_VERSION,
      digest: manifest.digest,
      evidenceCutoff: manifest.evidenceCutoff.toISOString(),
      expiresAt: manifest.expiresAt.toISOString(),
      questionId: scope.data.questionId,
      questionText: ANALYSIS_QUESTIONS[scope.data.questionId].question,
      evidenceIds: [...evidenceIds],
    },
  };
}
