import { type AuthzPermission, isAggregateProjectKind } from "@langwatch/authorization";
import {
  AuthzApi as AuthzApiToken,
  authzBrowserConfig,
  authzServerConfig,
  type AuthzApi,
  type AuthzAttachBindingsInput,
  type AuthzAttachBindingsOutput,
  type AuthzAttachResourceGrantInput,
  type AuthzCaller,
  type AuthzChangeBindingRoleInput,
  type AuthzDefineRoleInput,
  type AuthzDeleteRoleInput,
  type AuthzGrantsService,
  type AuthzOffboardMemberInput,
  type AuthzRevokeBindingsInput,
  type AuthzRevokeBindingsWhereInput,
  type AuthzRevokeBindingsWhereOutput,
  type AuthzRevokeResourceGrantsInput,
  type EffectivePermissions,
  type AuthzServerConfig,
  AuthzScopeNotFoundError,
  type AuthzScopeRef,
  PLATFORM_OPERATOR_PERMISSIONS,
  authzUserDeactivatedInputSchema,
  newAuthzGrantId,
} from "@langwatch/authz-contract";
import type { EventingCommandSender, PriorEventsRead } from "@langwatch/eventing";
import type { FeatureSetup } from "@langwatch/process";
import type { SystemMigration } from "@langwatch/system-migrations";

import type { AuthzChannels } from "../channels/authz.channels.ts";
import type { RecordAggregateReadCommandData } from "../eventing/authz-aggregate-read.events.ts";
import {
  type AuthzAggregateReadDefinition,
  buildAuthzAggregateReadPipeline,
} from "../eventing/authz-aggregate-read.pipeline.ts";
import { type AuthzGrantPipeline, EventingAuthzAdapter } from "../eventing/authz-grant.pipeline.ts";
import { EventingAuthzLedgerAdapter } from "../eventing/authz-grant.store.ts";
import type { RecordMemberOffboardedCommandData } from "../eventing/authz-member-offboarded.events.ts";
import {
  type AuthzMemberOffboardedDefinition,
  buildAuthzMemberOffboardedPipeline,
} from "../eventing/authz-member-offboarded.pipeline.ts";
import { AuthzAggregateReadAuditService } from "../features/read-audit/services/authz-aggregate-read-audit.service.ts";
import { AuthzBraidedReadAuditService } from "../features/read-audit/services/authz-braided-read-audit.service.ts";
import {
  type AttachGrantLedgerInput,
  type AuthzEngineLedger,
  type ChangeGrantRoleLedgerInput,
  type DefineRoleLedgerInput,
  type DeleteRoleLedgerInput,
  LegacyImportAuthzGrantMigration,
  type RevokeGrantLedgerInput,
} from "../migrations/legacy-import.authz-grant.migration.ts";
import type { AuthzRepositories } from "../repositories/authz.repositories.ts";
import { EventingAuthzGrantRepository } from "../repositories/eventing/eventing.authz-grant.repository.ts";
import { bindingWire } from "../rules/role-binding-read-back.rules.ts";
import { AuthzAdmissionService } from "../services/authz-admission.service.ts";
import { AuthzBillingRoleService } from "../services/authz-billing-role.service.ts";
import { AuthzBraidReleaseService } from "../services/authz-braid-release.service.ts";
import { AuthzBraidTargetsService } from "../services/authz-braid-targets.service.ts";
import { AuthzBraidService } from "../services/authz-braid.service.ts";
import { AuthzContentPermissionService } from "../services/authz-content-permission.service.ts";
import { AuthzCutoverGateService } from "../services/authz-cutover-gate.service.ts";
import { AuthzGrantIdentityService } from "../services/authz-grant-identity.service.ts";
import {
  type AuthzGrantsCommandDispatcher,
  AuthzCommandDispatcherService,
} from "../services/authz-grants-command-dispatcher.service.ts";
import { AuthzGrantsService as AuthzGrantWriteService } from "../services/authz-grants.service.ts";
import { AuthzMemberOffboardedNoticeService } from "../services/authz-member-offboarded-notice.service.ts";
import { AuthzOrganizationPolicyService } from "../services/authz-organization-policy.service.ts";
import { AuthzOwnerOnlyService } from "../services/authz-owner-only.service.ts";
import { AuthzPersonalProjectLookService } from "../services/authz-personal-project-look.service.ts";
import { AuthzPersonalProjectSwitchService } from "../services/authz-personal-project-switch.service.ts";
import { AuthzPlatformOperatorsService } from "../services/authz-platform-operators.service.ts";
import { AuthzProjectMembersService } from "../services/authz-project-members.service.ts";
import { AuthzRoleWritesService } from "../services/authz-role-writes.service.ts";
import { AuthzSessionVersionService } from "../services/authz-session-version.service.ts";
import { AuthzUserStandingService } from "../services/authz-user-standing.service.ts";
import { AuthzViewerRightService } from "../services/authz-viewer-right.service.ts";
import { AuthzService as AuthzPermissionService } from "../services/authz.service.ts";

type AuthzPipeline = AuthzGrantPipeline;

/**
 * Private server-side compatibility seam for callers whose legacy operations
 * cannot yet be expressed by the smaller high-level grant verbs. It remains
 * behind AuthzGrantsService and is never exported from the package root.
 */
