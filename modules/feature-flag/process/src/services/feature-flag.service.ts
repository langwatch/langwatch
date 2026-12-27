import {
  isExperimentVisibleToTarget,
  deriveRuleOutcome,
  ruleContextForTarget,
  resolveExperimentDecision,
  readNeedsOrganizationAge,
  type ExperimentCatalogueEntry,
  type ExperimentEvaluationTarget,
  type ExperimentTenantPolicy,
  type ExperimentTenantScope,
  type AuthenticatedExperimentTarget,
  type FeatureFlagConfig,
  type FeatureFlagKey,
  type FeatureFlagRegistry,
  type PublicAnonymousFlagMap,
  type FeatureFlagRules,
  type FeatureFlagWrite,
  type FrontendFeatureFlag,
  type FrontendFeatureFlagMap,
  type OperatorFeatureFlagCatalogue,
  type RuleEvaluationContext,
  type FeatureFlagState,
  type FeatureFlagTarget,
  FeatureFlagExperimentUnavailableError,
  UnknownFeatureFlagExperimentError,
} from "@langwatch/feature-flag-contract";

import type {
  ExperimentSubject,
  FeatureFlagExperimentRepository,
} from "../repositories/feature-flag-experiment-setting.repository.ts";
import type { FeatureFlagRepository } from "../repositories/feature-flag.repository.ts";
import { operatorCatalogueOf } from "../rules/feature-flag-catalogue.rules.ts";
import { deploymentDefaultOf } from "../rules/feature-flag-config.rules.ts";
import {
  isExperimentFlag,
  isRegisteredFlag,
  tenantPolicyOf,
} from "../rules/feature-flag-registry.rules.ts";
import { UNREADABLE_ROW, type FeatureFlagRowStore } from "./cached-feature-flag-row.service.ts";
import type { OrganizationCreatedAtCacheService } from "./organization-created-at-cache.service.ts";
import { RenamedFeatureFlagRowService } from "./renamed-feature-flag-row.service.ts";

/** Resolution, experiments and the operator store, over this feature's own repositories. */
export class FeatureFlagService {
  private readonly rows: FeatureFlagRowStore;
  private readonly repository: FeatureFlagRepository;
  private readonly renamed: RenamedFeatureFlagRowService;
  private readonly experiments: FeatureFlagExperimentRepository;
  private readonly config: FeatureFlagConfig;
  private readonly registry: FeatureFlagRegistry;
  private readonly organizationAges: OrganizationCreatedAtCacheService;

  private constructor({
    rows,
    repository,
    experiments,
    config,
    registry,
    organizationAges,
  }: {
    rows: FeatureFlagRowStore;
    repository: FeatureFlagRepository;
    experiments: FeatureFlagExperimentRepository;
    config: FeatureFlagConfig;
    registry: FeatureFlagRegistry;
    organizationAges: OrganizationCreatedAtCacheService;
  }) {
    this.rows = rows;
    this.repository = repository;
    this.renamed = RenamedFeatureFlagRowService.create({ rows, repository, registry });
    this.experiments = experiments;
    this.config = config;
    this.registry = registry;
    this.organizationAges = organizationAges;
  }

  static create(options: {
    rows: FeatureFlagRowStore;
    repository: FeatureFlagRepository;
    experiments: FeatureFlagExperimentRepository;
    config: FeatureFlagConfig;
    registry: FeatureFlagRegistry;
    organizationAges: OrganizationCreatedAtCacheService;
  }): FeatureFlagService {
    return new FeatureFlagService({
      rows: options.rows,
      repository: options.repository,
      experiments: options.experiments,
      config: options.config,
      registry: options.registry,
      organizationAges: options.organizationAges,
    });
  }

  async isEnabled(flagKey: FeatureFlagKey, target: FeatureFlagTarget): Promise<boolean> {
    const resolved = await this.resolve(flagKey, target);
    if (resolved !== UNREADABLE_ROW) return resolved;
    const definition = this.registry.getDefinition(flagKey);
    if (definition.whenUnreadable === "off") return false;
    return deploymentDefaultOf({ definition, isSaas: this.config.isSaas });
  }

