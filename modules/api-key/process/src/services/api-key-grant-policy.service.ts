import {
  AggregateProjectHasNoCredentialError,
  ApiKeyScopeViolationError,
  apiKeyPermissionFormatSchema,
  categorizablePermissions,
  isPersonalProjectsPermission,
  type ApiKeyScope,
} from "@langwatch/api-key-contract";
import {
  bindingScopeCanGrantPermission,
  permissionsConferred,
  type AuthzAccessBinding,
  type AuthzAttachOutcome,
  type AuthzGrantCaller,
  type AuthzPrincipalRef,
} from "@langwatch/authz-contract";
import { MemberNotFoundError } from "@langwatch/organization-contract";
import { isAggregateProjectKind } from "@langwatch/project-contract";
import { type Instant, Temporal, fromDate, nowInstant } from "@langwatch/time";

import { ownGrantCommandId } from "../rules/api-key-own-grant-ids.rules.ts";
import type { ApiKeyDependencies } from "./api-key.service.ts";

/**
 * A key's create as authz records it: its stable id, and its creation as the business time, so a
 * late retry of the create is older than any edit and never overwrites one in the fold.
 */
const createFact = ({ commandId, createdAt }: { commandId: string; createdAt: Instant }) => ({
  commandId,
  occurredAtMs: createdAt.epochMilliseconds,
});

type ResolvedScope =
  | { type: "organization"; id: string; organizationId: string }
  | { type: "team"; id: string; organizationId: string }
  | { type: "project"; id: string; teamId: string; organizationId: string };

/** A grant past its end moment is listed (the Access page shows it) but confers nothing. */
function isLive(binding: AuthzAccessBinding): boolean {
  return (
    !binding.expiresAt || Temporal.Instant.compare(fromDate(binding.expiresAt), nowInstant()) > 0
  );
}

export class ApiKeyGrantPolicyService {
  static create(options: ApiKeyDependencies): ApiKeyGrantPolicyService {
    return new ApiKeyGrantPolicyService(options);
  }

  private constructor(private readonly options: ApiKeyDependencies) {}

  async ensureCallerIsOrgMember(input: { userId: string; organizationId: string }): Promise<void> {
    const allowed = await this.options.authz.hasPermission({
      userId: input.userId,
      organizationId: input.organizationId,
      permission: "organization:view",
    });
    if (!allowed) {
      throw new ApiKeyScopeViolationError("Not a member of this organization");
    }
  }

  async assertSelectionWithinCeiling(input: {
    userId: string;
    organizationId: string;
    bindings: (ApiKeyScope & { role: "CUSTOM" })[];
    permissions: string[];
  }): Promise<void> {
    await this.ensureCallerIsOrgMember(input);
    for (const binding of input.bindings) {
      await this.validateScope(binding, input.organizationId);
    }

    await this.assertCeiling({ ...input, principal: { type: "user", id: input.userId } });
  }

  async isOrgAdmin(input: { userId: string; organizationId: string }): Promise<boolean> {
    const bindings = await this.options.authz.listUserBindings(input);

    const holdsAdminBinding = bindings.some(
      (binding) =>
        isLive(binding) &&
        binding.scopeType === "ORGANIZATION" &&
        binding.scopeId === input.organizationId &&
        binding.role === "ADMIN",
    );
    if (!holdsAdminBinding) return false;

    return this.seatHoldsOrganizationBinding(input);
  }

  /**
   * Neither a Lite Member nor a Developer (ADR-171) holds an organization
   * binding, admin least of all, so a stale admin row on either seat counts for nothing.
   */
  private async seatHoldsOrganizationBinding(input: {
    userId: string;
    organizationId: string;
  }): Promise<boolean> {
    try {
      const member = await this.options.organizations.getMember(input);
      return member.role === "ADMIN" || member.role === "MEMBER";
    } catch (error) {
      if (MemberNotFoundError.is(error)) return false;
      throw error;
    }
  }