export interface AuthzCompatibilityLedger {
  attachBindings(
    args: Omit<AuthzAttachBindingsInput, "caller">,
  ): Promise<AuthzAttachBindingsOutput>;
  attachResourceGrant(args: AuthzAttachResourceGrantInput): Promise<void>;
  revokeResourceGrants(args: AuthzRevokeResourceGrantsInput): Promise<void>;
  findLiveSharedProjectGrants: AuthzApi["findLiveSharedProjectGrants"];
  attachSharedProjectGrant: AuthzApi["attachSharedProjectGrant"];
  awaitSharedProjectGrants: AuthzApi["awaitSharedProjectGrants"];
  revokeSharedProjectGrants: AuthzApi["revokeSharedProjectGrants"];
  changeBindingRole(args: Omit<AuthzChangeBindingRoleInput, "caller">): Promise<void>;
  revokeBindings(args: AuthzRevokeBindingsInput): Promise<void>;
  revokeBindingsWhere(args: AuthzRevokeBindingsWhereInput): Promise<AuthzRevokeBindingsWhereOutput>;
  offboardMember(args: AuthzOffboardMemberInput): Promise<void>;
  defineRole(args: AuthzDefineRoleInput): Promise<void>;
  deleteRole(args: AuthzDeleteRoleInput): Promise<void>;
}

export type AuthzSetup = FeatureSetup<
  Readonly<{}>,
  AuthzServerConfig,
  AuthzRepositories,
  AuthzChannels
>;

/** The grant pipeline's read of its own log; empty until its registration hands one over. */
type OwnEventsSeat = { read: PriorEventsRead | undefined };

/**
 * The legacy import speaks the command vocabulary directly: it supplies
 * content-derived command ids and business times, through the same
 * dispatcher as live writes, so there is one producer topology and error policy.
 */
class DispatcherAuthzEngineLedger implements AuthzEngineLedger {
  constructor(
    private readonly dispatcher: AuthzGrantsCommandDispatcher,
    private readonly roleWrites: Pick<AuthzRoleWritesService, "restate">,
  ) {}

  private async commands() {
    return (await this.dispatcher.commands()).commands;
  }

  async attachGrant({ organizationId, commandId, grant }: AttachGrantLedgerInput): Promise<void> {
    await (
      await this.commands()
    ).attachGrant.send({ tenantId: organizationId, organizationId, commandId, grant });
  }

  async defineRole({ organizationId, commandId, role, actor }: DefineRoleLedgerInput) {
    const { defineRole } = await this.commands();
    await this.roleWrites.restate({
      ...role,
      organizationId,
      send: async () => {
        await defineRole.send({
          tenantId: organizationId,
          organizationId,
          commandId,
          role,
          actor,
        });
      },
    });
  }

  async changeGrantRole(input: ChangeGrantRoleLedgerInput): Promise<void> {
    await (
      await this.commands()
    ).changeGrantRole.send({ tenantId: input.organizationId, ...input });
  }

  async revokeGrant(input: RevokeGrantLedgerInput): Promise<void> {
    await (await this.commands()).revokeGrant.send({ tenantId: input.organizationId, ...input });
  }

  async deleteRole(input: DeleteRoleLedgerInput): Promise<void> {
    await (await this.commands()).deleteRole.send({ tenantId: input.organizationId, ...input });
  }
}

/** The decision service's public surface; a test app states only the slice it drives. */
type AuthzPermissions = Pick<AuthzPermissionService, keyof AuthzPermissionService>;

/** The composed callable authorization boundary. */
export class AuthzModule implements AuthzApi {
  static readonly contract = AuthzApiToken;
  static readonly dependencies = {} as const;
  static readonly config = authzServerConfig;
  static readonly publicConfig = authzBrowserConfig.project;
  #permissions: AuthzPermissions;
  #contentPermissions: AuthzContentPermissionService;
  #ownerOnly: AuthzOwnerOnlyService;
  /** Absent on an app built by {@link AuthzModule.fromServices}, which composes no grant reads. */
  #grantIdentity: AuthzGrantIdentityService | undefined;
  #grants: AuthzGrantsService;
  /**
   * Both absent on an app built by {@link AuthzModule.fromServices}: a hand
   * composition registers the pipeline and connects the dispatcher itself, so
   * it has no use for either and this app never holds one.
   */
  #dispatcher: AuthzCommandDispatcherService | undefined;
  #pipeline: AuthzPipeline | undefined;
  #ownEvents: OwnEventsSeat | undefined;
  #demoProjectId: string | undefined;
  #demoProjectUserId: string | undefined;
  /**
   * Absent on an app built by {@link AuthzModule.fromServices}, which composes
   * no repositories; the three admission verbs refuse by name there.
   */
  #admissions: AuthzAdmissionService | undefined;
  /** Absent on an app built by {@link AuthzModule.fromServices}, which composes no migration. */
  #migration: SystemMigration | undefined;
  /**
   * The permission service as built here, for the membership reads the contract's service does
   * not declare; absent on an app built by {@link AuthzModule.fromServices}.
   */
  #memberships: AuthzPermissionService | undefined;
  /**
   * Absent on an app built by {@link AuthzModule.fromServices}, which composes no version store.
   */
  #sessionVersions: AuthzSessionVersionService | undefined;
  /** Absent on an app built by {@link AuthzModule.fromServices}, which keeps no standing table. */
  #userStandings: AuthzUserStandingService | undefined;
  /**
   * Absent on an app built by {@link AuthzModule.fromServices}, which composes no platform tier.
   */
  #platformOperators: AuthzPlatformOperatorsService | undefined;
  /** Absent on an app built by {@link AuthzModule.fromServices}, which composes no Billing role. */
  #billingRoles: AuthzBillingRoleService | undefined;
  /** Absent on an app built by {@link AuthzModule.fromServices}, which audits no aggregate read. */
  #aggregateReads: AuthzAggregateReadAuditService | undefined;
  /** Absent on an app built by {@link AuthzModule.fromServices}, where only owners see inside. */
  #personalProjectSwitches: AuthzPersonalProjectSwitchService | undefined;
  /** Absent on an app built by {@link AuthzModule.fromServices}, which composes no braid lock. */
  #braids: AuthzBraidService | undefined;
  /** Absent on an app built by {@link AuthzModule.fromServices}, which audits no braided read. */
  #braidedReads: AuthzBraidedReadAuditService | undefined;
  /** Absent on an app built by {@link AuthzModule.fromServices}, which stores no settings. */
  #organizationPolicies: AuthzOrganizationPolicyService | undefined;
  /** Absent on an app built by {@link AuthzModule.fromServices}, which reads no memberships. */
  #projectMembers: AuthzProjectMembersService | undefined;
  /** Absent on an app built by {@link AuthzModule.fromServices}, which reads no lineage. */
  #braidTargets: AuthzBraidTargetsService | undefined;
  /** Absent on an app built by {@link AuthzModule.fromServices}, which records no offboarding. */
  #memberOffboardings: AuthzMemberOffboardedNoticeService | undefined;
  /** Absent on an app built by {@link AuthzModule.fromServices}, which manages no braid. */
  #braidRelease: AuthzBraidReleaseService | undefined;
  #viewerRight: AuthzViewerRightService;