  async resolveEnabledState(
    flagKey: FeatureFlagKey,
    target: FeatureFlagTarget,
  ): Promise<FeatureFlagState> {
    const resolved = await this.resolve(flagKey, target, { isAgeRequired: true });
    if (resolved === UNREADABLE_ROW) return "unreadable";
    return resolved ? "on" : "off";
  }

  /**
   * Override, then force-enable, then the stored row, then the default; a failed read says so.
   * `isAgeRequired`: a creation date an age rule needs and cannot read is a failed read too.
   */
  private async resolve(
    flagKey: FeatureFlagKey,
    target: FeatureFlagTarget,
    { isAgeRequired = false }: { isAgeRequired?: boolean } = {},
  ): Promise<boolean | typeof UNREADABLE_ROW> {
    const definition = this.registry.getDefinition(flagKey);
    const override = this.config.overrides.get(flagKey);
    if (override !== undefined) return override;
    if (this.config.forceEnabled.has(flagKey)) return true;
    const stored = await this.resolveStoredValue({
      flagKey,
      context: ruleContextForTarget(target),
      isAgeRequired,
    });
    if (stored === UNREADABLE_ROW || typeof stored === "boolean") return stored;
    return deploymentDefaultOf({ definition, isSaas: this.config.isSaas });
  }

  async resolveFrontendFlags(
    target: AuthenticatedExperimentTarget,
  ): Promise<FrontendFeatureFlagMap> {
    const availability = await Promise.all(
      this.registry.browserVisibleKeys.map(
        async (flag) => [flag, await this.isEnabled(flag, target)] as const,
      ),
    );
    const decided = await this.decideExperiments({
      target,
      availability: new Map(availability),
    });

    return this.toFlagMap(
      availability.map(([flag, available]) => [flag, decided.get(flag) ?? available]),
    );
  }

  async resolvePublicAnonymousFlags(target: {
    kind: "anonymous";
    anonymousId: string;
  }): Promise<PublicAnonymousFlagMap> {
    const resolved = await Promise.all(
      this.registry.publicAnonymousKeys.map(
        async (flag) => [flag, await this.isEnabled(flag, target)] as const,
      ),
    );

    return this.registry.publicAnonymousMapSchema.parse(Object.fromEntries(resolved));
  }

  /** Every browser-visible key, present exactly once, parsed not asserted. */
  private toFlagMap(
    entries: readonly (readonly [FrontendFeatureFlag, boolean])[],
  ): FrontendFeatureFlagMap {
    const resolved = new Map(entries);

    return this.registry.frontendMapSchema.parse(
      Object.fromEntries(
        this.registry.browserVisibleKeys.map((flag) => [flag, resolved.get(flag) ?? false]),
      ),
    );
  }

  async resolveExperimentCatalogue(
    target: ExperimentEvaluationTarget,
  ): Promise<ExperimentCatalogueEntry[]> {
    const visible = this.registry
      .experiments()
      .filter(({ experiment }) => isExperimentVisibleToTarget({ experiment, target }));
    if (visible.length === 0) {
      return [];
    }

    const settings = await this.readSettings({
      target,
      flagKeys: visible.map(({ key }) => key),
    });

    const entries = await Promise.all(
      visible.map(async ({ key, experiment }) => {
        const available = await this.isEnabled(key, target);
        const projectPolicy = settings.policyFor("PROJECT", key);
        const organizationPolicy = settings.policyFor("ORGANIZATION", key);
        const { enabled, decision } = resolveExperimentDecision({
          experiment,
          target,
          available,
          projectPolicy,
          organizationPolicy,
          userEnrolled: settings.enrolled(key),
        });

        // Registry metadata alone must not announce an unreleased
        // experiment, so an unavailable one is omitted rather than listed
        // as present-and-off. A tenant-disabled experiment is still
        // available, so it stays visible for the owner to re-enable.
        if (!available) {
          return undefined;
        }

        return {
          key,
          title: experiment.title,
          summary: experiment.summary,
          catalogueVersion: experiment.catalogueVersion,
          enabled,
          decision,
          userEnrolled: settings.enrolled(key),
          ...(target.kind === "project" ? { projectPolicy } : {}),
          ...(target.kind === "project" || target.kind === "organization"
            ? { organizationPolicy }
            : {}),
        };
      }),
    );

    return entries.filter((entry): entry is ExperimentCatalogueEntry => !!entry);
  }

