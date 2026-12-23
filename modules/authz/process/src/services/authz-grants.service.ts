/**
 * ADR-092 §11 (setting) + §10 (offboarding) — the one write surface for
 * grants. Every mutation validates against the registry/tenancy and bumps the org's authz
 * epoch so caches and passports die on the caller's next request.
 */
import type { Actor } from "@langwatch/authorization";
import {
  AuthzGrantsService as AuthzGrantsServiceContract,
  type AuthzAttachBindingsInput,
  type AuthzAttachBindingsOutput,
  type AuthzApplyMemberBindingsInput,
  type AuthzAttachResourceGrantInput,
  type AuthzBindingMutationSuccess,
  type AuthzChangeBindingRoleInput,
  type AuthzCreateBindingInput,
  type AuthzCreateBindingOutput,
  type AuthzDefineRoleInput,
  type AuthzDeleteBindingInput,
  type AuthzDeleteRoleInput,
  type AuthzOffboardMemberInput,
  type AuthzOffboardInput,
  type AuthzOffboardOutput,
  type AuthzDirectoryCausedChangesInput,
  type AuthzDirectoryCausedChangesOutput,
  type AuthzRetireDirectoryGrantsInput,
  type AuthzRetireDirectoryGrantsOutput,
  type AuthzRevokeBindingsInput,
  type AuthzRevokeBindingsWhereInput,
  type AuthzRevokeBindingsWhereOutput,
  type AuthzRevokeGrantInput,
  type AuthzRevokeResourceGrantsInput,
  type AuthzUpdateGrantInput,
  type AuthzUpdateBindingInput,
  type AuthzChangeGrantRoleInput,
  type AuthzCreateGrantInput,
  type AuthzGetGrantInput,
  type AuthzListGrantsInput,
  type AuthzRevokeGrantByIdInput,
  type Grant,
  type GrantPage,
  type GrantRevoked,
} from "@langwatch/authz-contract";

import type { AuthzCompatibilityLedger } from "../app/authz.app.ts";
import type { AuthzBraidLockRepository } from "../repositories/authz-braid-lock.repository.ts";
import type { AuthzEpochRepository } from "../repositories/authz-epoch.repository.ts";
import type { AuthzGrantRepository } from "../repositories/authz-grant.repository.ts";
import type { AuthzManagedGrantRepository } from "../repositories/authz-managed-grant.repository.ts";
import type { AuthzOrganizationPolicyRepository } from "../repositories/authz-organization-policy.repository.ts";
import { grantLedgerActor } from "../rules/grant-write.rules.ts";
import { AuthzDirectoryGrantsService } from "./authz-directory-grants.service.ts";
import { AuthzGrantGuardsService } from "./authz-grant-guards.service.ts";
import { AuthzGrantManagementService } from "./authz-grant-management.service.ts";
import {
  AuthzGrantWriterService,
  type AuthzGrantWriterPermissions,
} from "./authz-grant-writer.service.ts";
import {
  AuthzMemberOffboardedNoticeService,
  type AuthzMemberOffboardedNotice,
} from "./authz-member-offboarded-notice.service.ts";
import { AuthzOffboardingService } from "./authz-offboarding.service.ts";
import {
  AuthzRoleGivingService,
  type AuthzAttachGrantRequest,
  type AuthzReplaceGrantRequest,
} from "./authz-role-giving.service.ts";
import type { ArePersonalProjectsOpen } from "./authz-viewer-right.service.ts";

/**
 * The app-owned effect seams, composed once in the app's runtime (the application AuthZ
 * composition root): the audit writer, the KSUID minter for binding ids, the redis-backed
 * epoch bump, and the collector factory the offboarding proof re-binds to its transaction
 */
type AuthzGrantsServiceOptions = {
  repository: AuthzGrantRepository;
  /** Private compatibility writer; its operations surface only through this service. */
  ledger: AuthzCompatibilityLedger;
  epoch: AuthzEpochRepository;
  newBindingId: () => string;
  bindings: AuthzManagedGrantRepository;
  /** The permission side's reads the writer's guards need (escalation, limit, last admin). */
  permissions: AuthzGrantWriterPermissions;
  arePersonalProjectsOpen?: ArePersonalProjectsOpen | undefined;
  /** Absent only where one caller writes at a time: the app always names it. */
  roleLocks?: Pick<AuthzBraidLockRepository, "withRoleLocks">;
  /** Absent where nothing offboards; an unconnected notice refuses loudly when one does. */
  offboarded?: AuthzMemberOffboardedNotice;
  /** The organisation's settings the offboarding proof's collector reads (ADR-201 §2). */
  policies: Pick<AuthzOrganizationPolicyRepository, "getPolicy">;
};