  private constructor(
    permissions: AuthzPermissions,
    grants: AuthzGrantsService,
    options: Readonly<{
      demoProjectId?: string | undefined;
      demoProjectUserId?: string | undefined;
      admissions?: AuthzAdmissionService;
      migration?: SystemMigration;
      memberships?: AuthzPermissionService;
      sessionVersions?: AuthzSessionVersionService;
      userStandings?: AuthzUserStandingService;
      platformOperators?: AuthzPlatformOperatorsService;
      billingRoles?: AuthzBillingRoleService;
      aggregateReads?: AuthzAggregateReadAuditService;
      personalProjectSwitches?: AuthzPersonalProjectSwitchService;
      braids?: AuthzBraidService;
      braidedReads?: AuthzBraidedReadAuditService;
      organizationPolicies?: AuthzOrganizationPolicyService;
      projectMembers?: AuthzProjectMembersService;
      braidTargets?: AuthzBraidTargetsService;
      memberOffboardings?: AuthzMemberOffboardedNoticeService;
      grantIdentity?: AuthzGrantIdentityService;
      braidRelease?: AuthzBraidReleaseService;
      arePersonalProjectsOpen?: AuthzApi["arePersonalProjectsOpen"];
      eventing?: Readonly<{
        pipeline: AuthzPipeline;
        dispatcher: AuthzCommandDispatcherService;
        ownEvents: OwnEventsSeat;
      }>;
    }> = {},
  ) {
    this.#permissions = permissions;
    this.#contentPermissions = AuthzContentPermissionService.create({ permissions });
    this.#ownerOnly = AuthzOwnerOnlyService.create({ permissions });
    this.#grants = grants;
    this.#pipeline = options.eventing?.pipeline;
    this.#dispatcher = options.eventing?.dispatcher;
    this.#ownEvents = options.eventing?.ownEvents;
    this.#demoProjectId = options.demoProjectId;
    this.#demoProjectUserId = options.demoProjectUserId;
    this.#memberships = options.memberships;
    this.#admissions = options.admissions;
    this.#migration = options.migration;
    this.#sessionVersions = options.sessionVersions;
    this.#userStandings = options.userStandings;
    this.#platformOperators = options.platformOperators;
    this.#billingRoles = options.billingRoles;
    this.#aggregateReads = options.aggregateReads;
    this.#personalProjectSwitches = options.personalProjectSwitches;
    this.#braids = options.braids;
    this.#braidedReads = options.braidedReads;
    this.#organizationPolicies = options.organizationPolicies;
    this.#projectMembers = options.projectMembers;
    this.#braidTargets = options.braidTargets;
    this.#memberOffboardings = options.memberOffboardings;
    this.#grantIdentity = options.grantIdentity;
    this.#braidRelease = options.braidRelease;
    this.#viewerRight = AuthzViewerRightService.create({
      permissions,
      arePersonalProjectsOpen: options.arePersonalProjectsOpen ?? (async () => false),
    });
  }

  /** authz_aggregate_read: authz records the fact, governance writes the audit row (§9). */
  aggregateReadPipeline(): AuthzAggregateReadDefinition {
    return buildAuthzAggregateReadPipeline();
  }

  connectAggregateRead(
    commands: Readonly<{
      recordAggregateRead: EventingCommandSender<RecordAggregateReadCommandData>;
    }>,
  ): void {
    this.#aggregateReads?.connect(commands.recordAggregateRead);
  }

  /** authz_member_offboarded: authz records the fact, organization records the removal (§9). */
  memberOffboardedPipeline(): AuthzMemberOffboardedDefinition {
    return buildAuthzMemberOffboardedPipeline();
  }

  connectMemberOffboarded(
    commands: Readonly<{
      recordMemberOffboarded: EventingCommandSender<RecordMemberOffboardedCommandData>;
    }>,
  ): void {
    this.#memberOffboardings?.connect(commands.recordMemberOffboarded);
  }

  /**
   * The definition this module's eventing declaration registers. Refuses rather than returning
   * nothing: the only app without one is hand-composed, and registers its pipeline itself.
   * `priorEvents` reads the pipeline's own log.
   */
  eventingPipeline({
    priorEvents,
  }: { priorEvents?: PriorEventsRead | undefined } = {}): AuthzPipeline {
    if (!this.#pipeline) {
      throw new Error(
        "This AuthzModule was composed from already-built services, so it holds no pipeline: " +
          "the composition that built them registers its own.",
      );
    }
    if (this.#ownEvents && priorEvents) this.#ownEvents.read = priorEvents;
    return this.#pipeline;
  }

  /**
   * Build AuthZ graph; dispatcher constructed here, connected by eventing
   * (needs pipeline's registered senders). Metrics optional for non-scrape.
   */
  static create({ config: serverConfig, repositories, channels }: AuthzSetup): AuthzModule {
    const dispatcher = AuthzCommandDispatcherService.create();
    const config = authzRuntimeConfig(serverConfig);
    const { epoch } = repositories;
    const cutover = AuthzCutoverGateService.create({ repository: repositories.cutover });
    const roleWrites = AuthzRoleWritesService.create({
      locks: repositories.braidLocks,
      writes: repositories.roleWrites,
      reads: repositories.ledgerReads,
    });
    const ledger = EventingAuthzLedgerAdapter.create({
      reads: repositories.ledgerReads,
      lineage: repositories.read,
      dispatcher,
      epoch,
      revocation: repositories.revocation,
      membershipStamps: repositories.membershipStamps,
      roleWrites,
    });
    const platformOperators = AuthzPlatformOperatorsService.create({
      grants: repositories.platformGrants,
      standings: repositories.userStandings,
      ledger,
      newGrantId: newAuthzGrantId,
    });
    const userStandings = AuthzUserStandingService.create({
      standings: repositories.userStandings,
      platformOperators,
    });
    const aggregateReads = AuthzAggregateReadAuditService.create();
    const memberOffboardings = AuthzMemberOffboardedNoticeService.create();
    const personalProjects = AuthzPersonalProjectSwitchService.create({ flags: channels.flags });
    const arePersonalProjectsOpen = async (input: { organizationId: string }) =>
      (await personalProjects.findSwitches(input)).isOpen;
    // Migration completion still answers compatibility writes and legacy
    // API-key adoption; every decision and listing reads the grants head.
    const permissions = AuthzPermissionService.create({
      repository: repositories.read,
      policies: repositories.organizationPolicies,
      listing: repositories.listing,
      bindings: repositories.bindings,
      epoch,
      lineageEpochs: repositories.lineageEpochs,
      isOnEngine: (organizationId) => cutover.isOn({ organizationId }),
      findEngineCutoverAt: (organizationId) => cutover.findFinalizedAt({ organizationId }),
      platformOperators,
      cacheEnabled: config.cacheEnabled,
      demoProjectId: config.demoProjectId,
      aggregateReads,
      findPersonalProjectSwitches: (input) => personalProjects.findSwitches(input),
      personalProjectLooks: AuthzPersonalProjectLookService.create({
        records: repositories.lookRecords,
        reads: repositories.read,
      }),
    });
    const billingRoles = AuthzBillingRoleService.create({
      grants: repositories.billingGrants,
      standings: repositories.userStandings,
      bindings: repositories.bindings,
      ledger,
      permissions,
      newGrantId: newAuthzGrantId,
    });
    const grants = AuthzGrantWriteService.create({
      repository: EventingAuthzGrantRepository.create({
        reads: repositories.ledgerReads,
        lineage: repositories.read,
        writer: ledger,
      }),
      epoch,
      newBindingId: newAuthzGrantId,
      ledger,
      bindings: repositories.bindings,
      permissions,
      arePersonalProjectsOpen,
      roleWrites,
      offboarded: memberOffboardings,
      policies: repositories.organizationPolicies,
    });
    const braids = AuthzBraidService.create({
      ledger,
      reads: repositories.ledgerReads,
      lineage: repositories.read,
      locks: repositories.braidLocks,
      writes: repositories.braidWrites,
      epoch,
      permissions,
    });
    const braidedReads = AuthzBraidedReadAuditService.create({
      auditTrail: repositories.auditTrail,
      lineage: repositories.read,
      reads: repositories.ledgerReads,
    });
    const organizationPolicies = AuthzOrganizationPolicyService.create({
      policies: repositories.organizationPolicies,
      epoch,
      auditTrail: repositories.auditTrail,
    });
    const projectMembers = AuthzProjectMembersService.create({
      lineage: repositories.read,
      members: repositories.read,
      decisions: permissions,
    });
    const braidTargets = AuthzBraidTargetsService.create({
      lineage: repositories.read,
      decisions: permissions,
    });
    const braidRelease = AuthzBraidReleaseService.create({
      flags: channels.flags,
      lineage: repositories.read,
      policies: repositories.organizationPolicies,
    });
    const sessionVersions = AuthzSessionVersionService.create({
      versions: repositories.sessionVersions,
      bindings: repositories.bindings,
    });
    const ownEvents: OwnEventsSeat = { read: undefined };
    const pipeline = EventingAuthzAdapter.build({
      authzGrantsWriteStore: repositories.grantProjection,
      authzAuditTrailStore: repositories.auditTrail,
      authzBraidReads: repositories.ledgerReads,
      authzViewerRightReads: repositories.ledgerReads,
      findEventsRead: () => ownEvents.read,
      sessionVersions,
      userStandings,
      scopeLineage: permissions,
      engineSwitch: cutover,
      braidChanges: braids,
    });
    const migration = LegacyImportAuthzGrantMigration.create({
      store: repositories.migration,
      ledger: new DispatcherAuthzEngineLedger(dispatcher, roleWrites),
      engineSwitch: repositories.cutover,
      now: Date.now,
    });

    return new AuthzModule(permissions, grants, {
      demoProjectId: config.demoProjectId(),
      demoProjectUserId: serverConfig.demoProjectUserId,
      admissions: AuthzAdmissionService.create({ admissions: repositories.admissions }),
      migration,
      memberships: permissions,
      sessionVersions,
      userStandings,
      platformOperators,
      billingRoles,
      aggregateReads,
      personalProjectSwitches: personalProjects,
      braids,
      braidedReads,
      organizationPolicies,
      projectMembers,
      braidTargets,
      memberOffboardings,
      grantIdentity: AuthzGrantIdentityService.create({ grants: repositories.ledgerReads }),
      braidRelease,
      arePersonalProjectsOpen,
      eventing: { pipeline, dispatcher, ownEvents },
    });
  }

  /**
   * Opens the ledger's write path, once the pipeline this app built has been
   * registered and answered with its senders.
   */
  connectCommands(commands: Readonly<Record<string, unknown>>): void {
    this.#dispatcher?.connect(AuthzCommandDispatcherService.sendersFrom(commands));
  }

  /**
   * Binds the callable boundary to services already constructed by a process
   * composition root. This keeps every API client on the same authorization
   * and grants graph as the legacy transport collaborators.
   */
  static fromServices(input: {
    permissions: AuthzPermissions;
    grants: AuthzGrantsService;
    config?: AuthzServerConfig | undefined;
  }): AuthzModule {
    return new AuthzModule(input.permissions, input.grants, {
      demoProjectId: input.config?.demoProjectId,
      demoProjectUserId: input.config?.demoProjectUserId,
    });
  }
  isDemoProject: AuthzApi["isDemoProject"] = ({ projectId }) => this.#demoProjectId === projectId;
  /** Blank rather than absent: the shape the composition this replaced answered. */
  demoProject(): Readonly<{ projectId: string; userId: string }> {
    return { projectId: this.#demoProjectId ?? "", userId: this.#demoProjectUserId ?? "" };
  }

  async effectivePermissionsFor(
    input: Readonly<{ projectId?: string; organizationId?: string }>,
    by: AuthzCaller,
  ): Promise<EffectivePermissions> {
    let scope: AuthzScopeRef;
    try {
      scope = await this.getScope({
        projectId: input.projectId,
        organizationId: input.projectId ? undefined : input.organizationId,
      });
    } catch (error) {
      if (AuthzScopeNotFoundError.is(error)) {
        const platform = await this.platformPermissionsOf(by);
        return { scope: null, permissions: [...platform], organizationPermissions: [...platform] };
      }
      throw error;
    }
    // ADR-177 decision 5: only an organisation admin opens an aggregate; read only here.
    if (scope.type === "project" && isAggregateProjectKind(scope.kind)) {
      const { organizationRole } = await this.#permissions.getDecision({
        userId: by.id,
        permission: "project:view",
        scope: { tier: "project", id: scope.id },
      });
      if (organizationRole !== "ADMIN") {
        return {
          scope: { type: scope.type, id: scope.id },
          permissions: [],
          organizationPermissions: [],
        };
      }
    }
    const [{ permissions, organizationPermissions }, platform] = await Promise.all([
      this.#permissions.effectivePermissionsWithOrganization({
        principal: { type: "user", id: by.id },
        scope,
      }),
      this.platformPermissionsOf(by),
    ]);
    return {
      scope: { type: scope.type, id: scope.id },
      permissions: [...permissions, ...platform],
      organizationPermissions: [...organizationPermissions, ...platform],
    };
  }

  /** The session's own ops permissions: only a platform grant confers them, at any scope. */
  private async platformPermissionsOf(by: AuthzCaller): Promise<AuthzPermission[]> {
    const held = await Promise.all(
      PLATFORM_OPERATOR_PERMISSIONS.map((permission) =>
        this.#permissions.can({
          principal: { type: "user", id: by.id },
          permission,
          scope: { type: "platform" },
        }),
      ),
    );

    return PLATFORM_OPERATOR_PERMISSIONS.filter((_, index) => held[index]);
  }
  check: AuthzApi["check"] = (a) => this.#permissions.check(a);
  checkDetailed: AuthzApi["checkDetailed"] = (a) => this.#permissions.checkDetailed(a);
  can: AuthzApi["can"] = (a) => this.#permissions.can(a);
  authorize: AuthzApi["authorize"] = (a) => this.#permissions.authorize(a);
  authorizeInternal: AuthzApi["authorizeInternal"] = (a) => this.#permissions.authorizeInternal(a);
  effectivePermissions: AuthzApi["effectivePermissions"] = (a) =>
    this.#permissions.effectivePermissions(a);
  checkByIds: AuthzApi["checkByIds"] = (a) => this.#permissions.checkByIds(a);
  canAnyByIds: AuthzApi["canAnyByIds"] = (a) => this.#permissions.canAnyByIds(a);
  canBatchByIds: AuthzApi["canBatchByIds"] = (a) => this.#permissions.canBatchByIds(a);
  canBatchPermissionsByIds: AuthzApi["canBatchPermissionsByIds"] = (a) =>
    this.#permissions.canBatchPermissionsByIds(a);
  findClosedPersonalProjects: AuthzApi["findClosedPersonalProjects"] = (a) =>
    this.#permissions.findClosedPersonalProjects(a);
  findPersonalProjectLooks: AuthzApi["findPersonalProjectLooks"] = (a) =>
    this.#permissions.findPersonalProjectLooks(a);
  recordPersonalProjectLooks: AuthzApi["recordPersonalProjectLooks"] = (a) =>
    this.#permissions.recordPersonalProjectLooks(a);
  getScope: AuthzApi["getScope"] = (a) => this.#permissions.getScope(a);
  checkScopeLineage: AuthzApi["checkScopeLineage"] = (a) => this.#permissions.checkScopeLineage(a);
  explainDecision: AuthzApi["explainDecision"] = (a) => this.#permissions.explainDecision(a);
  findPersonalProjectSwitches: AuthzApi["findPersonalProjectSwitches"] = async (a) =>
    (await this.#personalProjectSwitches?.findSwitches(a)) ?? {
      isOpen: false,
    };
  getDecision: AuthzApi["getDecision"] = (a) => this.#permissions.getDecision(a);
  getProjectAnyDecision: AuthzApi["getProjectAnyDecision"] = (a) =>
    this.#permissions.getProjectAnyDecision(a);
  hasPermission: AuthzApi["hasPermission"] = (a) => this.#permissions.hasPermission(a);
  authorizePermission: AuthzApi["authorizePermission"] = (a) =>
    this.#permissions.authorizePermission(a);
  authorizeProjectPermission: AuthzApi["authorizeProjectPermission"] = (a) =>
    this.#permissions.authorizeProjectPermission(a);
  authorizeContentPermission: AuthzApi["authorizeContentPermission"] = (a) =>
    this.#contentPermissions.authorize(a);
  passesOwnerOnlyRule: AuthzApi["passesOwnerOnlyRule"] = (a) => this.#ownerOnly.passes(a);
  hasApiKeyPermission: AuthzApi["hasApiKeyPermission"] = (a) =>
    this.#permissions.hasApiKeyPermission(a);
  getApiKeyProjectDecision: AuthzApi["getApiKeyProjectDecision"] = (a) =>
    this.#permissions.getApiKeyProjectDecision(a);
  listUserBindings: AuthzApi["listUserBindings"] = (a) => this.#permissions.listUserBindings(a);
  listOrganizationBindings: AuthzApi["listOrganizationBindings"] = (a) =>
    this.#permissions.listOrganizationBindings(a);
  listUserAndGroupBindings: AuthzApi["listUserAndGroupBindings"] = (a) =>
    this.#permissions.listUserAndGroupBindings(a);
  listScopeBindings: AuthzApi["listScopeBindings"] = (a) => this.#permissions.listScopeBindings(a);
  listGroupBindings: AuthzApi["listGroupBindings"] = (a) => this.#permissions.listGroupBindings(a);
  listApiKeyBindings: AuthzApi["listApiKeyBindings"] = (a) =>
    this.#permissions.listApiKeyBindings(a);
  listTeamMemberBindings: AuthzApi["listTeamMemberBindings"] = (a) =>
    this.#permissions.listTeamMemberBindings(a);
  listBindingsForSynthesis: AuthzApi["listBindingsForSynthesis"] = (a) =>
    this.#permissions.listBindingsForSynthesis(a);
  listUserCreatedRoles: AuthzApi["listUserCreatedRoles"] = (a) =>
    this.#permissions.listUserCreatedRoles(a);
  findRolePermissions: AuthzApi["findRolePermissions"] = (a) =>
    this.#permissions.findRolePermissions(a);
  wouldFirstBindingDisableLegacyAccess: AuthzApi["wouldFirstBindingDisableLegacyAccess"] = (a) =>
    this.#permissions.wouldFirstBindingDisableLegacyAccess(a);
  listManagedBindingsForUser: AuthzApi["listManagedBindingsForUser"] = (a) =>
    this.#permissions.listManagedBindingsForUser(a);
  listManagedBindingsForOrganization: AuthzApi["listManagedBindingsForOrganization"] = (a) =>
    this.#permissions.listManagedBindingsForOrganization(a);
  getAccessBreakdown: AuthzApi["getAccessBreakdown"] = (a) =>
    this.#permissions.getAccessBreakdown(a);
  isOnEngine: AuthzApi["isOnEngine"] = (a) => this.#permissions.isOnEngine(a);
  findEngineCutoverAt: AuthzApi["findEngineCutoverAt"] = (a) =>
    this.#permissions.findEngineCutoverAt(a);
  findActiveOrganizationAdministrators: AuthzApi["findActiveOrganizationAdministrators"] = (a) =>
    this.memberships().findActiveOrganizationAdministrators(a);
  readPendingAdmission: AuthzApi["readPendingAdmission"] = (a) =>
    this.admissions().readPendingAdmission(a);
  completeAdmission: AuthzApi["completeAdmission"] = (a) => this.admissions().completeAdmission(a);
  clearPendingAdmission: AuthzApi["clearPendingAdmission"] = (a) =>
    this.admissions().clearPendingAdmission(a);

  grantPlatformOperator: AuthzApi["grantPlatformOperator"] = (a) =>
    this.platformOperators().grant(a);
  revokePlatformOperator: AuthzApi["revokePlatformOperator"] = (a) =>
    this.platformOperators().revoke(a);
  listPlatformOperators: AuthzApi["listPlatformOperators"] = () => this.platformOperators().list();
  listBillingMembers: AuthzApi["listBillingMembers"] = (a) => this.billingRoles().listMembers(a);
  setBillingRole: AuthzApi["setBillingRole"] = (a) => this.billingRoles().setRole(a);

  getSessionVersion: AuthzApi["getSessionVersion"] = (a) => {
    if (!this.#sessionVersions) {
      throw new Error(
        "This AuthzModule was composed from already-built services, so it holds no session " +
          "version store: compose it through AuthzModule.create to read one.",
      );
    }
    return this.#sessionVersions.getSessionVersion(a);
  };

  getStanding: AuthzApi["getStanding"] = (a) => {
    if (!this.#userStandings) {
      throw new Error(
        "This AuthzModule was composed from already-built services, so it keeps no standing " +
          "table: compose it through AuthzModule.create to read one.",
      );
    }
    return this.#userStandings.getStanding(a);
  };

  recordUserDeactivated: AuthzApi["recordUserDeactivated"] = async (a) => {
    if (!this.#userStandings) {
      throw new Error(
        "This AuthzModule was composed from already-built services, so it keeps no standing " +
          "table: compose it through AuthzModule.create to record one.",
      );
    }
    await this.#userStandings.deactivated(authzUserDeactivatedInputSchema.parse(a));
  };

  hasProjectPermission(a: {
    userId: string;
    projectId: string;
    permission: AuthzPermission;
  }): Promise<boolean> {
    return this.#permissions.hasPermission(a);
  }
  /**
   * The one grant id, answered for every module that writes a binding it does
   * not own the ledger for: derived from the grant's own content, and the
   * stored one reused, revoked or not.
   */
  resolveGrantId: AuthzApi["resolveGrantId"] = (a) => this.grantIdentity().resolveGrantId(a);
  revoke: AuthzApi["revoke"] = (a) => this.#grants.revoke(a);
  offboard: AuthzApi["offboard"] = (a) => this.#grants.offboard(a);
  invalidateOrganization: AuthzApi["invalidateOrganization"] = (a) =>
    this.#grants.invalidateOrganization(a);
  attachBindings: AuthzApi["attachBindings"] = (a) => this.#grants.attachBindings(a);
  attachResourceGrant: AuthzApi["attachResourceGrant"] = (a) => this.#grants.attachResourceGrant(a);
  revokeResourceGrants: AuthzApi["revokeResourceGrants"] = (a) =>
    this.#grants.revokeResourceGrants(a);
  findLiveSharedProjectGrants: AuthzApi["findLiveSharedProjectGrants"] = (a) =>
    this.#grants.findLiveSharedProjectGrants(a);
  attachSharedProjectGrant: AuthzApi["attachSharedProjectGrant"] = (a) =>
    this.#grants.attachSharedProjectGrant(a);
  awaitSharedProjectGrants: AuthzApi["awaitSharedProjectGrants"] = (a) =>
    this.#grants.awaitSharedProjectGrants(a);
  revokeSharedProjectGrants: AuthzApi["revokeSharedProjectGrants"] = (a) =>
    this.#grants.revokeSharedProjectGrants(a);
  changeBindingRole: AuthzApi["changeBindingRole"] = (a) => this.#grants.changeBindingRole(a);
  revokeBindings: AuthzApi["revokeBindings"] = (a) => this.#grants.revokeBindings(a);
  revokeBindingsWhere: AuthzApi["revokeBindingsWhere"] = (a) => this.#grants.revokeBindingsWhere(a);
  retireDirectoryGrants: AuthzApi["retireDirectoryGrants"] = (a) =>
    this.#grants.retireDirectoryGrants(a);
  findDirectoryCausedChanges: AuthzApi["findDirectoryCausedChanges"] = (a) =>
    this.#grants.findDirectoryCausedChanges(a);
  offboardMember: AuthzApi["offboardMember"] = (a) => this.#grants.offboardMember(a);
  defineRole: AuthzApi["defineRole"] = (a) => this.#grants.defineRole(a);
  deleteRole: AuthzApi["deleteRole"] = (a) => this.#grants.deleteRole(a);
  createBinding: AuthzApi["createBinding"] = (a) => this.#grants.createBinding(a);
  updateBinding: AuthzApi["updateBinding"] = (a) => this.#grants.updateBinding(a);
  // A patch changed a row the service already read, so projection lag cannot explain its
  // absence: nothing the caller can act on, so a plain Error (ADR-045).
  updateRoleBinding: AuthzApi["updateRoleBinding"] = async (a) => {
    const updated = await this.#grants.updateBinding(a);
    const rows = await this.#permissions.listManagedBindingsForOrganization({
      organizationId: a.organizationId,
    });
    const binding = rows.find((row) => row.id === updated.id);
    if (!binding) throw new Error(`Role binding ${updated.id} was written but does not read back`);

    return bindingWire(binding);
  };
  deleteBinding: AuthzApi["deleteBinding"] = (a) => this.#grants.deleteBinding(a);
  listGrants: AuthzApi["listGrants"] = (a) => this.#grants.listGrants(a);
  getGrant: AuthzApi["getGrant"] = (a) => this.#grants.getGrant(a);
  createGrant: AuthzApi["createGrant"] = (a) => this.#grants.createGrant(a);
  changeGrantRole: AuthzApi["changeGrantRole"] = (a) => this.#grants.changeGrantRole(a);
  revokeGrant: AuthzApi["revokeGrant"] = (a) => this.#grants.revokeGrant(a);
  findPermissionsBeyondCaller: AuthzApi["findPermissionsBeyondCaller"] = (a) =>
    this.#permissions.findPermissionsBeyondCaller(a);
  findPermissionsBeyondGiver: AuthzApi["findPermissionsBeyondGiver"] = (a) =>
    this.#viewerRight.findPermissionsBeyondGiver(a);
  arePersonalProjectsOpen: AuthzApi["arePersonalProjectsOpen"] = (a) =>
    this.#viewerRight.arePersonalProjectsOpen(a);
  applyMemberBindings: AuthzApi["applyMemberBindings"] = (a) => this.#grants.applyMemberBindings(a);

  /** The engine cutover, declared by authz.module.ts as the `authz:engine` tenant step. */
  engineMigration(): SystemMigration {
    if (!this.#migration) {
      throw new Error(
        "This AuthzModule was composed from already-built services, so it holds no migration: " +
          "compose it through AuthzModule.create to declare its engine migration.",
      );
    }
    return this.#migration;
  }

  private platformOperators(): AuthzPlatformOperatorsService {
    if (!this.#platformOperators) {
      throw new Error(
        "This AuthzModule was composed from already-built services, so it holds no platform " +
          "tier: compose it through AuthzModule.create to grant, revoke or list operators.",
      );
    }
    return this.#platformOperators;
  }

  private billingRoles(): AuthzBillingRoleService {
    if (!this.#billingRoles) {
      throw new Error(
        "This AuthzModule was composed from already-built services, so it holds no Billing " +
          "role: compose it through AuthzModule.create to grant, revoke or list it.",
      );
    }
    return this.#billingRoles;
  }

  private memberships(): AuthzPermissionService {
    if (!this.#memberships) {
      throw new Error(
        "This AuthzModule was composed from already-built services, so it holds no membership " +
          "reads: compose it through AuthzModule.create to read an organization's administrators.",
      );
    }
    return this.#memberships;
  }

  // Braid management asks `release_braids`, then the organisation's Braids setting. Listing and
  // removing ask neither, so an admin can find and end a braid (Alex, 2026-11-18); the screen's
  // other reads call the `*ForScreen` twins. modules/authz/specs/braids-release-flag.feature
  listBraids: AuthzApi["listBraids"] = (a) => this.braids().listBraids(a);
  createBraid: AuthzApi["createBraid"] = async (a) => {
    await this.braidRelease().assertEnabledForProject(a);
    return this.braids().createBraid(a);
  };
  changeBraid: AuthzApi["changeBraid"] = async (a) => {
    await this.braidRelease().assertEnabledForProject(a);
    return this.braids().changeBraid(a);
  };
  removeBraid: AuthzApi["removeBraid"] = (a) => this.braids().removeBraid(a);
  /** An app composing no audit trail refuses, so a braided read is never shown unaudited. */
  recordBraidedSpansView: AuthzApi["recordBraidedSpansView"] = (a) =>
    this.braidedReads().recordBraidedSpansView(a);

  listOrganizationBraids: AuthzApi["listOrganizationBraids"] = (a) =>
    this.braids().listOrganizationBraids(a);
  countProjectMembersHolding: AuthzApi["countProjectMembersHolding"] = (a) =>
    this.projectMembers().countProjectMembersHolding(a);
  /** The braid dialog's "<n> people will see these spans". */
  countProjectMembersHoldingForScreen: AuthzApi["countProjectMembersHoldingForScreen"] = async (
    a,
  ) => {
    await this.braidRelease().assertEnabledForProject(a);
    return this.projectMembers().countProjectMembersHolding(a);
  };
  /** The braid dialog's reads another module answers ask this first (`traces.braidPreview`). */
  assertBraidsReleased: AuthzApi["assertBraidsReleased"] = (a) =>
    this.braidRelease().assertEnabledForProject(a);
  listBraidTargets: AuthzApi["listBraidTargets"] = async (a) => {
    await this.braidRelease().assertEnabledForProject(a);
    return this.braidTargets().listBraidTargets(a);
  };
  getOrganizationPolicy: AuthzApi["getOrganizationPolicy"] = (a) =>
    this.organizationPolicies().getOrganizationPolicy(a);
  /** The Braids screen's settings, read while the release is off so Braids can be turned off. */
  getOrganizationPolicyForScreen: AuthzApi["getOrganizationPolicyForScreen"] = (a) =>
    this.organizationPolicies().getOrganizationPolicy(a);
  setBraidsPolicy: AuthzApi["setBraidsPolicy"] = async (a) => {
    await this.braidRelease().assertReleasedForOrganization(a);
    return this.organizationPolicies().setBraidsPolicy(a);
  };
  /** Turning Braids off only narrows reads, so it is answered while the release is off too. */
  setBraidsEnabled: AuthzApi["setBraidsEnabled"] = async (a) => {
    if (a.braidsEnabled) await this.braidRelease().assertReleasedForOrganization(a);
    return this.organizationPolicies().setBraidsEnabled(a);
  };

  private braidRelease(): AuthzBraidReleaseService {
    if (!this.#braidRelease) {
      throw new Error(
        "This AuthzModule was composed from already-built services, so it reads no release flag: " +
          "compose it through AuthzModule.create to manage a braid.",
      );
    }
    return this.#braidRelease;
  }

  private braidedReads(): AuthzBraidedReadAuditService {
    if (!this.#braidedReads) {
      throw new Error(
        "This AuthzModule was composed from already-built services, so it keeps no audit trail: " +
          "compose it through AuthzModule.create to audit a braided read.",
      );
    }
    return this.#braidedReads;
  }

  private organizationPolicies(): AuthzOrganizationPolicyService {
    if (!this.#organizationPolicies) {
      throw new Error(
        "This AuthzModule was composed from already-built services, so it stores no settings: " +
          "compose it through AuthzModule.create to read or change an organisation's settings.",
      );
    }
    return this.#organizationPolicies;
  }

  private braidTargets(): AuthzBraidTargetsService {
    if (!this.#braidTargets) {
      throw new Error(
        "This AuthzModule was composed from already-built services, so it reads no lineage: " +
          "compose it through AuthzModule.create to list a braid's target projects.",
      );
    }
    return this.#braidTargets;
  }

  private projectMembers(): AuthzProjectMembersService {
    if (!this.#projectMembers) {
      throw new Error(
        "This AuthzModule was composed from already-built services, so it reads no memberships: " +
          "compose it through AuthzModule.create to count a project's members.",
      );
    }
    return this.#projectMembers;
  }

  private braids(): AuthzBraidService {
    if (!this.#braids) {
      throw new Error(
        "This AuthzModule was composed from already-built services, so it holds no braid lock: " +
          "compose it through AuthzModule.create to read or write a braid.",
      );
    }
    return this.#braids;
  }

  private grantIdentity(): AuthzGrantIdentityService {
    if (!this.#grantIdentity) {
      throw new Error(
        "This AuthzModule was composed from already-built services, so it holds no grant reads: " +
          "compose it through AuthzModule.create to resolve a grant id.",
      );
    }
    return this.#grantIdentity;
  }

  private admissions(): AuthzAdmissionService {
    if (!this.#admissions) {
      throw new Error(
        "This AuthzModule was composed from already-built services, so it holds no admission " +
          "repository: compose it through AuthzModule.create to read or clear an admission.",
      );
    }
    return this.#admissions;
  }
}

function authzRuntimeConfig(config: AuthzServerConfig): {
  cacheEnabled: () => boolean;
  demoProjectId: () => string | undefined;
} {
  return {
    cacheEnabled: () => config.epochCacheEnabled,
    demoProjectId: () => config.demoProjectId,
  };
}
