import {
  ModelDefaultNotFoundError,
  ModelProviderInvalidError,
  modelDefaultResolveInputSchema,
  modelDefaultSnapshotInputSchema,
  modelDefaultSnapshotSchema,
  type ModelDefaultConfig,
  type ModelDefaultEffective,
  type ModelDefaultInheritedValues,
  type ModelDefaultResolveInput,
  type ModelDefaultScope,
  type ModelDefaultSnapshot,
  type ModelDefaultSnapshotInput,
  MODEL_ROLES,
  borrowedInheritKey,
  unsetRoleFallbackKeys,
} from "@langwatch/model-provider-contract";

import type { ModelDefaultRepository } from "../../../repositories/model-default.repository.ts";
import type { ModelProviderRepository } from "../../../repositories/model-provider.repository.ts";
import {
  findBorrowedDefaults,
  findConfiguredDefaults,
  findDefaultsWithFallback,
  type NormalizeDefaultModel,
} from "../../../rules/model-default-cascade.rules.ts";
import { inheritedChain, projectChain } from "../../../rules/model-default-scope-chain.rules.ts";
import { keptOnTakeover } from "../../../rules/model-default-takeover.rules.ts";
import type { ModelProviderAuthorizationService } from "../../../services/model-provider-authorization.service.ts";
import type { ModelProviderScopeService } from "../../../services/model-provider-scope.service.ts";
import type { ModelProviderCatalog } from "../../../services/registry-model-provider-catalog.service.ts";

type DefaultScope = { id: string; name: string };
type DefaultProjectScope = DefaultScope & { teamId: string };
type DefaultAvailableScopes = {
  organization: DefaultScope | null;
  teams: DefaultScope[];
  projects: DefaultProjectScope[];
};
type ModelProviderDefaultsOptions = {
  defaults: ModelDefaultRepository;
  providers: ModelProviderRepository;
  catalog: ModelProviderCatalog;
  authorization: ModelProviderAuthorizationService;
  scopes: ModelProviderScopeService;
};

export class ModelProviderDefaultsService {
  private constructor(private readonly options: ModelProviderDefaultsOptions) {}

  static create(options: ModelProviderDefaultsOptions): ModelProviderDefaultsService {
    return new ModelProviderDefaultsService(options);
  }

  async getSnapshot(input: ModelDefaultSnapshotInput): Promise<ModelDefaultSnapshot> {
    const parsed = modelDefaultSnapshotInputSchema.parse(input);
    const context = await this.options.scopes.getProjectContext(parsed.projectId);
    const configs = await this.getConfigs(parsed.projectId, context.organizationId);
    const visible = await this.visibleConfigs({
      configs,
      actorId: parsed.actorId,
      projectId: parsed.projectId,
      organizationId: context.organizationId,
    });
    const available = await this.getAvailableScopes({
      projectId: parsed.projectId,
      teamId: context.teamId,
      organizationId: context.organizationId,
    });
    const effective = this.resolveEffective({
      configs,
      chain: projectChain({
        projectId: parsed.projectId,
        teamId: context.teamId,
        organizationId: context.organizationId,
      }),
    });
    const writable = await this.writableScopes(available, parsed.actorId);
    const names = this.scopeNames(available);

    return modelDefaultSnapshotSchema.parse({
      projectId: parsed.projectId,
      teamId: context.teamId,
      organizationId: context.organizationId,
      organizationName: context.organizationName,
      effective,
      configs: visible.map((config) => ({
        id: config.id,
        config: config.config,
        createdAt: config.createdAt,
        updatedAt: config.updatedAt ?? config.createdAt,
        authorId: config.authorId,
        scopes: config.scopes.map((scope) => ({
          type: scope.scopeType,
          id: scope.scopeId,
          name: names.get(scope.scopeId) ?? scope.scopeId,
        })),
      })),
      available: writable,
      features: this.options.catalog.defaultFeatures(),
    });
  }

