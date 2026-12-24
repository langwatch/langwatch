import { type OrganizationRole } from "@langwatch/authorization";
import {
  ApiKeyNotInOrganizationError,
  AuthzDeveloperSeatNoSharedAccessError,
  AuthzLiteMemberViewerOnlyError,
  AuthzPersonalWorkspaceNotManagedHereError,
  GrantLimitReachedError,
  GroupNotInOrganizationError,
  RoleBindingNotFoundError,
  ScopeNotInOrganizationError,
  type AuthzApplyMemberBindingsInput,
  type AuthzBindingMutationSuccess,
  type AuthzBindingWrite,
  type AuthzCreateBindingInput,
  type AuthzCreateBindingOutput,
  type AuthzUpdateBindingInput,
  type AuthzDeleteBindingInput,
  type GivenInPerson,
  type GrantScopeTier,
} from "@langwatch/authz-contract";
// One class, one status: an organization's membership is the organization
// feature's fact, and every surface answers this refusal 422.
import {
  CannotDemoteLastAdminError,
  CannotRemoveLastAdminError,
  UserNotInOrganizationError,
} from "@langwatch/organization-contract";
import { fromDate, nowInstant } from "@langwatch/time";

import type { AuthzCompatibilityLedger } from "../app/authz.app.ts";
import type {
  AuthzManagedGrantRepository,
  AuthzBindingScopeRow,
} from "../repositories/authz-managed-grant.repository.ts";
import {
  GRANT_LIMIT_PER_ORGANIZATION,
  isGrantLimitReached,
  isLastOrganizationAdmin,
} from "../rules/grant-escalation.rules.ts";
import { bindingPrincipalOf } from "../rules/grant-write.rules.ts";
import { AuthzGrantCeilingService } from "./authz-grant-ceiling.service.ts";
import { AuthzGrantGuardsService } from "./authz-grant-guards.service.ts";
import type { ArePersonalProjectsOpen } from "./authz-viewer-right.service.ts";
import type { AuthzService } from "./authz.service.ts";

/** The reads the writer's guards ask of the permission side. */
export type AuthzGrantWriterPermissions = Pick<
  AuthzService,
  "findPermissionsBeyondCaller" | "listManagedBindingsForOrganization"
>;

export class AuthzGrantWriterService {
  static create(options: {
    bindings: AuthzManagedGrantRepository;
    ledger: AuthzCompatibilityLedger;
    newBindingId: () => string;
    permissions: AuthzGrantWriterPermissions;
    arePersonalProjectsOpen?: ArePersonalProjectsOpen | undefined;
  }): AuthzGrantWriterService {
    return new AuthzGrantWriterService(options);
  }

  private readonly ceiling: AuthzGrantCeilingService;

  private constructor(
    private readonly options: {
      bindings: AuthzManagedGrantRepository;
      ledger: AuthzCompatibilityLedger;
      newBindingId: () => string;
      permissions: AuthzGrantWriterPermissions;
      arePersonalProjectsOpen?: ArePersonalProjectsOpen | undefined;
    },
  ) {
    this.ceiling = AuthzGrantCeilingService.create({
      bindings: options.bindings,
      permissions: options.permissions,
      arePersonalProjectsOpen: options.arePersonalProjectsOpen,
    });
  }

  /** The ceiling for a ledger write that arrives already composed (`attachBindings`). */
  async assertBindingsWithinCaller(
    input: Parameters<AuthzGrantCeilingService["assertBindingsWithinCaller"]>[0],
  ): Promise<void> {
    await this.ceiling.assertBindingsWithinCaller(input);
  }

  /** Billing only holds no binding at any scope (ADR-205). */
  async assertNoBillingOnlyPrincipal(input: {
    organizationId: string;
    userIds: string[];
  }): Promise<void> {
    await this.ceiling.assertNoBillingOnlyPrincipal(input);
  }

  /** The same ceiling for a role change: the new role and the current one. */
  async assertRoleChangeWithinCaller(
    input: Parameters<AuthzGrantCeilingService["assertRoleChangeWithinCaller"]>[0],
  ): Promise<void> {
    await this.ceiling.assertRoleChangeWithinCaller(input);
  }