type AuthzOffboardRequest = Omit<AuthzOffboardInput, "actor"> & {
  actor: { userId: string } | Actor;
};

export class AuthzGrantsService extends AuthzGrantsServiceContract {
  static create(options: AuthzGrantsServiceOptions): AuthzGrantsService {
    const bindingWriter = AuthzGrantWriterService.create(options);
    const guards = AuthzGrantGuardsService.create({ repository: options.repository });
    const grantManagement = AuthzGrantManagementService.create({
      writer: bindingWriter,
      permissions: options.permissions,
    });

    return new AuthzGrantsService({
      options,
      bindingWriter,
      grantManagement,
      roleGiving: AuthzRoleGivingService.create({
        ...options,
        bindingWriter,
        grantManagement,
        guards,
      }),
      offboarding: AuthzOffboardingService.create({
        repository: options.repository,
        offboarded: options.offboarded ?? AuthzMemberOffboardedNoticeService.create(),
        policies: options.policies,
      }),
      guards,
    });
  }

  private readonly options: AuthzGrantsServiceOptions;
  private readonly bindingWriter: AuthzGrantWriterService;
  private readonly grantManagement: AuthzGrantManagementService;
  private readonly roleGiving: AuthzRoleGivingService;
  private readonly offboarding: AuthzOffboardingService;
  private readonly guards: AuthzGrantGuardsService;
  private readonly directoryGrants: AuthzDirectoryGrantsService;

  private constructor({
    options,
    bindingWriter,
    grantManagement,
    roleGiving,
    offboarding,
    guards,
  }: {
    options: AuthzGrantsServiceOptions;
    bindingWriter: AuthzGrantWriterService;
    grantManagement: AuthzGrantManagementService;
    roleGiving: AuthzRoleGivingService;
    offboarding: AuthzOffboardingService;
    guards: AuthzGrantGuardsService;
  }) {
    super();
    this.options = options;
    this.bindingWriter = bindingWriter;
    this.grantManagement = grantManagement;
    this.roleGiving = roleGiving;
    this.offboarding = offboarding;
    this.guards = guards;
    this.directoryGrants = AuthzDirectoryGrantsService.create(options);
  }

  /** INSERT (who, role, where) — visible on the next check. */
  attach(input: AuthzAttachGrantRequest): Promise<{ bindingId: string }> {
    return this.roleGiving.attach(input);
  }

  /** UPDATE the row's role — visible on the next check. */
  update(input: AuthzUpdateGrantInput): Promise<void> {
    return this.roleGiving.update(input);
  }

  /** DELETE the row — access gone on the next check. */
  async revoke({ actor, bindingId, organizationId }: AuthzRevokeGrantInput): Promise<void> {
    const { repository } = this.options;
    await this.guards.assertBindingInOrganization({ bindingId, organizationId });
    try {
      await repository.deleteBinding({
        bindingId,
        organizationId,
        actor: grantLedgerActor(actor),
      });
    } catch (error) {
      AuthzGrantGuardsService.rethrowKnownWriteFailure(error, { bindingId });
    }

    await this.options.epoch.bump({ organizationId });
  }

  /** The REDUCE verb (ADR-092 §3); see AuthzRoleGivingService. */
  replace(input: AuthzReplaceGrantRequest): Promise<{ bindingId: string }> {
    return this.roleGiving.replace(input);
  }

  /**
   * ADR-092 §10 — remove every grant source for a user in one transaction,
   * proven inside it (see ./offboard.ts). Returns the manifest of what
   * still needs a human decision.
   */
  async offboard({
    actor,
    userId,
    organizationId,
  }: AuthzOffboardRequest): Promise<AuthzOffboardOutput> {
    const result = await this.offboarding.offboard({
      actor: grantLedgerActor(actor),
      userId,
      organizationId,
    });

    await this.options.epoch.bump({ organizationId });

    return result;
  }