  async isOrgAdminApiKey(input: { apiKeyId: string; organizationId: string }): Promise<boolean> {
    const bindings = await this.options.authz.listScopeBindings({
      organizationId: input.organizationId,
      scopeType: "ORGANIZATION",
      scopeIds: [input.organizationId],
    });

    return bindings.some(
      (binding) =>
        isLive(binding) && binding.apiKeyId === input.apiKeyId && binding.role === "ADMIN",
    );
  }

  findValidatedPermissions(input: {
    bindings: ApiKeyScope[];
    permissionMode: string;
    permissions?: string[];
  }): string[] | undefined {
    const hasCustomBinding = input.bindings.some((binding) => binding.role === "CUSTOM");
    const hasPermissions = Boolean(input.permissions?.length);
    const isRestricted = input.permissionMode === "restricted";

    if (isRestricted || hasCustomBinding || hasPermissions) {
      if (!isRestricted) {
        throw new ApiKeyScopeViolationError(
          "CUSTOM permissions require permissionMode 'restricted'",
        );
      }

      if (!hasCustomBinding) {
        throw new ApiKeyScopeViolationError("restricted mode requires at least one CUSTOM binding");
      }

      if (!hasPermissions) {
        throw new ApiKeyScopeViolationError("CUSTOM bindings require at least one permission");
      }
    }

    for (const permission of input.permissions ?? []) {
      if (!apiKeyPermissionFormatSchema.validate(permission)) {
        throw new ApiKeyScopeViolationError(
          `Invalid permission format "${String(permission)}" — must match resource:action`,
        );
      }
      if (isPersonalProjectsPermission(permission)) {
        throw new ApiKeyScopeViolationError(`${permission} cannot be put on an API key`);
      }
    }

    return input.permissions?.length ? [...input.permissions].toSorted() : void 0;
  }

  /**
   * A personal workspace admits no principal but its owner. The one exception is a key the
   * platform mints for a run nobody started: it has no owner and acts as the system.
   */
  async assertPersonalScopesOwnedBy(input: {
    scopes: ApiKeyScope[];
    organizationId: string;
    ownerUserId: string | null;
    isSystemManaged: boolean;
  }): Promise<void> {
    if (input.isSystemManaged && input.ownerUserId === null) return;
    for (const scope of input.scopes) {
      if (scope.scopeType === "ORGANIZATION") {
        continue;
      }

      const personal = await this.options.projects.findPersonalWorkspaceOwner({
        organizationId: input.organizationId,
        scopeId: scope.scopeId,
      });
      if (personal && personal.ownerUserId !== input.ownerUserId) {
        throw new ApiKeyScopeViolationError(
          "Personal workspace scopes may only be granted to their owner",
        );
      }
    }
  }

  async validateScope(binding: ApiKeyScope, organizationId: string): Promise<ResolvedScope> {
    if (binding.scopeType === "ORGANIZATION") {
      if (binding.scopeId !== organizationId) {
        throw new ApiKeyScopeViolationError(
          "Organization scope must match the API key's organization",
        );
      }

      return { type: "organization", id: organizationId, organizationId };
    }

    if (binding.scopeType === "TEAM") {
      try {
        await this.options.organizations.getTeam({
          organizationId,
          teamId: binding.scopeId,
        });
      } catch {
        throw new ApiKeyScopeViolationError(
          `Team ${binding.scopeId} not found in this organization`,
        );
      }

      return { type: "team", id: binding.scopeId, organizationId };
    }

    const project = await this.options.projects.getWithTeam(binding.scopeId);
    if (project.archivedAt || project.team.organizationId !== organizationId) {
      throw new ApiKeyScopeViolationError(`Project ${binding.scopeId} not found or archived`);
    }
    // ADR-177 decision 7: an aggregate owns no credential, so no key is bound to it.
    if (isAggregateProjectKind(project.kind)) {
      throw new AggregateProjectHasNoCredentialError({ meta: { projectId: binding.scopeId } });
    }

    return {
      type: "project",
      id: binding.scopeId,
      teamId: project.team.id,
      organizationId,
    };
  }

