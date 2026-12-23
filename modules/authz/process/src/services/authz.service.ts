/**
 * ADR-092 §11 — the checking API, a service over the collector. The app
 * ADR-092 §9 — api-key principals never answer from their own bindings
 * ADR-092 §6 step RECORD — denials emit one structured log line here. That
 */
import {
  type Actor,
  type Authorization,
  type AuthorizationPurpose,
  type AuthzGetDecisionInput,
  type AuthzGetProjectAnyDecisionInput,
  type AuthzPermission,
  type AuthzScopeLineageInput,
  type AuthzScopeLineageResult,
  type DeclaredScopeTier,
  type PermissionDecision,
  type PermissionScopeArg,
  type TierOfScopeArg,
} from "@langwatch/authorization";
import {
  AuthzEngine,
  type ApiKeyPermissionCheck,
  type ApiKeyProjectDecision,
  type AuthzAccessBinding,
  type AuthzActiveOrganizationAdministrators,
  type AuthzFindActiveOrganizationAdministratorsInput,
  type AuthzFindClosedPersonalProjectsInput,
  type AuthzAccessBreakdownInput,
  type AuthzAccessBreakdownOutput,
  type AuthzCanAnyByIdsInput,
  type AuthzCanAnyByIdsOutput,
  type AuthzCanBatchByIdsInput,
  type AuthzCanBatchByIdsOutput,
  type AuthzCanBatchPermissionsByIdsOutput,
  type AuthzCanInput,
  type AuthzCheckByIdsInput,
  type AuthzCheckByIdsOutput,
  type AuthzDecision,
  type AuthzGetApiKeyProjectDecisionInput,
  type AuthzListManagedBindingsForOrganizationInput,
  type AuthzListManagedBindingsForOrganizationOutput,
  type AuthzListManagedBindingsForUserInput,
  type AuthzListManagedBindingsForUserOutput,
  type AuthzListUserBindingsInput,
  type AuthzPersonalProjectLooksInput,
  type AuthzPrincipalRef,
  type AuthzLegacyAccessNoticeInput,
  type AuthzRequireProjectPermissionInput,
  type AuthzScopeRef,
  type Authorized,
  type CollectedGrants,
  type PersonalProjectSwitches,
  scopeOrganizationId,
  AuthzScopeNotFoundError,
  type AuthzFindPermissionsBeyondCallerInput,
} from "@langwatch/authz-contract";
import type { Instant } from "@langwatch/time";

import type { AuthzAggregateReadAuditService } from "../features/read-audit/services/authz-aggregate-read-audit.service.ts";
import type { AuthzEpochRepository } from "../repositories/authz-epoch.repository.ts";
import type { AuthzLineageEpochRepository } from "../repositories/authz-lineage-epoch.repository.ts";
import type { AuthzListingRepository } from "../repositories/authz-listing.repository.ts";
import type { AuthzManagedGrantRepository } from "../repositories/authz-managed-grant.repository.ts";
import type { AuthzOrganizationPolicyRepository } from "../repositories/authz-organization-policy.repository.ts";
import type { AuthzReadRepository } from "../repositories/authz-read.repository.ts";
import { findPermissionsBeyondHeld } from "../rules/grant-escalation.rules.ts";
import { AuthorizationService } from "./authorization.service.ts";
import { AuthzCollectorService } from "./authz-collector.service.ts";
import { AuthzDecisionService } from "./authz-decision.service.ts";
import { AuthzGrantReaderService } from "./authz-grant-reader.service.ts";
import { AuthzGrantSnapshotService } from "./authz-grant-snapshot.service.ts";
import {
  AuthzIdDecisionsService,
  type BatchPermissionsInput,
} from "./authz-id-decisions.service.ts";
import { AuthzListingService } from "./authz-listing.service.ts";
import { AuthzPermissionGateService } from "./authz-permission-gate.service.ts";
import type { AuthzPersonalProjectLookService } from "./authz-personal-project-look.service.ts";
import { AuthzPersonalProjectsService } from "./authz-personal-projects.service.ts";
import type { AuthzPlatformOperatorsService } from "./authz-platform-operators.service.ts";
import { AuthzScopeLineageService } from "./authz-scope-lineage.service.ts";