  async create(input: AuthzCreateBindingInput & GivenInPerson): Promise<AuthzCreateBindingOutput> {
    const expiresAtMs = input.expiresAt ? fromDate(input.expiresAt).epochMilliseconds : undefined;
    AuthzGrantGuardsService.assertExpiryInFuture({
      expiresAtMs,
      nowMs: nowInstant().epochMilliseconds,
      meta: { scopeType: input.scopeType, scopeId: input.scopeId },
    });
    const principal = bindingPrincipalOf(input);
    const scopeRows = await this.validateScopes({
      organizationId: input.organizationId,
      scopes: [input],
    });
    this.assertNoPersonalScope(scopeRows);
    const { organizationRole } = await this.validatePrincipal({
      organizationId: input.organizationId,
      userId: input.userId,
      groupId: input.groupId,
      apiKeyId: input.apiKeyId,
    });
    const rolesById = await this.ceiling.validateRoles({
      organizationId: input.organizationId,
      bindings: [input],
    });
    this.assertSeatCeiling({
      organizationRole,
      bindings: [input],
      scopeRows,
    });
    const { organizationId, userId } = input;
    await this.ceiling.assertNoBillingOnlyPrincipal({ organizationId, userIds: [userId] });
    await this.ceiling.assertWithinCaller({
      organizationId: input.organizationId,
      caller: input.caller,
      bindings: [input],
      rolesById,
      givenInPersonBy: input.givenInPersonBy,
      isForPerson: Boolean(input.userId),
    });
    await this.assertUnderGrantLimit({ organizationId: input.organizationId });

    const bindingId = this.options.newBindingId();
    await this.options.ledger.attachBindings({
      organizationId: input.organizationId,
      bindings: [
        {
          bindingId,
          principal,
          role: input.role,
          customRoleId: input.role === "CUSTOM" ? (input.customRoleId ?? null) : null,
          scopeType: input.scopeType,
          scopeId: input.scopeId,
          ...(expiresAtMs !== undefined ? { expiresAtMs } : {}),
        },
      ],
      actor: input.actor,
      onDuplicate: "attach",
    });

    return { id: bindingId };
  }

  async update(input: AuthzUpdateBindingInput & GivenInPerson): Promise<AuthzCreateBindingOutput> {
    const binding = await this.options.bindings.findBinding(input);
    if (!binding) {
      throw new RoleBindingNotFoundError(input.bindingId);
    }

    const scopeRows = await this.validateScopes({
      organizationId: input.organizationId,
      scopes: [binding],
    });
    this.assertNoPersonalScope(scopeRows);
    const changed = {
      role: input.role,
      customRoleId: input.customRoleId,
      scopeType: binding.scopeType,
      scopeId: binding.scopeId,
    };
    const rolesById = await this.ceiling.validateRoles({
      organizationId: input.organizationId,
      bindings: [changed],
    });
    await this.ceiling.assertWithinCaller({
      organizationId: input.organizationId,
      caller: input.caller,
      bindings: [changed],
      rolesById,
      givenInPersonBy: input.givenInPersonBy,
      isForPerson: binding.userId !== null,
    });
    await this.ceiling.assertHeldWithinCaller({
      organizationId: input.organizationId,
      caller: input.caller,
      binding,
    });
    if (input.role !== "ADMIN") {
      await this.assertNotLastAdmin({
        organizationId: input.organizationId,
        bindingId: input.bindingId,
        refusal: () => new CannotDemoteLastAdminError(),
      });
    }

    if (binding.userId) {
      const organizationRole = await this.options.bindings.findOrganizationRole({
        organizationId: input.organizationId,
        userId: binding.userId,
      });
      if (organizationRole) {
        this.assertSeatCeiling({
          organizationRole,
          bindings: [{ ...binding, role: input.role }],
          scopeRows,
        });
      }
      const userIds = [binding.userId];
      await this.ceiling.assertNoBillingOnlyPrincipal({
        organizationId: input.organizationId,
        userIds,
      });
    }

    await this.options.ledger.changeBindingRole({
      organizationId: input.organizationId,
      bindingId: input.bindingId,
      role: input.role,
      customRoleId: input.role === "CUSTOM" ? (input.customRoleId ?? null) : null,
      actor: input.actor,
    });

    return { id: input.bindingId };
  }