  async getInheritedValues(input: {
    projectId: string;
    scopes: ModelDefaultScope[];
    excludeConfigId?: string;
  }): Promise<ModelDefaultInheritedValues> {
    const context = await this.options.scopes.getProjectContext(input.projectId);
    const reference = ModelProviderDefaultsService.firstScope(input.scopes);
    const available = await this.getAvailableScopes({
      projectId: input.projectId,
      teamId: context.teamId,
      organizationId: context.organizationId,
    });
    this.assertScopesBelongToProject(input.scopes, available, context.organizationId);

    const chain = inheritedChain({
      reference,
      available,
      organizationId: context.organizationId,
    });
    const excluded = new Set(input.scopes.map((scope) => `${scope.scopeType}:${scope.scopeId}`));
    const tiers = chain.filter((scope) => !excluded.has(`${scope.scopeType}:${scope.scopeId}`));
    const configs = (await this.getConfigs(input.projectId, context.organizationId)).filter(
      (config) => config.id !== input.excludeConfigId,
    );
    const preview = input.excludeConfigId
      ? { configs, tiers }
      : ModelProviderDefaultsService.withKeptOnTakeover({
          configs,
          tiers,
          scopes: input.scopes,
          reference,
          excluded,
          catalog: this.options.catalog,
        });
    const inherited = await this.resolveInherited({ projectId: input.projectId, ...preview });

    return { inherited, referenceScope: reference };
  }

  /**
   * A new config keeps the roles its scopes already share (saving's own rule), so the preview
   * reads them at the picked scope, ahead of the wider tiers, and nothing else held there.
   */
  private static withKeptOnTakeover({
    configs,
    tiers,
    scopes,
    reference,
    excluded,
    catalog,
  }: {
    configs: ModelDefaultConfig[];
    tiers: ModelDefaultScope[];
    scopes: ModelDefaultScope[];
    reference: ModelDefaultScope;
    excluded: Set<string>;
    catalog: Pick<ModelProviderCatalog, "isAllowedDefault">;
  }): { configs: ModelDefaultConfig[]; tiers: ModelDefaultScope[] } {
    const held = scopes.map(
      (scope) =>
        configs
          .filter((config) =>
            config.scopes.some(
              (own) => own.scopeType === scope.scopeType && own.scopeId === scope.scopeId,
            ),
          )
          .toSorted((left, right) => right.createdAt.getTime() - left.createdAt.getTime())[0] ??
        null,
    );
    const kept = keptOnTakeover({
      held: held.map((config) => config?.config ?? null),
      config: {},
      allowed: (candidate) => catalog.isAllowedDefault(candidate),
    });
    const [taken] = held;
    if (!taken || Object.keys(kept).length === 0) return { configs, tiers };

    const outsidePicked = configs.map((config) => ({
      ...config,
      scopes: config.scopes.filter((scope) => !excluded.has(`${scope.scopeType}:${scope.scopeId}`)),
    }));
    const keptConfig: ModelDefaultConfig = {
      id: "kept-on-takeover",
      config: kept,
      scopes: [reference],
      authorId: null,
      createdAt: taken.createdAt,
    };
    return { configs: [keptConfig, ...outsidePicked], tiers: [reference, ...tiers] };
  }

  async getResolved(input: ModelDefaultResolveInput): Promise<ModelDefaultEffective> {
    const parsed = modelDefaultResolveInputSchema.parse({
      projectId: input.projectId,
      featureKey: input.featureKey,
    });
    const snapshot = await this.getSnapshot({ projectId: parsed.projectId });
    const direct = snapshot.effective[parsed.featureKey];
    if (direct) {
      return direct;
    }

    const feature = this.options.catalog
      .defaultFeatures()
      .find((candidate) => candidate.key === parsed.featureKey);
    const roleDefault = feature ? snapshot.effective[feature.role] : undefined;
    if (roleDefault) {
      return roleDefault;
    }

    throw new ModelDefaultNotFoundError();
  }