/** The loose ids a caller holds before a scope ref has been resolved. */
type ScopeIds = {
  projectId?: string | undefined;
  teamId?: string | undefined;
  organizationId?: string | undefined;
};

type CheckArgs = {
  principal: AuthzPrincipalRef;
  permission: AuthzPermission;
  scope: AuthzScopeRef;
  recordsLook?: boolean | undefined;
};

export type AuthzServiceOptions = {
  repository: AuthzReadRepository;
  /** The organisation's settings read into each snapshot (ADR-201 §2); required, never off by
   *  omission. */
  policies: Pick<AuthzOrganizationPolicyRepository, "getPolicy">;
  listing: AuthzListingRepository;
  bindings: AuthzManagedGrantRepository;
  /** Omitted = never cache. */
  epoch?: AuthzEpochRepository;
  /** The organization's lineage signal; omitted = no scope lineage is held. */
  lineageEpochs?: AuthzLineageEpochRepository;
  /**
   * Internal rollout knob; omitted = cache off. The composition root supplies the env read.
   */
  cacheEnabled?: () => boolean;
  /**
   * Mirrors isDemoProject()'s dynamic env read; omitted = demo off. The composition root supplies
   * the env read.
   */
  demoProjectId?: () => string | undefined;
  /** Absolute cache-entry age bound; defaults to 30s. */
  cacheMaxAgeMs?: number;
  /** Rollout head used only by legacy app fallbacks during migration. */
  /**
   * Whether an organization has cut over to the authz engine. Seven production
   * call sites branch on the answer, so it is required.
   */
  isOnEngine: (organizationId: string) => Promise<boolean>;
  /** Finalized cutover time used by compatibility fact minting. */
  findEngineCutoverAt?: (organizationId: string) => Promise<Instant | null>;
  /** What the operators' settings say for an organization; omitted = only owners see inside. */
  findPersonalProjectSwitches?: (input: {
    organizationId: string;
  }) => Promise<PersonalProjectSwitches>;
  /** Records an allowed look inside a personal project (ADR-272); omitted = not recorded. */
  personalProjectLooks?: Pick<AuthzPersonalProjectLookService, "record" | "recordDecision">;
  /** Answers `can` at the platform; omitted = every platform question is refused. */
  platformOperators?: Pick<AuthzPlatformOperatorsService, "can">;
  /** Records a user's read of an aggregate (ADR-177 decision 9); omitted = not audited. */
  aggregateReads?: Pick<AuthzAggregateReadAuditService, "auditRead">;
};

const CLOSED_TO_ALL_BUT_OWNERS: PersonalProjectSwitches = { isOpen: false };

const RECORDS_NO_LOOK = {
  record: async () => undefined,
  recordDecision: async () => undefined,
};

export class AuthzService {
  static create(options: AuthzServiceOptions): AuthzService {
    const scopeLineage = AuthzScopeLineageService.create({
      repository: options.repository,
      cacheEnabled: options.cacheEnabled,
      signal: options.lineageEpochs,
    });
    const collector = AuthzCollectorService.create({
      reader: options.repository,
      lineage: scopeLineage,
      policies: options.policies,
    });

    return new AuthzService({
      collector,
      bindingReader: AuthzGrantReaderService.create({
        bindings: options.bindings,
        listing: options.listing,
      }),
      snapshots: AuthzGrantSnapshotService.create(collector, options),
      scopeLineage,
      options,
    });
  }

  private readonly engine = new AuthzEngine();

  private readonly idDecisions: AuthzIdDecisionsService;

  private readonly decisionCore: AuthzDecisionService;

  private readonly gate: AuthzPermissionGateService;

  readonly personalProjects: AuthzPersonalProjectsService;

  private readonly collector: AuthzCollectorService;
  private readonly bindingReader: AuthzGrantReaderService;
  private readonly listings: AuthzListingService;
  private readonly scopeLineage: AuthzScopeLineageService;
  private readonly options: AuthzServiceOptions;
  private readonly proofs: AuthorizationService;