  async delete(input: AuthzDeleteBindingInput): Promise<AuthzBindingMutationSuccess> {
    const binding = await this.options.bindings.findBinding(input);
    if (!binding) {
      throw new RoleBindingNotFoundError(input.bindingId);
    }

    const scopeRows = await this.validateScopes({
      organizationId: input.organizationId,
      scopes: [binding],
    });
    this.assertNoPersonalScope(scopeRows);
    await this.ceiling.assertHeldWithinCaller({
      organizationId: input.organizationId,
      caller: input.caller,
      binding,
    });
    await this.assertNotLastAdmin({
      organizationId: input.organizationId,
      bindingId: input.bindingId,
      refusal: () => new CannotRemoveLastAdminError(),
    });
    await this.options.ledger.revokeBindings({
      organizationId: input.organizationId,
      bindingIds: [input.bindingId],
      actor: input.actor,
    });

    return { success: true };
  }

  async applyMemberBindings(
    input: AuthzApplyMemberBindingsInput,
  ): Promise<AuthzBindingMutationSuccess> {
    const { organizationRole } = await this.validatePrincipal({
      organizationId: input.organizationId,
      userId: input.userId,
    });
    const createScopeRows = await this.validateScopes({
      organizationId: input.organizationId,
      scopes: input.bindingsToCreate,
    });
    this.assertNoPersonalScope(createScopeRows);
    const rolesById = await this.ceiling.validateRoles({
      organizationId: input.organizationId,
      bindings: input.bindingsToCreate,
    });
    this.assertSeatCeiling({
      organizationRole,
      bindings: input.bindingsToCreate,
      scopeRows: createScopeRows,
    });
    const userIds = input.bindingsToCreate.length > 0 ? [input.userId] : [];
    await this.ceiling.assertNoBillingOnlyPrincipal({
      organizationId: input.organizationId,
      userIds,
    });
    await this.ceiling.assertWithinCaller({
      organizationId: input.organizationId,
      caller: input.caller,
      bindings: input.bindingsToCreate,
      rolesById,
      givenInPersonBy: input.givenInPersonBy,
      isForPerson: true,
    });

    const deletions = await this.options.bindings.findDirectUserBindings({
      organizationId: input.organizationId,
      userId: input.userId,
      bindingIds: input.bindingIdsToDelete,
    });
    if (deletions.length > 0) {
      const deleteScopeRows = await this.validateScopes({
        organizationId: input.organizationId,
        scopes: deletions,
      });
      this.assertNoPersonalScope(deleteScopeRows);
      for (const binding of deletions) {
        await this.ceiling.assertHeldWithinCaller({
          organizationId: input.organizationId,
          caller: input.caller,
          binding,
        });
      }
      await this.options.ledger.revokeBindings({
        organizationId: input.organizationId,
        bindingIds: deletions.map((binding) => binding.id),
        actor: input.actor,
      });
    }

    if (input.bindingsToCreate.length > 0) {
      await this.options.ledger.attachBindings({
        organizationId: input.organizationId,
        bindings: input.bindingsToCreate.map((binding) => ({
          bindingId: this.options.newBindingId(),
          principal: { userId: input.userId },
          role: binding.role,
          customRoleId: binding.role === "CUSTOM" ? (binding.customRoleId ?? null) : null,
          scopeType: binding.scopeType,
          scopeId: binding.scopeId,
        })),
        actor: input.actor,
        onDuplicate: "skip",
      });
    }

    return { success: true };
  }