  /**
   * Refuses any binding that confers what `principal` does not itself hold there: the whole set
   * the role confers, asked through authz's own escalation rule. A personal key holds key ∩ owner.
   */
  async assertCeiling({
    principal,
    organizationId,
    bindings,
    permissions,
  }: {
    principal: AuthzPrincipalRef;
    organizationId: string;
    bindings: ApiKeyScope[];
    permissions: string[];
  }): Promise<void> {
    for (const binding of bindings) {
      const scope = await this.validateScope(binding, organizationId);
      const conferred = permissionsConferred({
        role: binding.role,
        scopeType: binding.scopeType,
        customPermissions:
          binding.role === "CUSTOM"
            ? await this.customPermissions(binding, organizationId, permissions)
            : [],
      });
      const missing = await this.options.authz.findPermissionsBeyondCaller({
        organizationId,
        caller: principal,
        scope: { type: scope.type, id: scope.id },
        permissions: [...conferred],
      });
      if (missing.length > 0) {
        throw new ApiKeyScopeViolationError(
          `Cannot grant permission ${missing.join(", ")} beyond what the granting credential holds`,
        );
      }
    }
  }

  /**
   * What a restricted key bound to every one of these scopes may carry, so the drawers offer
   * exactly what `assertCeiling` lets through: each scope's grantable permissions less what
   * the principal lacks there, intersected. Read by the same resolver, so group grants count.
   */
  async grantablePermissions({
    principal,
    organizationId,
    scopes,
  }: {
    principal: AuthzPrincipalRef;
    organizationId: string;
    scopes: Pick<ApiKeyScope, "scopeType" | "scopeId">[];
  }): Promise<string[]> {
    let grantable: string[] | null = null;
    for (const binding of scopes) {
      const scope = await this.validateScope(
        { ...binding, role: "CUSTOM", customRoleId: null },
        organizationId,
      );
      const candidates: string[] = (grantable ?? categorizablePermissions()).filter((permission) =>
        bindingScopeCanGrantPermission({ scopeType: binding.scopeType, permission }),
      );
      const missing = new Set(
        await this.options.authz.findPermissionsBeyondCaller({
          organizationId,
          caller: principal,
          scope: { type: scope.type, id: scope.id },
          permissions: candidates,
        }),
      );
      grantable = candidates.filter((permission) => !missing.has(permission));
    }

    return grantable ?? [];
  }

  private async customPermissions(
    binding: ApiKeyScope,
    organizationId: string,
    rawPermissions: string[],
  ): Promise<string[]> {
    if (rawPermissions.length > 0) {
      return [...rawPermissions].toSorted();
    }

    if (!binding.customRoleId) {
      throw new ApiKeyScopeViolationError("CUSTOM role requires a customRoleId");
    }

    const role = (await this.options.authz.listUserCreatedRoles({ organizationId })).find(
      (candidate) => candidate.id === binding.customRoleId,
    );
    if (
      !role ||
      !Array.isArray(role.permissions) ||
      !role.permissions.every((permission): permission is string => typeof permission === "string")
    ) {
      throw new ApiKeyScopeViolationError(
        `Custom role ${binding.customRoleId} not found or has malformed permissions`,
      );
    }

    return [...role.permissions].toSorted();
  }