  /** Every scope the caller can reach, by id, for labelling a snapshot. */
  private scopeNames(available: {
    organization: { id: string; name: string } | null;
    teams: { id: string; name: string }[];
    projects: { id: string; name: string }[];
  }): Map<string, string> {
    return new Map([
      ...(available.organization
        ? [[available.organization.id, available.organization.name] as const]
        : []),
      ...available.teams.map((scope) => [scope.id, scope.name] as const),
      ...available.projects.map((scope) => [scope.id, scope.name] as const),
    ]);
  }

  /** A reader sees what it may read; no reader sees only its own organization-less project. */
  private async visibleConfigs({
    configs,
    actorId,
    projectId,
    organizationId,
  }: {
    configs: ModelDefaultConfig[];
    actorId?: string;
    projectId: string;
    organizationId: string | null;
  }): Promise<ModelDefaultConfig[]> {
    const canRead = actorId
      ? (scope: ModelDefaultScope) => this.options.authorization.canRead(actorId, scope)
      : async (scope: ModelDefaultScope) =>
          organizationId === null && scope.scopeType === "PROJECT" && scope.scopeId === projectId;

    const visible = await Promise.all(
      configs.map(async (config) => ({
        ...config,
        scopes: await ModelProviderDefaultsService.filterScopes(config.scopes, canRead),
      })),
    );

    return visible.filter((config) => config.scopes.length > 0);
  }

  private resolveEffective(input: {
    configs: ModelDefaultConfig[];
    chain: ModelDefaultScope[];
  }): Record<string, ModelDefaultEffective | null> {
    const features = this.options.catalog.defaultFeatures();
    const roles = new Set<string>([...MODEL_ROLES, ...features.map((feature) => feature.role)]);
    const effective: Record<string, ModelDefaultEffective | null> = {};
    for (const role of roles) {
      const feature = features.find((candidate) => candidate.role === role);
      effective[role] =
        findDefaultsWithFallback({
          ...input,
          key: feature?.key ?? role,
          role,
          normalize: this.normalize,
        })[0] ?? null;
    }

    for (const feature of features) {
      effective[feature.key] =
        findDefaultsWithFallback({
          ...input,
          key: feature.key,
          role: feature.role,
          normalize: this.normalize,
        })[0] ?? null;
    }

    return effective;
  }

  private async resolveInherited(input: {
    projectId: string;
    configs: ModelDefaultConfig[];
    tiers: ModelDefaultScope[];
  }): Promise<ModelDefaultInheritedValues["inherited"]> {
    const features = this.options.catalog.defaultFeatures();
    const keys = [...MODEL_ROLES, ...features.map((feature) => feature.key)];
    const inherited: ModelDefaultInheritedValues["inherited"] = {};
    const base = { configs: input.configs, chain: input.tiers, normalize: keepStoredModel };
    for (const key of keys) {
      const role = features.find((feature) => feature.key === key)?.role ?? key;
      const [configured] = findConfiguredDefaults({ ...base, key, role });
      inherited[key] = configured ?? (await this.inferDefault(input.projectId, key));
    }

    for (const role of MODEL_ROLES) {
      for (const key of unsetRoleFallbackKeys(role)) {
        const [borrowed] = findBorrowedDefaults({ ...base, key, role });
        inherited[borrowedInheritKey(role, key)] = borrowed ?? null;
      }
    }

    for (const feature of features) {
      inherited[feature.key] = inherited[feature.key] ?? inherited[feature.role] ?? null;
    }

    return inherited;
  }

  private async inferDefault(
    projectId: string,
    key: string,
  ): Promise<ModelDefaultEffective | null> {
    if (key.includes(".")) {
      return null;
    }

    const projectScopes = await this.options.scopes.getProjectScopes(projectId);
    const providers = await this.options.providers.findForProject(projectScopes);
    const provider = providers
      .filter((candidate) => candidate.enabled)
      .toSorted((left, right) => left.createdAt.getTime() - right.createdAt.getTime())[0];
    const configured = provider
      ? this.options.catalog.inferredDefaultsForProvider(provider.provider)[key]
      : undefined;
    if (!configured) {
      return null;
    }

    return {
      model: this.normalizeModel(key, configured) ?? configured,
      source: "inferred",
      scope: null,
      inferredFromProvider: provider?.provider,
    };
  }