  async setUserExperimentEnrolment({
    flagKey,
    target,
    enrolled,
  }: {
    flagKey: FrontendFeatureFlag;
    target: AuthenticatedExperimentTarget;
    enrolled: boolean;
  }): Promise<void> {
    this.assertExperiment(flagKey);

    // Leaving removes the row rather than storing a negative, so a later
    // tenant `enabled` still reaches this person.
    if (!enrolled) {
      await this.experiments.remove({
        flagKey,
        subjectType: "USER",
        subjectId: target.userId,
      });

      return;
    }

    // Joining is only possible for someone the experiment is actually open
    // to, so an enrolment row can never exist for a person outside the
    // rollout.
    const available = await this.isEnabled(flagKey, target);
    if (!available) {
      throw new FeatureFlagExperimentUnavailableError();
    }

    await this.experiments.upsert({
      flagKey,
      subjectType: "USER",
      subjectId: target.userId,
      enabled: true,
      changedByUserId: target.userId,
    });
  }

  private assertExperiment(flagKey: string): void {
    if (isExperimentFlag({ registry: this.registry, flagKey })) return;
    throw new UnknownFeatureFlagExperimentError();
  }

  async setExperimentTenantPolicy({
    flagKey,
    scope,
    policy,
    changedByUserId,
  }: {
    flagKey: FrontendFeatureFlag;
    scope: ExperimentTenantScope;
    policy: ExperimentTenantPolicy;
    changedByUserId: string;
  }): Promise<void> {
    this.assertExperiment(flagKey);

    const subject: ExperimentSubject =
      scope.kind === "project"
        ? { subjectType: "PROJECT", subjectId: scope.projectId }
        : { subjectType: "ORGANIZATION", subjectId: scope.organizationId };

    if (policy === "inherit") {
      await this.experiments.remove({ flagKey, ...subject });

      return;
    }

    await this.experiments.upsert({
      flagKey,
      ...subject,
      enabled: policy === "enabled",
      changedByUserId,
    });
  }

  private async decideExperiments({
    target,
    availability,
  }: {
    target: ExperimentEvaluationTarget;
    availability: Map<string, boolean>;
  }): Promise<Map<string, boolean>> {
    const visible = this.registry
      .experiments()
      .filter(({ experiment }) => isExperimentVisibleToTarget({ experiment, target }));
    // An experiment this target cannot see reads as off rather than falling
    // through to its raw availability.
    const decided = new Map<string, boolean>();
    for (const { key } of this.registry.experiments()) {
      if (!visible.some((candidate) => candidate.key === key)) {
        decided.set(key, false);
      }
    }

    if (visible.length === 0) {
      return decided;
    }

    const settings = await this.readSettings({
      target,
      flagKeys: visible.map(({ key }) => key),
    });
    for (const { key, experiment } of visible) {
      const { enabled } = resolveExperimentDecision({
        experiment,
        target,
        available: availability.get(key) ?? false,
        projectPolicy: settings.policyFor("PROJECT", key),
        organizationPolicy: settings.policyFor("ORGANIZATION", key),
        userEnrolled: settings.enrolled(key),
      });
      decided.set(key, enabled);
    }

    return decided;
  }

  private async readSettings({
    target,
    flagKeys,
  }: {
    target: ExperimentEvaluationTarget;
    flagKeys: readonly string[];
  }): Promise<{
    policyFor: (subjectType: "PROJECT" | "ORGANIZATION", flagKey: string) => ExperimentTenantPolicy;
    enrolled: (flagKey: string) => boolean;
  }> {
    const subjects: ExperimentSubject[] = [];
    if (target.kind !== "anonymous") {
      subjects.push({ subjectType: "USER", subjectId: target.userId });
    }

    if (target.kind === "project") {
      subjects.push({ subjectType: "PROJECT", subjectId: target.projectId });
    }

    if (target.kind === "project" || target.kind === "organization") {
      subjects.push({ subjectType: "ORGANIZATION", subjectId: target.organizationId });
    }

    const rows = await this.experiments.findForSubjects({ flagKeys, subjects });
    const bySubject = new Map(
      rows.map((row) => [`${row.subjectType} ${row.flagKey}`, row.enabled]),
    );

    return {
      policyFor: (subjectType, flagKey) =>
        tenantPolicyOf({ stored: bySubject.get(`${subjectType} ${flagKey}`) }),
      enrolled: (flagKey) => bySubject.get(`USER ${flagKey}`) === true,
    };
  }

