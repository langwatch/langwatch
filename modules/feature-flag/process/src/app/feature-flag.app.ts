import { PermissionDeniedError } from "@langwatch/authorization";
import { AuthzApi, AuthzScopeNotFoundError, scopeOrganizationId } from "@langwatch/authz-contract";
import {
  FEATURE_FLAG_REGISTRY,
  FeatureFlagApi,
  featureFlagConfig,
  type FeatureFlagApi as FeatureFlagApiContract,
  type AuthenticatedExperimentTarget,
  type AuthenticatedFeatureFlagTargetInput,
  type ExperimentCatalogueEntry,
  type ExperimentEnrolmentForCaller,
  type ExperimentEvaluationTarget,
  type ExperimentTenantPolicyForCaller,
  type ExperimentTenantPolicyInput,
  type ExperimentTenantScope,
  type FeatureFlagKey,
  type FeatureFlagReadForCaller,
  type FeatureFlagRules,
  type FeatureFlagServerConfig,
  type FeatureFlagState,
  type FeatureFlagTarget,
  type FeatureFlagTargetRequestForCaller,
  type FeatureFlagWrite,
  type FrontendFeatureFlagMap,
  type OperatorFeatureFlagCatalogue,
  type OrganizationFeatureFlagsForCaller,
  type PublicAnonymousFlagMap,
  type UserExperimentEnrolmentInput,
} from "@langwatch/feature-flag-contract";
import { OrganizationApi } from "@langwatch/organization-contract";
import type { FeatureSetup } from "@langwatch/process";
import { nowInstant } from "@langwatch/time";

import type { FeatureFlagRepositories } from "../repositories/feature-flag.repositories.ts";
import { assembleFeatureFlagConfig } from "../rules/feature-flag-config.rules.ts";
import { CachedFeatureFlagRowService } from "../services/cached-feature-flag-row.service.ts";
import { FeatureFlagService } from "../services/feature-flag.service.ts";
import { OrganizationCreatedAtCacheService } from "../services/organization-created-at-cache.service.ts";
import { UncachedFeatureFlagCacheService } from "../services/uncached-feature-flag-cache.service.ts";

/** The operator row as the cache carries it. */
export type FeatureFlagRow = { enabled: boolean; rules: FeatureFlagRules };

/**
 * One cache entry. Wrapped so a cached absence (`row: null`) stays distinct
 * from a cache miss (`undefined`) — unwrapped, a hit for an absent row
 * would shadow the registry default with `false`.
 */
export type FeatureFlagCacheSlot = { row: FeatureFlagRow | null };

/**
 * Cross-process cache for operator rows. The composition root owns the
 * backing store, key prefix and TTL. Entries hold the row rather than a
 * pre-evaluated boolean, so targeting stays a per-call computation.
 */
export interface FeatureFlagCache {
  /** `undefined` is a miss; a slot holding `row: null` is a cached absence. */
  findSlot(key: string): Promise<FeatureFlagCacheSlot | undefined>;
  set(key: string, slot: FeatureFlagCacheSlot): Promise<void>;
  delete(key: string): Promise<void>;
}

type FeatureFlagSetup = FeatureSetup<
  typeof FeatureFlagModule.dependencies,
  FeatureFlagServerConfig,
  FeatureFlagRepositories
>;

export class FeatureFlagModule implements FeatureFlagApiContract {
  static readonly contract = FeatureFlagApi;
  static readonly dependencies = {
    permissions: AuthzApi,
    organizations: OrganizationApi,
  };
  static readonly config = featureFlagConfig;

  readonly #flags: FeatureFlagService;
  readonly #permissions: AuthzApi;
  readonly #organizations: OrganizationApi;

  private constructor(flags: FeatureFlagService, dependencies: FeatureFlagSetup["dependencies"]) {
    this.#flags = flags;
    this.#permissions = dependencies.permissions;
    this.#organizations = dependencies.organizations;
  }

  static create(setup: FeatureFlagSetup): FeatureFlagModule {
    const now = () => nowInstant().epochMilliseconds;
    const flags = FeatureFlagService.create({
      repository: setup.repositories.flags,
      experiments: setup.repositories.experiments,
      rows: CachedFeatureFlagRowService.create({
        repository: setup.repositories.flags,
        cache: UncachedFeatureFlagCacheService.create(),
        now,
      }),
      config: assembleFeatureFlagConfig(setup.config),
      registry: FEATURE_FLAG_REGISTRY,
      organizationAges: OrganizationCreatedAtCacheService.create({
        organizations: setup.dependencies.organizations,
      }),
    });

    return new FeatureFlagModule(flags, setup.dependencies);
  }

  isEnabled(flagKey: FeatureFlagKey, target: FeatureFlagTarget): Promise<boolean> {
    return this.#flags.isEnabled(flagKey, target);
  }

  resolveEnabledState(
    flagKey: FeatureFlagKey,
    target: FeatureFlagTarget,
  ): Promise<FeatureFlagState> {
    return this.#flags.resolveEnabledState(flagKey, target);
  }