  private async validatePrincipal(input: {
    organizationId: string;
    userId?: string;
    groupId?: string;
    apiKeyId?: string;
  }): Promise<{ organizationRole: OrganizationRole | null }> {
    if (input.userId) {
      const role = await this.options.bindings.findOrganizationRole({
        organizationId: input.organizationId,
        userId: input.userId,
      });
      if (!role) {
        throw new UserNotInOrganizationError(input.userId);
      }

      return { organizationRole: role };
    }

    if (input.groupId) {
      const inOrganization = await this.options.bindings.isGroupInOrganization({
        organizationId: input.organizationId,
        groupId: input.groupId,
      });
      if (!inOrganization) {
        throw new GroupNotInOrganizationError(input.groupId);
      }
    }

    if (input.apiKeyId) {
      const inOrganization = await this.options.bindings.isApiKeyInOrganization({
        organizationId: input.organizationId,
        apiKeyId: input.apiKeyId,
      });
      if (!inOrganization) {
        throw new ApiKeyNotInOrganizationError(input.apiKeyId);
      }
    }

    return { organizationRole: null };
  }

  private async validateScopes({
    organizationId,
    scopes,
  }: {
    organizationId: string;
    scopes: readonly {
      scopeType: GrantScopeTier;
      scopeId: string;
    }[];
  }): Promise<AuthzBindingScopeRow[]> {
    if (scopes.length === 0) {
      return [];
    }

    const rows = await this.options.bindings.findScopeRows({
      organizationId,
      scopes,
    });
    const known = new Set(rows.map((row) => `${row.type}:${row.id}`));
    const unknown = scopes.find((scope) => !known.has(`${scope.scopeType}:${scope.scopeId}`));
    if (unknown) {
      throw new ScopeNotInOrganizationError(unknown.scopeType);
    }

    return rows;
  }

  private assertNoPersonalScope(scopeRows: readonly AuthzBindingScopeRow[]): void {
    const personal = scopeRows.find((row) => row.personalWorkspaceName !== null);
    if (personal) {
      throw new AuthzPersonalWorkspaceNotManagedHereError(personal.personalWorkspaceName);
    }
  }

  // ponytail: counts through the full listing; a count query when organisations near the cap.
  private async assertUnderGrantLimit({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<void> {
    const rows = await this.options.permissions.listManagedBindingsForOrganization({
      organizationId,
    });
    if (isGrantLimitReached({ existing: rows.length })) {
      throw new GrantLimitReachedError(GRANT_LIMIT_PER_ORGANIZATION);
    }
  }

  private async assertNotLastAdmin({
    organizationId,
    bindingId,
    refusal,
  }: {
    organizationId: string;
    bindingId: string;
    refusal: () => Error;
  }): Promise<void> {
    const rows = await this.options.permissions.listManagedBindingsForOrganization({
      organizationId,
    });
    if (
      isLastOrganizationAdmin({ rows, grantId: bindingId, nowMs: nowInstant().epochMilliseconds })
    ) {
      throw refusal();
    }
  }

  /** Lite: Viewer rows only, never the organization. Developer: no shared row at all (ADR-171). */
  private assertSeatCeiling({
    organizationRole,
    bindings,
    scopeRows,
  }: {
    organizationRole: OrganizationRole | null;
    bindings: readonly Pick<AuthzBindingWrite, "role" | "scopeType" | "scopeId">[];
    scopeRows: readonly AuthzBindingScopeRow[];
  }): void {
    if (organizationRole === "DEVELOPER") {
      const [first] = bindings;
      if (!first) return;
      const scopeName = scopeRows.find((row) => row.id === first.scopeId)?.name;
      throw new AuthzDeveloperSeatNoSharedAccessError(scopeName ?? null);
    }
    if (organizationRole !== "EXTERNAL") {
      return;
    }

    const offending = bindings.find(
      (binding) => binding.scopeType === "ORGANIZATION" || binding.role !== "VIEWER",
    );
    if (!offending) {
      return;
    }

    const scopeName = scopeRows.find((row) => row.id === offending.scopeId)?.name;

    throw new AuthzLiteMemberViewerOnlyError(scopeName ?? null);
  }
}