  /**
   * Retire this organization's cached authorization snapshots without a grant
   * write. A membership being disabled or re-enabled changes what the person
   * may do but touches no binding, so nothing else bumps the epoch for it.
   */
  async invalidateOrganization({ organizationId }: { organizationId: string }): Promise<void> {
    await this.options.epoch.bump({ organizationId });
  }

  attachBindings(args: AuthzAttachBindingsInput): Promise<AuthzAttachBindingsOutput> {
    return this.roleGiving.attachBindings(args);
  }

  async attachResourceGrant(args: AuthzAttachResourceGrantInput): Promise<void> {
    return this.options.ledger.attachResourceGrant(args);
  }

  async revokeResourceGrants(args: AuthzRevokeResourceGrantsInput): Promise<void> {
    return this.options.ledger.revokeResourceGrants(args);
  }

  findLiveSharedProjectGrants: AuthzCompatibilityLedger["findLiveSharedProjectGrants"] = (args) =>
    this.options.ledger.findLiveSharedProjectGrants(args);

  attachSharedProjectGrant: AuthzCompatibilityLedger["attachSharedProjectGrant"] = (args) =>
    this.options.ledger.attachSharedProjectGrant(args);

  awaitSharedProjectGrants: AuthzCompatibilityLedger["awaitSharedProjectGrants"] = (args) =>
    this.options.ledger.awaitSharedProjectGrants(args);

  revokeSharedProjectGrants: AuthzCompatibilityLedger["revokeSharedProjectGrants"] = (args) =>
    this.options.ledger.revokeSharedProjectGrants(args);

  changeBindingRole(args: AuthzChangeBindingRoleInput): Promise<void> {
    return this.roleGiving.changeBindingRole(args);
  }

  async revokeBindings(args: AuthzRevokeBindingsInput): Promise<void> {
    return this.options.ledger.revokeBindings(args);
  }

  async revokeBindingsWhere(
    args: AuthzRevokeBindingsWhereInput,
  ): Promise<AuthzRevokeBindingsWhereOutput> {
    return this.options.ledger.revokeBindingsWhere(args);
  }

  /** The directory's own organization grants, retired; see AuthzDirectoryGrantsService. */
  retireDirectoryGrants(
    args: AuthzRetireDirectoryGrantsInput,
  ): Promise<AuthzRetireDirectoryGrantsOutput> {
    return this.directoryGrants.retireDirectoryGrants(args);
  }

  findDirectoryCausedChanges(
    args: AuthzDirectoryCausedChangesInput,
  ): Promise<AuthzDirectoryCausedChangesOutput> {
    return this.directoryGrants.findDirectoryCausedChanges(args);
  }

  async offboardMember(args: AuthzOffboardMemberInput): Promise<void> {
    return this.options.ledger.offboardMember(args);
  }

  defineRole(args: AuthzDefineRoleInput): Promise<void> {
    return this.roleGiving.defineRole(args);
  }

  async deleteRole(args: AuthzDeleteRoleInput): Promise<void> {
    return this.options.ledger.deleteRole(args);
  }

  createBinding(args: AuthzCreateBindingInput): Promise<AuthzCreateBindingOutput> {
    return this.roleGiving.createBinding(args);
  }

  updateBinding(args: AuthzUpdateBindingInput): Promise<AuthzCreateBindingOutput> {
    return this.roleGiving.updateBinding(args);
  }

  deleteBinding(args: AuthzDeleteBindingInput): Promise<AuthzBindingMutationSuccess> {
    return this.bindingWriter.delete(args);
  }

  applyMemberBindings(args: AuthzApplyMemberBindingsInput): Promise<AuthzBindingMutationSuccess> {
    return this.roleGiving.applyMemberBindings(args);
  }

  listGrants(args: AuthzListGrantsInput): Promise<GrantPage> {
    return this.grantManagement.list(args);
  }

  getGrant(args: AuthzGetGrantInput): Promise<Grant> {
    return this.grantManagement.get(args);
  }

  createGrant(args: AuthzCreateGrantInput): Promise<Grant> {
    return this.roleGiving.createGrant(args);
  }

  changeGrantRole(args: AuthzChangeGrantRoleInput): Promise<Grant> {
    return this.roleGiving.changeGrantRole(args);
  }

  revokeGrant(args: AuthzRevokeGrantByIdInput): Promise<GrantRevoked> {
    return this.grantManagement.revoke(args);
  }
}