  resolveFrontendFlags(target: AuthenticatedExperimentTarget): Promise<FrontendFeatureFlagMap> {
    return this.#flags.resolveFrontendFlags(target);
  }

  resolvePublicAnonymousFlags(target: {
    kind: "anonymous";
    anonymousId: string;
  }): Promise<PublicAnonymousFlagMap> {
    return this.#flags.resolvePublicAnonymousFlags(target);
  }

  resolveExperimentCatalogue(
    target: ExperimentEvaluationTarget,
  ): Promise<ExperimentCatalogueEntry[]> {
    return this.#flags.resolveExperimentCatalogue(target);
  }

  setUserExperimentEnrolment(input: UserExperimentEnrolmentInput): Promise<void> {
    return this.#flags.setUserExperimentEnrolment(input);
  }

  setExperimentTenantPolicy(input: ExperimentTenantPolicyInput): Promise<void> {
    return this.#flags.setExperimentTenantPolicy(input);
  }

  listOperatorCatalogue(): Promise<OperatorFeatureFlagCatalogue> {
    return this.#flags.listOperatorCatalogue();
  }

  findEnabledFlagsForOrganization(input: Readonly<{ organizationId: string }>): Promise<string[]> {
    return this.#flags.findEnabledFlagsForOrganization(input);
  }

  setEnabled(input: FeatureFlagWrite & { enabled: boolean }): Promise<void> {
    return this.#flags.setEnabled(input);
  }

  setRules(input: FeatureFlagWrite & { rules: FeatureFlagRules }): Promise<void> {
    return this.#flags.setRules(input);
  }

  clearStoredFlag(input: FeatureFlagWrite): Promise<void> {
    return this.#flags.clearStoredFlag(input);
  }

  async isEnabledForCaller(input: FeatureFlagReadForCaller): Promise<boolean> {
    const target = await this.authorizeLooseTarget(input);

    return this.#flags.isEnabled(input.flag, target);
  }

