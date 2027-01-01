import {
  resolveRetention,
  resolveScopeChain,
  type ResolvedRetention,
} from "@langwatch/data-retention-contract";

import type { DataRetentionProjectScopeRepository } from "../repositories/data-retention-project-scope.repository.ts";
import type { DataRetentionRepository } from "../repositories/data-retention.repository.ts";

type ProjectRetentionBatchServiceOptions = Readonly<{
  policies: Pick<DataRetentionRepository, "findAllInOrganizations">;
  projectScopes: Pick<DataRetentionProjectScopeRepository, "findProjectPlacements">;
  defaultRetentionDays: number;
}>;

/** Projects whose placements one retention lookup reads at once. */
const RETENTION_LOOKUP_CHUNK = 1_000;

/** Many projects' retention from batched reads, where one by one would be a read per project. */
export class ProjectRetentionBatchService {
  static create(options: ProjectRetentionBatchServiceOptions): ProjectRetentionBatchService {
    return new ProjectRetentionBatchService(options);
  }

  private constructor(private readonly options: ProjectRetentionBatchServiceOptions) {}

  /** A chunk of projects at a time: their placements, then their organisations' rules. */
  async getResolvedForProjects({
    projectIds,
  }: {
    projectIds: readonly string[];
  }): Promise<Map<string, ResolvedRetention>> {
    const resolved = new Map<string, ResolvedRetention>();
    for (let start = 0; start < projectIds.length; start += RETENTION_LOOKUP_CHUNK) {
      const placements = await this.options.projectScopes.findProjectPlacements({
        projectIds: projectIds.slice(start, start + RETENTION_LOOKUP_CHUNK),
      });
      const policies = await this.options.policies.findAllInOrganizations({
        organizationIds: [...new Set(placements.map((each) => each.organizationId))],
      });
      for (const placement of placements) {
        const chain = resolveScopeChain(placement);
        const rows = policies.filter(
          (policy) =>
            policy.organizationId === placement.organizationId &&
            chain.some(
              (scope) => scope.scopeType === policy.scopeType && scope.scopeId === policy.scopeId,
            ),
        );
        resolved.set(
          placement.projectId,
          resolveRetention({
            rows,
            chain,
            defaultRetentionDays: this.options.defaultRetentionDays,
          }),
        );
      }
    }
    return resolved;
  }
}
