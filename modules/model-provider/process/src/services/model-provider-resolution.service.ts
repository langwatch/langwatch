import {
  expandLatestAlias,
  isLatestAlias,
  isModelAllowedForFeature,
  ModelNotConfiguredError,
  ModelProviderInvalidError,
  ModelRestrictedForFeatureError,
  modelDefaultResolveInputSchema,
  modelProviderResolutionSchema,
  type ModelDefaultConfig,
  type ModelDefaultFeature,
  type ModelDefaultResolveInput,
  type ModelDefaultScope,
  type ModelProviderAlternateResolution,
  type ModelProviderResolution,
  type ModelDefaultEffective,
} from "@langwatch/model-provider-contract";

import type { ModelDefaultRepository } from "../repositories/model-default.repository.ts";
import {
  findDefaultsWithFallback,
  type NormalizeDefaultModel,
} from "../rules/model-default-cascade.rules.ts";
import type { ModelProviderScopeService } from "./model-provider-scope.service.ts";
import type { ModelProviderCatalog } from "./registry-model-provider-catalog.service.ts";

type ResolutionOptions = {
  defaults: ModelDefaultRepository;
  catalog: ModelProviderCatalog;
  scopes: ModelProviderScopeService;
};

const TIERS = [
  { type: "PROJECT" as const, label: "project" as const },
  { type: "TEAM" as const, label: "team" as const },
  { type: "ORGANIZATION" as const, label: "organization" as const },
];

export class ModelProviderResolutionService {
  private constructor(private readonly options: ResolutionOptions) {}

  static create(options: ResolutionOptions): ModelProviderResolutionService {
    return new ModelProviderResolutionService(options);
  }

  async resolve(input: ModelDefaultResolveInput): Promise<ModelProviderResolution> {
    const parsed = modelDefaultResolveInputSchema.parse({
      projectId: input.projectId,
      featureKey: input.featureKey,
    });
    const feature = this.feature(parsed.featureKey);
    const context = await this.options.scopes.getProjectContext(parsed.projectId);
    const configs = await this.configs(parsed.projectId, context.organizationId);
    const chain = this.chain(parsed.projectId, context.teamId, context.organizationId);
    const restrictedModels = new Set<string>();
    const [resolution] = this.findModels({ configs, chain, feature, restrictedModels });
    if (resolution) {
      return modelProviderResolutionSchema.parse({ ...resolution, feature });
    }

    if (restrictedModels.size > 0) {
      throw new ModelRestrictedForFeatureError({
        featureKey: feature.key,
        role: feature.role,
        featureDisplayName: feature.displayName,
        projectId: parsed.projectId,
        restrictedModels: [...restrictedModels],
      });
    }

    throw new ModelNotConfiguredError({
      featureKey: feature.key,
      role: feature.role,
      featureDisplayName: feature.displayName,
      projectId: parsed.projectId,
    });
  }

  async findAlternate(input: {
    projectId: string;
    featureKey: string;
    skipFromScope: ModelProviderResolution["scope"];
  }): Promise<ModelProviderAlternateResolution> {
    const parsed = modelDefaultResolveInputSchema.parse({
      projectId: input.projectId,
      featureKey: input.featureKey,
    });
    const feature = this.feature(parsed.featureKey);
    const context = await this.options.scopes.getProjectContext(parsed.projectId);
    const configs = await this.configs(parsed.projectId, context.organizationId);
    const chain = this.chain(parsed.projectId, context.teamId, context.organizationId);
    const skipIndex = TIERS.findIndex((tier) => tier.label === input.skipFromScope);

    if (skipIndex < 0) {
      throw new ModelProviderInvalidError(
        `Unknown model resolution scope: "${input.skipFromScope}".`,
      );
    }

    const wider = TIERS.slice(skipIndex + 1).map((tier) => tier.type);
    const [first] = this.findModels({
      configs,
      chain: chain.filter((scope) => wider.includes(scope.scopeType)),
      feature,
      restrictedModels: new Set<string>(),
    });
    if (first) {
      return modelProviderResolutionSchema.parse({ ...first, feature });
    }

    throw new ModelNotConfiguredError({
      featureKey: feature.key,
      role: feature.role,
      featureDisplayName: feature.displayName,
      projectId: parsed.projectId,
    });
  }

  private feature(featureKey: string): ModelDefaultFeature {
    const feature = this.options.catalog
      .defaultFeatures()
      .find((candidate) => candidate.key === featureKey);

    if (!feature) {
      throw new ModelProviderInvalidError(`Unknown feature key: "${featureKey}".`);
    }

    return feature;
  }

  private async configs(
    projectId: string,
    organizationId: string | null,
  ): Promise<ModelDefaultConfig[]> {
    if (organizationId) {
      return this.options.defaults.findForOrganization(organizationId);
    }

    const scopes = await this.options.scopes.getProjectScopes(projectId);

    return this.options.defaults.findForProject(scopes);
  }

  private chain(
    projectId: string,
    teamId: string | null,
    organizationId: string | null,
  ): ModelDefaultScope[] {
    return [
      { scopeType: "PROJECT", scopeId: projectId },
      ...(teamId ? [{ scopeType: "TEAM" as const, scopeId: teamId }] : []),
      ...(organizationId ? [{ scopeType: "ORGANIZATION" as const, scopeId: organizationId }] : []),
    ];
  }

  /**
   * The feature's models in the order they win (`findDefaultsWithFallback`), keeping only those
   * the feature may run and noting each one it steps over for that reason.
   */
  private findModels({
    configs,
    chain,
    feature,
    restrictedModels,
  }: {
    configs: ModelDefaultConfig[];
    chain: ModelDefaultScope[];
    feature: ModelDefaultFeature;
    restrictedModels: Set<string>;
  }): ModelDefaultEffective[] {
    const accepts = (model: string) => {
      if (isModelAllowedForFeature({ modelId: model, featureKey: feature.key })) return true;
      restrictedModels.add(model);
      return false;
    };
    return findDefaultsWithFallback({
      configs,
      chain,
      key: feature.key,
      role: feature.role,
      normalize: expandStoredModel,
      accepts,
      acceptsBorrowed: accepts,
    });
  }
}

/** A stored value as the model it names; a latest alias that names no model is none. */
const expandStoredModel: NormalizeDefaultModel = (_key, value) => {
  if (!value) return null;
  const model = expandLatestAlias(value);
  return isLatestAlias(value) && model === value ? null : model;
};