  /**
   * Evaluates only the organizations the caller belongs to, and omits the rest
   * rather than answering false for them: a present-and-false entry would turn
   * the answer into a membership oracle.
   */
  async isEnabledByOrganizationForCaller(
    input: OrganizationFeatureFlagsForCaller,
  ): Promise<Record<string, boolean>> {
    if (input.organizationIds.length === 0) return {};

    // One membership read for the whole list.
    const memberOf = await this.#organizations.memberOrganizationIds({
      userId: input.userId,
      organizationIds: input.organizationIds,
    });
    const entries = await Promise.all(
      memberOf.map(
        async (organizationId) =>
          [
            organizationId,
            await this.#flags.isEnabled(input.flag, {
              kind: "organization",
              userId: input.userId,
              organizationId,
            }),
          ] as const,
      ),
    );

    return Object.fromEntries(entries);
  }

  async resolveFrontendFlagsForCaller(
    input: FeatureFlagTargetRequestForCaller,
  ): Promise<FrontendFeatureFlagMap> {
    const target = await this.authorizeTarget(input.userId, input.target, "flag-read");

    return this.#flags.resolveFrontendFlags(target);
  }

  async listExperimentsForCaller(
    input: FeatureFlagTargetRequestForCaller,
  ): Promise<ExperimentCatalogueEntry[]> {
    const target = await this.authorizeTarget(input.userId, input.target);
    const entries = await this.#flags.resolveExperimentCatalogue(target);

    return this.stripUnauthorizedPolicies(input.userId, target, entries);
  }

  async setExperimentEnrolmentForCaller(input: ExperimentEnrolmentForCaller): Promise<void> {
    const target = await this.authorizeTarget(input.userId, input.target);

    await this.#flags.setUserExperimentEnrolment({
      flagKey: input.flag,
      target,
      enrolled: input.enrolled,
    });
  }

  async setExperimentTenantPolicyForCaller(input: ExperimentTenantPolicyForCaller): Promise<void> {
    await this.authorizeTenantPolicyChange(input.userId, input.scope);

    await this.#flags.setExperimentTenantPolicy({
      flagKey: input.flag,
      scope: input.scope,
      policy: input.policy,
      changedByUserId: input.userId,
    });
  }

  /**
   * The exact tenant target the caller asked for, authorized at its own tier.
   * A project is checked against the organization it actually belongs to, so a
   * caller cannot pair a project with an organization it is not in.
   */
  private async authorizeTarget(
    userId: string,
    target: AuthenticatedFeatureFlagTargetInput,
    access: "flag-read" | "project-view" = "project-view",
  ): Promise<AuthenticatedExperimentTarget> {
    if (target.kind === "user") {
      return { kind: "user", userId };
    }

    if (target.kind === "organization") {
      await this.authorizeOrganizationView(userId, target.organizationId);

      return { kind: "organization", userId, organizationId: target.organizationId };
    }

    if (access === "flag-read") {
      const organizationId = await this.authorizeProjectFlagRead({
        userId,
        projectId: target.projectId,
        organizationId: target.organizationId,
      });

      return { kind: "project", userId, projectId: target.projectId, organizationId };
    }

    await this.authorizeProjectView(userId, target.projectId);
    const organizationId = await this.getProjectOrganizationId(target.projectId);
    if (organizationId !== target.organizationId) {
      throw this.projectOrganizationMismatch(target.projectId);
    }

    return { kind: "project", userId, projectId: target.projectId, organizationId };
  }

  /**
   * A flag read at a project asks organization:view on the organization that owns it, as main
   * asked no permission: a custom team role without project:view still reads its flags. An
   * unknown project, or one paired with another organization, is refused as no membership.
   */
  private async authorizeProjectFlagRead({
    userId,
    projectId,
    organizationId,
  }: {
    userId: string;
    projectId: string;
    organizationId?: string | null;
  }): Promise<string> {
    const owning = await this.findProjectOrganizationId(projectId);
    if (owning === undefined || (organizationId && owning !== organizationId)) {
      throw this.projectOrganizationMismatch(projectId);
    }
    await this.authorizeOrganizationView(userId, owning);

    return owning;
  }

  private async findProjectOrganizationId(projectId: string): Promise<string | undefined> {
    try {
      return await this.getProjectOrganizationId(projectId);
    } catch (error) {
      if (AuthzScopeNotFoundError.is(error)) return undefined;
      throw error;
    }
  }

  private async getProjectOrganizationId(projectId: string): Promise<string> {
    return scopeOrganizationId(await this.#permissions.getScope({ projectId }));
  }

  /** The compatibility target shape: optional ids rather than a tagged union. */
  private async authorizeLooseTarget(
    input: FeatureFlagReadForCaller,
  ): Promise<AuthenticatedExperimentTarget> {
    if (input.projectId) {
      const organizationId = await this.authorizeProjectFlagRead({
        userId: input.userId,
        projectId: input.projectId,
        organizationId: input.organizationId,
      });

      return {
        kind: "project",
        userId: input.userId,
        projectId: input.projectId,
        organizationId,
        userEmail: input.userEmail,
      };
    }

    if (input.organizationId) {
      await this.authorizeOrganizationView(input.userId, input.organizationId);

      return {
        kind: "organization",
        userId: input.userId,
        organizationId: input.organizationId,
        userEmail: input.userEmail,
      };
    }

    return { kind: "user", userId: input.userId, userEmail: input.userEmail };
  }

  private async authorizeProjectView(userId: string, projectId: string): Promise<void> {
    const permitted = await this.#permissions.hasPermission({
      userId,
      permission: "project:view",
      projectId,
    });
    if (!permitted) {
      throw new PermissionDeniedError({
        permission: "project:view",
        scope: { type: "project", id: projectId },
        denialReason: "no-membership",
      });
    }
  }

  private async authorizeOrganizationView(userId: string, organizationId: string): Promise<void> {
    const permitted = await this.#permissions.hasPermission({
      userId,
      permission: "organization:view",
      organizationId,
    });
    if (!permitted) {
      throw new PermissionDeniedError({
        permission: "organization:view",
        scope: { type: "organization", id: organizationId },
        denialReason: "no-membership",
      });
    }
  }

  private projectOrganizationMismatch(projectId: string): PermissionDeniedError {
    return new PermissionDeniedError({
      permission: "project:view",
      scope: { type: "project", id: projectId },
      denialReason: "no-membership",
    });
  }

  /** Tenant policies are manager data; a viewer sees the entry without them. */
  private async stripUnauthorizedPolicies(
    userId: string,
    target: AuthenticatedExperimentTarget,
    entries: ExperimentCatalogueEntry[],
  ): Promise<ExperimentCatalogueEntry[]> {
    const canManageProject =
      target.kind === "project" &&
      (await this.#permissions.hasPermission({
        userId,
        permission: "featureFlags:manageExperiments",
        projectId: target.projectId,
      }));
    const canManageOrganization =
      (target.kind === "project" || target.kind === "organization") &&
      (await this.#permissions.hasPermission({
        userId,
        permission: "featureFlags:manageExperiments",
        organizationId: target.organizationId,
      }));

    return entries.map((entry) => {
      const { projectPolicy, organizationPolicy, ...viewerEntry } = entry;

      return {
        ...viewerEntry,
        ...(canManageProject && projectPolicy ? { projectPolicy } : {}),
        ...(canManageOrganization && organizationPolicy ? { organizationPolicy } : {}),
      };
    });
  }

  private async authorizeTenantPolicyChange(
    userId: string,
    scope: ExperimentTenantScope,
  ): Promise<void> {
    const permitted = await this.#permissions.hasPermission({
      userId,
      permission: "featureFlags:manageExperiments",
      ...(scope.kind === "project"
        ? { projectId: scope.projectId }
        : { organizationId: scope.organizationId }),
    });
    if (!permitted) {
      throw new PermissionDeniedError({
        permission: "featureFlags:manageExperiments",
        scope:
          scope.kind === "project"
            ? { type: "project", id: scope.projectId }
            : { type: "organization", id: scope.organizationId },
        denialReason: "no-membership",
      });
    }
  }
}