  async writeBindings(input: {
    apiKeyId: string;
    organizationId: string;
    bindings: ApiKeyScope[];
    permissions?: string[];
    actor: { type: "user" | "system"; id: string | null };
    /** Who answers for the grants: the person creating or editing the key, else `system`. */
    caller: AuthzGrantCaller;
    replace?: boolean;
    roleId?: string;
    /**
     * The key's creation instant, set on its create only: every try then sends the same command
     * and binding ids for the key's own role and every grant, so a retry is the same fact. An
     * edit leaves it unset, so each edit is a new one.
     */
    createdAt?: Instant;
  }): Promise<ApiKeyScope[]> {
    let bindings = input.bindings;
    const ownRoleId = input.permissions?.length
      ? (input.roleId ?? `apikey:${input.apiKeyId}`)
      : null;
    const stableIds = input.createdAt
      ? {
          commandId: ownGrantCommandId({
            apiKeyId: input.apiKeyId,
            permissions: input.permissions ?? [],
            bindings: input.bindings,
          }),
          createdAt: input.createdAt,
        }
      : undefined;
    if (ownRoleId) {
      await this.options.grants.defineRole({
        organizationId: input.organizationId,
        roleId: ownRoleId,
        name: `apikey:${input.apiKeyId}`,
        permissions: [...(input.permissions ?? [])].toSorted(),
        kind: "system_api_key",
        actor: input.actor,
        ...(stableIds ? createFact(stableIds) : {}),
        requireProjection: true,
      });
      bindings = bindings.map((binding) =>
        binding.role === "CUSTOM" ? { ...binding, customRoleId: ownRoleId } : binding,
      );
    }

    // The key's own role (kind system_api_key) is assignable by no person, so its bindings were
    // bounded by assertCeiling before this; every other binding meets authz's central ceiling.
    const isOwnRole = (binding: ApiKeyScope) =>
      ownRoleId !== null && binding.role === "CUSTOM" && binding.customRoleId === ownRoleId;
    const answered = await this.attach({
      ...input,
      bindings: bindings.filter((binding) => !isOwnRole(binding)),
      stableIds,
    });
    const ownRole = await this.attach({
      ...input,
      bindings: bindings.filter(isOwnRole),
      caller: { type: "system" },
      stableIds,
    });
    if (input.replace) {
      // A duplicate is an existing binding the caller asked for again, so it is
      // just as much a keeper as a fresh one — an edit that resubmits the key's
      // current scopes attaches nothing and would otherwise revoke the lot.
      const keep = [answered, ownRole].flatMap((outcome) => [
        ...outcome.attached,
        ...outcome.duplicates,
      ]);
      await this.options.grants.revokeBindingsWhere({
        organizationId: input.organizationId,
        where: {
          apiKeyId: input.apiKeyId,
          ...(keep.length ? { id: { notIn: keep } } : {}),
        },
        actor: input.actor,
        reason: "api key grants replaced",
      });
    }

    return bindings;
  }
  private async attach(input: {
    apiKeyId: string;
    organizationId: string;
    bindings: ApiKeyScope[];
    actor: { type: "user" | "system"; id: string | null };
    caller: AuthzGrantCaller;
    /** The key's grants on its create: each named the same on every try. */
    stableIds?: { commandId: string; createdAt: Instant };
  }): Promise<AuthzAttachOutcome> {
    if (input.bindings.length === 0) return { attached: [], duplicates: [] };
    const { stableIds } = input;
    const bindings = await Promise.all(
      input.bindings.map(async (binding) => {
        const customRoleId = binding.role === "CUSTOM" ? (binding.customRoleId ?? null) : null;
        return {
          bindingId: stableIds
            ? await this.ownGrantId({ ...input, binding, customRoleId, stableIds })
            : this.options.bindingIds.generateBindingId(),
          principal: { apiKeyId: input.apiKeyId },
          role: binding.role,
          customRoleId,
          scopeType: binding.scopeType,
          scopeId: binding.scopeId,
        };
      }),
    );

    return this.options.grants.attachBindings({
      organizationId: input.organizationId,
      bindings,
      caller: input.caller,
      actor: input.actor,
      source: "grants-service",
      onDuplicate: "skip",
      ...(stableIds ? createFact(stableIds) : {}),
      // Both callers act on these rows next: a create activates the credential,
      // and a replace revokes whatever the attach did not keep. A durable
      // append that is not yet readable would hand out a token the resolver
      // refuses, or drop the grants the key already had.
      requireProjection: true,
    });
  }

  /** Authz's own id for a create's grant, so a retry names the same grant it already stored. */
  private ownGrantId(input: {
    apiKeyId: string;
    organizationId: string;
    binding: ApiKeyScope;
    customRoleId: string | null;
    stableIds: { createdAt: Instant };
  }): Promise<string> {
    return this.options.grants.resolveGrantId({
      organizationId: input.organizationId,
      principal: { type: "apiKey", id: input.apiKeyId },
      scope: { type: input.binding.scopeType, id: input.binding.scopeId },
      resourceToken: JSON.stringify([input.binding.role, input.customRoleId]),
      occurredAtMs: input.stableIds.createdAt.epochMilliseconds,
    });
  }
}