  private constructor({
    collector,
    bindingReader,
    snapshots,
    scopeLineage,
    options,
  }: {
    collector: AuthzCollectorService;
    bindingReader: AuthzGrantReaderService;
    snapshots: AuthzGrantSnapshotService;
    scopeLineage: AuthzScopeLineageService;
    options: AuthzServiceOptions;
  }) {
    this.collector = collector;
    this.bindingReader = bindingReader;
    this.listings = AuthzListingService.create({ listing: options.listing });
    this.scopeLineage = scopeLineage;
    this.options = options;
    const { epoch } = options;
    const looks = options.personalProjectLooks ?? RECORDS_NO_LOOK;
    this.personalProjects = AuthzPersonalProjectsService.create({
      engine: this.engine,
      reader: options.repository,
      collector,
      lineage: scopeLineage,
      snapshots,
      switchesOf: options.findPersonalProjectSwitches ?? (async () => CLOSED_TO_ALL_BUT_OWNERS),
      looks,
    });
    this.proofs = AuthorizationService.create({
      authz: this,
      collector,
      sharedReads: options.repository,
      personalProjects: this.personalProjects,
      looks,
      ...(epoch ? { epochReader: (input) => epoch.findEpoch(input) } : {}),
      ...(options.cacheEnabled ? { cacheEnabled: options.cacheEnabled } : {}),
    });
    this.decisionCore = AuthzDecisionService.create({
      engine: this.engine,
      snapshots,
      personalProjects: this.personalProjects,
      looks,
    });
    this.idDecisions = AuthzIdDecisionsService.create({
      engine: this.engine,
      collector,
      snapshots,
      getScope: (ids) => this.getScope(ids),
      recordDenial: (denial) => this.decisionCore.recordDenial(denial),
      personalProjects: this.personalProjects,
      looks,
    });
    this.gate = AuthzPermissionGateService.create({
      check: (args) => this.check(args),
      proofs: this.proofs,
      collector,
      ...(options.aggregateReads ? { aggregateReads: options.aggregateReads } : {}),
      can: (input) => this.can(input),
      canAnyByIds: (args) => this.canAnyByIds(args),
      checkByIds: (args) => this.checkByIds(args),
      getScope: (ids) => this.getScope(ids),
    });
  }

  async check(args: CheckArgs): Promise<AuthzDecision> {
    const { decision } = await this.checkDetailed(args);

    return decision;
  }

  /** check() plus the collected snapshot; see AuthzDecisionService. */
  checkDetailed(args: CheckArgs): Promise<{ decision: AuthzDecision; grants: CollectedGrants }> {
    return this.decisionCore.checkDetailed(args);
  }

  async can(args: AuthzCanInput): Promise<boolean> {
    const { scope } = args;
    if (scope.type === "platform") {
      return (await this.options.platformOperators?.can(args)) ?? false;
    }
    const decision = await this.check({ ...args, scope });

    return decision.allowed;
  }

  async isOnEngine({ organizationId }: { organizationId: string }): Promise<boolean> {
    return this.options.isOnEngine(organizationId);
  }