  private normalizeModel(key: string, model: string): string | null {
    return this.options.catalog.normalizeDefaultModel({ key, model });
  }

  private readonly normalize: NormalizeDefaultModel = (key, model) =>
    this.normalizeModel(key, model);

  private async getConfigs(
    projectId: string,
    organizationId: string | null,
  ): Promise<ModelDefaultConfig[]> {
    if (organizationId) {
      return this.options.defaults.findForOrganization(organizationId);
    }

    const projectScopes = await this.options.scopes.getProjectScopes(projectId);

    return this.options.defaults.findForProject(projectScopes);
  }

  private async getAvailableScopes(input: {
    projectId: string;
    teamId: string | null;
    organizationId: string | null;
  }): Promise<DefaultAvailableScopes> {
    if (input.organizationId) {
      return this.options.scopes.listAvailableScopes(input.organizationId);
    }

    return {
      organization: null,
      teams: [],
      projects: [
        {
          id: input.projectId,
          name: input.projectId,
          teamId: input.teamId ?? "",
        },
      ],
    };
  }

  private async writableScopes(
    available: DefaultAvailableScopes,
    actorId?: string,
  ): Promise<DefaultAvailableScopes> {
    const authorization = this.options.authorization;
    if (!actorId) {
      return { organization: null, teams: [], projects: [] };
    }

    const organization = available.organization;
    const canWriteOrganization = organization
      ? await authorization.canWrite(actorId, {
          scopeType: "ORGANIZATION",
          scopeId: organization.id,
        })
      : false;
    const teams = await ModelProviderDefaultsService.filterScopes(available.teams, (scope) =>
      authorization.canWrite(actorId, { scopeType: "TEAM", scopeId: scope.id }),
    );
    const projects = await ModelProviderDefaultsService.filterScopes(available.projects, (scope) =>
      authorization.canWrite(actorId, { scopeType: "PROJECT", scopeId: scope.id }),
    );

    return {
      organization: canWriteOrganization ? organization : null,
      teams,
      projects,
    };
  }

  private assertScopesBelongToProject(
    scopes: ModelDefaultScope[],
    available: DefaultAvailableScopes,
    organizationId: string | null,
  ): void {
    const valid = scopes.every((scope) => {
      if (scope.scopeType === "ORGANIZATION") {
        return scope.scopeId === organizationId;
      }

      if (scope.scopeType === "TEAM") {
        return available.teams.some((team) => team.id === scope.scopeId);
      }

      return available.projects.some((project) => project.id === scope.scopeId);
    });
    if (!valid) {
      throw new ModelProviderInvalidError(
        "Default scope does not belong to the project organization",
      );
    }
  }

  private static firstScope(scopes: ModelDefaultScope[]): ModelDefaultScope {
    const order = { PROJECT: 0, TEAM: 1, ORGANIZATION: 2 };
    const reference = [...scopes].toSorted(
      (left, right) => order[left.scopeType] - order[right.scopeType],
    )[0];
    if (!reference) {
      throw new ModelProviderInvalidError("At least one scope is required");
    }

    return reference;
  }

  private static async filterScopes<T>(
    scopes: T[],
    canKeep: (scope: T) => Promise<boolean>,
  ): Promise<T[]> {
    const results = await Promise.all(
      scopes.map(async (scope) => ({ scope, keep: await canKeep(scope) })),
    );

    return results.filter(({ keep }) => keep).map(({ scope }) => scope);
  }
}

/** Inherited values show what each scope stored, before any alias is expanded. */
const keepStoredModel: NormalizeDefaultModel = (_key, model) => model;
