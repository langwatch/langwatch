import {
  buildDataPrivacyChain,
  CONTENT_CATEGORIES,
  resolveDataPrivacy,
  type ContentCategory,
  type ContentDropRule,
  type DataPrivacyConfig,
  type DataPrivacyPolicy,
  type DataPrivacyScopeFacts,
  type DroppedFieldFilter,
  type ProjectContentDrop,
  type StoredFieldGroup,
  type StoredFieldVerdict,
} from "@langwatch/data-privacy-contract";
import { fromDate } from "@langwatch/time";

import type { DataPrivacyPolicyRepository } from "../repositories/data-privacy.repository.ts";
import { droppedFieldFilterOf, judgeStoredGroup } from "../rules/stored-content-fields.rules.ts";
import type { DataPrivacyProjectScopeService } from "./data-privacy-project-scope.service.ts";

/**
 * What the stored rules drop, for a staff read (ADR-202): categories, counts and dates. A custom
 * pattern is counted here and never leaves this service.
 * Spec: modules/data-privacy/specs/content-drop-rules.feature
 */
export class ContentDropRulesService {
  private constructor(
    private readonly policies: Pick<
      DataPrivacyPolicyRepository,
      "findAllInOrganization" | "findAllInOrganizations"
    >,
    private readonly scopes: Pick<DataPrivacyProjectScopeService, "getScopeFactsForProjects">,
  ) {}

  static create({
    policies,
    scopes,
  }: {
    policies: Pick<DataPrivacyPolicyRepository, "findAllInOrganization" | "findAllInOrganizations">;
    scopes: Pick<DataPrivacyProjectScopeService, "getScopeFactsForProjects">;
  }): ContentDropRulesService {
    return new ContentDropRulesService(policies, scopes);
  }

  async findOrganizationsDroppingContent({
    organizationIds,
  }: {
    organizationIds: readonly string[];
  }): Promise<string[]> {
    const policies = await this.policies.findAllInOrganizations({ organizationIds });
    const dropping = new Set(
      policies.filter((policy) => dropsContent(policy.config)).map((row) => row.organizationId),
    );
    return organizationIds.filter((organizationId) => dropping.has(organizationId));
  }

  getDroppedFieldFilter({
    categories,
  }: {
    categories: readonly ContentCategory[];
  }): DroppedFieldFilter {
    return droppedFieldFilterOf(new Set(categories));
  }

  judgeStoredFields({
    categories,
    groups,
  }: {
    categories: readonly ContentCategory[];
    groups: readonly StoredFieldGroup[];
  }): StoredFieldVerdict[] {
    const dropped = new Set(categories);
    return groups.map((group) => judgeStoredGroup({ group, dropped }));
  }

  async findProjectContentDrops({
    organizationId,
    projectIds,
  }: {
    organizationId: string;
    projectIds: readonly string[];
  }): Promise<ProjectContentDrop[]> {
    const [policies, facts] = await Promise.all([
      this.policies.findAllInOrganization({ organizationId }),
      this.scopes.getScopeFactsForProjects({ projectIds }),
    ]);
    return projectIds.flatMap((projectId) => {
      const placed = facts.get(projectId);
      if (placed?.organizationId !== organizationId) return [];
      const drop = contentDropOf({ policies, facts: placed });
      return drop.categories.length + drop.customDropPatterns > 0 ? [drop] : [];
    });
  }
}

function contentDropOf({
  policies,
  facts,
}: {
  policies: readonly DataPrivacyPolicy[];
  facts: DataPrivacyScopeFacts;
}): ProjectContentDrop {
  const chain = buildDataPrivacyChain(facts).flatMap((scope) =>
    policies.filter(
      (policy) =>
        policy.scopeType === scope.scopeType &&
        policy.scopeId === scope.scopeId &&
        policy.personalOnly === scope.personalOnly,
    ),
  );
  const resolved = resolveDataPrivacy({ rows: chain, facts });
  return {
    projectId: facts.projectId,
    categories: CONTENT_CATEGORIES.filter(
      (category) => resolved.categories[category].disposition === "drop",
    ),
    customDropPatterns: resolved.customAttributes.filter((rule) => rule.disposition === "drop")
      .length,
    rules: chain.filter((policy) => dropsContent(policy.config)).map(ruleOf),
  };
}

function ruleOf(policy: DataPrivacyPolicy): ContentDropRule {
  return {
    scopeType: policy.scopeType,
    personalOnly: policy.personalOnly,
    categories: droppedCategoriesOf(policy.config),
    customDropPatterns: customDropPatternsOf(policy.config),
    createdAt: fromDate(policy.createdAt).epochMilliseconds,
    updatedAt: fromDate(policy.updatedAt).epochMilliseconds,
  };
}

function droppedCategoriesOf(config: DataPrivacyConfig): ContentDropRule["categories"] {
  return CONTENT_CATEGORIES.filter(
    (category) => config.categories?.[category]?.disposition === "drop",
  );
}

function customDropPatternsOf(config: DataPrivacyConfig): number {
  return (config.customAttributes ?? []).filter((rule) => rule.disposition === "drop").length;
}

function dropsContent(config: DataPrivacyConfig): boolean {
  return droppedCategoriesOf(config).length > 0 || customDropPatternsOf(config) > 0;
}