  async findEngineCutoverAt({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<Instant | null> {
    return this.options.findEngineCutoverAt?.(organizationId) ?? null;
  }

  /** Organization's "administrator who can sign in": role ADMIN and a seat not disabled. */
  async findActiveOrganizationAdministrators({
    organizationId,
  }: AuthzFindActiveOrganizationAdministratorsInput): Promise<AuthzActiveOrganizationAdministrators> {
    return this.options.repository.findActiveAdministratorIds({ organizationId });
  }

  /** Decides one permission and mints its witness, or refuses; see AuthzPermissionGateService. */
  authorize<Tier extends DeclaredScopeTier, Permission extends AuthzPermission>(input: {
    principal: AuthzPrincipalRef;
    permission: Permission;
    scope: Extract<AuthzScopeRef, { type: Tier }>;
    proof?: Readonly<{ actor: Actor; purpose: AuthorizationPurpose; apiKeyId?: string }>;
  }): Promise<Authorized<Tier, Permission> & Readonly<{ authorization: Authorization | null }>> {
    return this.gate.authorize(input);
  }

  /** The own-only proof for platform code reading its own project; nothing is evaluated. */
  authorizeInternal: AuthorizationService["authorizeInternal"] = (args) =>
    this.proofs.authorizeInternal(args);

  /** The caller's full effective permission set at a scope; see AuthzDecisionService. */
  effectivePermissions(args: {
    principal: AuthzPrincipalRef;
    scope: AuthzScopeRef;
  }): Promise<AuthzPermission[]> {
    return this.decisionCore.effectivePermissions(args);
  }

  /** The set at a scope and at its organization, from one snapshot; see AuthzDecisionService. */
  effectivePermissionsWithOrganization(args: {
    principal: AuthzPrincipalRef;
    scope: AuthzScopeRef;
  }): Promise<{ permissions: AuthzPermission[]; organizationPermissions: AuthzPermission[] }> {
    return this.decisionCore.effectivePermissionsWithOrganization(args);
  }

  /**
   * What of these permissions the caller does not hold at the scope (inherited from above
   * included). A scope outside the organization holds nothing, so all of them come back.
   */
  async findPermissionsBeyondCaller({
    organizationId,
    caller,
    scope,
    permissions,
  }: AuthzFindPermissionsBeyondCallerInput): Promise<string[]> {
    if (permissions.length === 0) return [];
    const ref = await this.getScope({
      ...(scope.type === "project" ? { projectId: scope.id } : {}),
      ...(scope.type === "team" ? { teamId: scope.id } : {}),
      ...(scope.type === "organization" ? { organizationId: scope.id } : {}),
    });
    if (scopeOrganizationId(ref) !== organizationId) return [...new Set(permissions)];
    const held = await this.effectivePermissions({ principal: caller, scope: ref });

    return findPermissionsBeyondHeld({ requested: permissions, held });
  }

  /**
   * The same question as `check`, asked with the ids a caller already holds instead of a
   * resolved scope ref.
   */
  checkByIds(args: AuthzCheckByIdsInput): Promise<AuthzCheckByIdsOutput> {
    return this.idDecisions.checkByIds(args);
  }

  /**
   * "Any one of these is enough", in the order given, first allow wins. One
   * scope resolution and one collection serve every candidate.
   */
  canAnyByIds(args: AuthzCanAnyByIdsInput): Promise<AuthzCanAnyByIdsOutput> {
    return this.idDecisions.canAnyByIds(args);
  }

  /** One permission across many scopes in one organization: one collection, N pure decisions. */
  canBatchByIds(args: AuthzCanBatchByIdsInput): Promise<AuthzCanBatchByIdsOutput> {
    return this.idDecisions.canBatchByIds(args);
  }

  /** MANY permissions across many scopes in one organization — and still ONE collection. */
  canBatchPermissionsByIds(
    args: BatchPermissionsInput,
  ): Promise<AuthzCanBatchPermissionsByIdsOutput> {
    return this.idDecisions.canBatchPermissionsByIds(args);
  }

  /** Of these projects, the personal ones whose content is closed to the asker. */
  findClosedPersonalProjects(
    args: AuthzFindClosedPersonalProjectsInput,
  ): Promise<ReadonlySet<string>> {
    return this.personalProjects.findClosed(args);
  }

  /** Of these projects, other people's personal ones the asker sees inside; see `AuthzApi`. */
  findPersonalProjectLooks(args: AuthzPersonalProjectLooksInput): Promise<ReadonlySet<string>> {
    return this.personalProjects.findLooks(args);
  }

  /** Records a bulk read's look into the personal projects among these; see `AuthzApi`. */
  recordPersonalProjectLooks(args: AuthzPersonalProjectLooksInput): Promise<void> {
    return this.personalProjects.recordLooks(args);
  }

  /**
   * Most-specific-first, the order every seam resolves in: an explicit project or team wins over
   * the organization it sits in.
   */
  async getScope({ projectId, teamId, organizationId }: ScopeIds): Promise<AuthzScopeRef> {
    let scope: AuthzScopeRef | null = null;
    if (projectId) scope = await this.collector.findScopeRef({ projectId });
    else if (teamId) scope = await this.collector.findScopeRef({ teamId });
    else if (organizationId) scope = await this.collector.findScopeRef({ organizationId });
    if (!scope) throw new AuthzScopeNotFoundError({ projectId, teamId, organizationId });
    return scope;
  }

  async checkScopeLineage(args: AuthzScopeLineageInput): Promise<AuthzScopeLineageResult> {
    return this.scopeLineage.check(args);
  }

  /** Project's moved or archived fact for this organization; throws so the delivery retries. */
  lineageChanged(input: { organizationId: string }): Promise<void> {
    return this.scopeLineage.lineageChanged(input);
  }

  getDecision(args: AuthzGetDecisionInput): Promise<PermissionDecision> {
    return this.gate.getDecision(args);
  }

  getProjectAnyDecision(args: AuthzGetProjectAnyDecisionInput): Promise<PermissionDecision> {
    return this.gate.getProjectAnyDecision(args);
  }

  hasPermission<Permission extends AuthzPermission>(
    check: {
      userId: string;
      permission: Permission;
      recordsLook?: boolean | undefined;
    } & PermissionScopeArg<Permission>,
  ): Promise<boolean> {
    return this.gate.hasPermission(check);
  }

  authorizePermission<
    Permission extends AuthzPermission,
    ScopeArg extends PermissionScopeArg<Permission>,
  >(
    check: { userId: string; permission: Permission } & ScopeArg,
  ): Promise<Authorized<TierOfScopeArg<ScopeArg>, Permission>> {
    return this.gate.authorizePermission(check);
  }

  authorizeProjectPermission(args: AuthzRequireProjectPermissionInput): Promise<void> {
    return this.gate.authorizeProjectPermission(args);
  }

  hasApiKeyPermission(args: ApiKeyPermissionCheck): Promise<boolean> {
    return this.gate.hasApiKeyPermission(args);
  }

  getApiKeyProjectDecision(
    args: AuthzGetApiKeyProjectDecisionInput,
  ): Promise<ApiKeyProjectDecision> {
    return this.gate.getApiKeyProjectDecision(args);
  }

  listUserBindings(args: AuthzListUserBindingsInput): Promise<AuthzAccessBinding[]> {
    return this.listings.listUserBindings(args);
  }

  listOrganizationBindings: AuthzListingService["listOrganizationBindings"] = (args) =>
    this.listings.listOrganizationBindings(args);
  listUserAndGroupBindings: AuthzListingService["listUserAndGroupBindings"] = (args) =>
    this.listings.listUserAndGroupBindings(args);
  listScopeBindings: AuthzListingService["listScopeBindings"] = (args) =>
    this.listings.listScopeBindings(args);
  listApiKeyBindings: AuthzListingService["listApiKeyBindings"] = (args) =>
    this.listings.listApiKeyBindings(args);
  listGroupBindings: AuthzListingService["listGroupBindings"] = (args) =>
    this.listings.listGroupBindings(args);
  listTeamMemberBindings: AuthzListingService["listTeamMemberBindings"] = (args) =>
    this.listings.listTeamMemberBindings(args);
  listBindingsForSynthesis: AuthzListingService["listBindingsForSynthesis"] = (args) =>
    this.listings.listBindingsForSynthesis(args);
  listUserCreatedRoles: AuthzListingService["listUserCreatedRoles"] = (args) =>
    this.listings.listUserCreatedRoles(args);
  findRolePermissions: AuthzListingService["findRolePermissions"] = (args) =>
    this.listings.findRolePermissions(args);

  wouldFirstBindingDisableLegacyAccess(args: AuthzLegacyAccessNoticeInput): Promise<boolean> {
    return this.bindingReader.wouldFirstBindingDisableLegacyAccess(args);
  }

  listManagedBindingsForUser(
    args: AuthzListManagedBindingsForUserInput,
  ): Promise<AuthzListManagedBindingsForUserOutput> {
    return this.bindingReader.listForUser(args);
  }

  listManagedBindingsForOrganization(
    args: AuthzListManagedBindingsForOrganizationInput,
  ): Promise<AuthzListManagedBindingsForOrganizationOutput> {
    return this.bindingReader.listForOrganization(args);
  }

  getAccessBreakdown(args: AuthzAccessBreakdownInput): Promise<AuthzAccessBreakdownOutput> {
    return this.bindingReader.getAccessBreakdown(args);
  }

  /** ADR-092 §6: the walk for a decision, against the current snapshot. */
  explainDecision(args: { decision: AuthzDecision }): Promise<string[]> {
    return this.decisionCore.explainDecision(args);
  }
}
