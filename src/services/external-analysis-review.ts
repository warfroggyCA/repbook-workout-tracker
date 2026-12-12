import "server-only";

import type { Db } from "@/db";
import { externalAnalysisRecommendationEvidenceSchema } from "@/lib/external-analysis-import";
import { analysisPackageOwnerNamespace } from "@/services/analysis-package";
import { getOwnedExternalAnalysisImports } from "@/services/external-analysis-import";
import { getExternalAnalysisSourceBindingFreshnessBatch } from "@/services/external-analysis-validation";

type ExternalRecommendation = {
  id: string;
  insightId?: string | null;
  source: "rule" | "ai";
  ruleId: string | null;
  payload: { kind: string };
  evidence: { externalAnalysis?: unknown };
};

/** Look up a receipt once, even when all its proposals are still pending. */
export async function currentExternalAnalysisRecommendationIds(
  db: Db,
  userId: string,
  recommendations: ExternalRecommendation[],
) {
  type Claim = {
    id: string;
    evidence: ReturnType<typeof externalAnalysisRecommendationEvidenceSchema.parse>;
  };
  const claims = new Map<string, Claim[]>();
  for (const recommendation of recommendations) {
    const external = externalAnalysisRecommendationEvidenceSchema.safeParse(
      recommendation.evidence.externalAnalysis,
    );
    if (
      !external.success ||
      recommendation.source !== "ai" ||
      recommendation.ruleId !== "external_analysis" ||
      recommendation.payload.kind !== "external_review" ||
      recommendation.insightId !== external.data.importId
    ) continue;
    const group = claims.get(external.data.importId) ?? [];
    group.push({ id: recommendation.id, evidence: external.data });
    claims.set(external.data.importId, group);
  }

  const current = new Set<string>();
  if (!claims.size) return current;
  const ids = [...claims.keys()];
  const namespace = analysisPackageOwnerNamespace(userId);
  // Pending recommendations are not paginated. Keep the largest in-memory
  // source graph bounded to the same receipt count as the Coach list.
  const batchSize = 20;
  for (let offset = 0; offset < ids.length; offset += batchSize) {
    const imports = await getOwnedExternalAnalysisImports(
      db, userId, ids.slice(offset, offset + batchSize),
    );
    const eligible = imports.flatMap(({ id, digest }) => {
      if (digest.package.namespace !== namespace) return [];
      const matches = (claims.get(id) ?? []).filter(({ id: recommendationId, evidence }) =>
        digest.package.id === evidence.packageId &&
        digest.response.id === evidence.responseId &&
        digest.response.digest === evidence.responseDigest &&
        digest.recommendationMap.some((item) =>
          item.proposalId === evidence.proposalId && item.recommendationId === recommendationId
        ) &&
        evidence.citedEvidenceIds.every((evidenceId) =>
          digest.sourceBindings.some((binding) =>
            binding.ids.includes(evidenceId) ||
            binding.revisions?.some((revision) => revision.id === evidenceId)
          )
        ),
      );
      return matches.length ? [{ digest, matches }] : [];
    });
    const checks = await getExternalAnalysisSourceBindingFreshnessBatch(
      db, userId, eligible.map(({ digest }) => ({
        bindings: digest.sourceBindings,
        expectedSourceEvidenceRevision: digest.package.sourceEvidenceRevision,
      })),
    );
    for (const [index, item] of eligible.entries()) {
      if (checks[index]?.ok) {
        for (const match of item.matches) current.add(match.id);
      }
    }
  }
  return current;
}