  private async resolveStoredValue({
    flagKey,
    context,
    isAgeRequired,
  }: {
    flagKey: string;
    context: RuleEvaluationContext;
    isAgeRequired: boolean;
  }): Promise<boolean | null | typeof UNREADABLE_ROW> {
    const row = await this.renamed.findRow(flagKey);
    if (row === null || row === UNREADABLE_ROW) {
      return row;
    }

    const aged = await this.withOrganizationAge(row.rules, context, flagKey);
    if (aged === UNREADABLE_ROW && isAgeRequired) return UNREADABLE_ROW;
    // An unknown date matches no age rule, so a database blip never widens a rollout.
    const known = aged === UNREADABLE_ROW ? { ...context, organizationCreatedAt: null } : aged;
    const ruleHit = deriveRuleOutcome(row.rules, known, flagKey);

    return ruleHit ?? row.enabled;
  }

  /**
   * Fills in `organizationCreatedAt` for a read whose flag carries a "new organizations" rule,
   * so no caller has to know the rule exists.
   */
  private async withOrganizationAge(
    rules: FeatureFlagRules,
    context: RuleEvaluationContext,
    flagKey: string,
  ): Promise<RuleEvaluationContext | typeof UNREADABLE_ROW> {
    if (context.organizationCreatedAt !== undefined) {
      return context;
    }

    if (!context.organizationId) {
      return context;
    }

    if (!readNeedsOrganizationAge({ rules, ctx: context, flagKey })) {
      return context;
    }

    try {
      const organizationCreatedAt = await this.organizationAges.readCreatedAt(
        context.organizationId,
      );
      return { ...context, organizationCreatedAt };
    } catch {
      return UNREADABLE_ROW;
    }
  }

  /**
   * Every registered, stored or configured key that resolves on for the organization, sorted.
   * A stored key the registry no longer knows is left out: nothing in the product reads it.
   */
  async findEnabledFlagsForOrganization(
    input: Readonly<{ organizationId: string }>,
  ): Promise<string[]> {
    const stored = await this.repository.findAll();
    const candidates = new Set<string>([
      ...this.registry.definitions.map(({ key }) => key),
      ...stored.map(({ key }) => key),
      ...this.config.overrides.keys(),
      ...this.config.forceEnabled,
    ]);
    const target = { kind: "organization" as const, organizationId: input.organizationId };
    const resolved = await Promise.all(
      [...candidates]
        .filter((flagKey) => isRegisteredFlag({ registry: this.registry, flagKey }))
        .map(async (key) => ({
          key,
          enabled: await this.isEnabled(key as FeatureFlagKey, target),
        })),
    );
    return resolved
      .filter(({ enabled }) => enabled)
      .map(({ key }) => key)
      .toSorted();
  }

  async listOperatorCatalogue(): Promise<OperatorFeatureFlagCatalogue> {
    const stored = await this.repository.findAll();
    return operatorCatalogueOf({ registry: this.registry, stored, config: this.config });
  }

  async setEnabled({
    key,
    enabled,
    lastEditedBy,
  }: FeatureFlagWrite & { enabled: boolean }): Promise<void> {
    this.registry.getDefinition(key);

    await this.renamed.adopt({ key, lastEditedBy });
    await this.repository.upsertEnabled({ key, enabled, lastEditedBy });
    await this.rows.invalidate(key);
  }

  async setRules({
    key,
    rules,
    lastEditedBy,
  }: FeatureFlagWrite & { rules: FeatureFlagRules }): Promise<void> {
    const definition = this.registry.getDefinition(key);

    await this.renamed.adopt({ key, lastEditedBy });
    await this.repository.upsertRules({
      key,
      rules,
      seedEnabled: deploymentDefaultOf({ definition, isSaas: this.config.isSaas }),
      lastEditedBy,
    });
    await this.rows.invalidate(key);
  }

  async clearStoredFlag({ key }: FeatureFlagWrite): Promise<void> {
    await this.renamed.clear(key);
  }
}
