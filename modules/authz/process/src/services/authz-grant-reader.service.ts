import { type OrganizationRole } from "@langwatch/authorization";
import {
  bindingScopeCanGrantPermission,
  builtinRolePermissions,
  seatCapsBinding,
  roleKeyForTeamRole,
  type AuthzAccessBinding,
  type AuthzAccessBreakdownInput,
  type AuthzAccessBreakdownOutput,
  type AuthzLegacyAccessNoticeInput,
  type AuthzListManagedBindingsForOrganizationInput,
  type AuthzListManagedBindingsForOrganizationOutput,
  type AuthzListManagedBindingsForUserInput,
  type AuthzListManagedBindingsForUserOutput,
} from "@langwatch/authz-contract";

import type { AuthzListingRepository } from "../repositories/authz-listing.repository.ts";
import type { AuthzManagedGrantRepository } from "../repositories/authz-managed-grant.repository.ts";
import type { AuthzOrganizationBindingsService } from "./authz-organization-bindings.service.ts";

export class AuthzGrantReaderService {
  static create(options: {
    bindings: AuthzManagedGrantRepository;
    listing: AuthzListingRepository;
    organizationBindings: Pick<AuthzOrganizationBindingsService, "listOrganizationBindings">;
  }): AuthzGrantReaderService {
    return new AuthzGrantReaderService(options);
  }

  private constructor(
    private readonly options: {
      bindings: AuthzManagedGrantRepository;
      listing: AuthzListingRepository;
      organizationBindings: Pick<AuthzOrganizationBindingsService, "listOrganizationBindings">;
    },
  ) {}

  async wouldFirstBindingDisableLegacyAccess(
    input: AuthzLegacyAccessNoticeInput,
  ): Promise<boolean> {
    const [hasBinding, hasLegacyMembership] = await Promise.all([
      this.options.bindings.hasBindingsForUser(input),
      this.options.bindings.hasLegacySharedTeamMembership(input),
    ]);

    return !hasBinding && hasLegacyMembership;
  }

  async listForUser({
    organizationId,
    userId,
  }: AuthzListManagedBindingsForUserInput): Promise<AuthzListManagedBindingsForUserOutput> {
    const bindings = await this.options.listing.findUserBindings({
      organizationId,
      userId,
    });
    const scopes = await this.scopeContext({ organizationId, bindings });

    return bindings
      .filter((binding) => !scopes.personalIds.has(binding.scopeId))
      .map((binding) => ({
        id: binding.id,
        userId: binding.userId,
        role: binding.role,
        customRoleId: binding.customRoleId,
        customRoleName: binding.customRole?.name ?? null,
        scopeType: binding.scopeType,
        scopeId: binding.scopeId,
        scopeName: scopes.names.get(binding.scopeId) ?? null,
        createdAt: binding.createdAt,
      }));
  }

  async listForOrganization({
    organizationId,
  }: AuthzListManagedBindingsForOrganizationInput): Promise<AuthzListManagedBindingsForOrganizationOutput> {
    const bindings = await this.options.organizationBindings.listOrganizationBindings({
      organizationId,
    });
    const scopes = await this.scopeContext({ organizationId, bindings });
    const manageable = bindings.filter((binding) => !scopes.personalIds.has(binding.scopeId));
    const groupIds = manageable.flatMap((binding) => (binding.groupId ? [binding.groupId] : []));
    const memberships = await this.options.bindings.findGroupMembers({
      organizationId,
      groupIds,
    });
    const membersByGroup = new Map<string, string[]>();
    for (const membership of memberships) {
      const members = membersByGroup.get(membership.groupId) ?? [];
      members.push(membership.userId);
      membersByGroup.set(membership.groupId, members);
    }

    return manageable.map((binding) => ({
      id: binding.id,
      userId: binding.userId,
      userName: binding.user?.name ?? null,
      userEmail: binding.user?.email ?? null,
      userImage: binding.user?.image ?? null,
      groupId: binding.groupId,
      groupName: binding.group?.name ?? null,
      groupScimSource: binding.group?.scimSource ?? null,
      apiKeyId: binding.apiKeyId,
      apiKeyName: binding.apiKey?.name ?? null,
      role: binding.role,
      customRoleId: binding.customRoleId,
      customRoleName: binding.customRole?.name ?? null,
      scopeType: binding.scopeType,
      scopeId: binding.scopeId,
      scopeName: scopes.names.get(binding.scopeId) ?? null,
      memberUserIds: binding.groupId ? (membersByGroup.get(binding.groupId) ?? []) : [],
      createdAt: binding.createdAt,
      expiresAt: binding.expiresAt ?? null,
    }));
  }

  async getAccessBreakdown({
    organizationId,
    userId,
    userName,
    userEmail,
  }: AuthzAccessBreakdownInput): Promise<AuthzAccessBreakdownOutput> {
    const [organizationRole, groupMemberships] = await Promise.all([
      this.options.bindings.findOrganizationRole({ organizationId, userId }),
      this.options.bindings.findUserGroups({ organizationId, userId }),
    ]);
    const groupIds = groupMemberships.map((membership) => membership.groupId);
    const bindings = await this.options.listing.findUserAndGroupBindings({
      organizationId,
      userId,
      groupIds,
    });
    const scopes = await this.scopeContext({ organizationId, bindings });
    const bindingSummary = (binding: AuthzAccessBinding) => {
      const permissions = this.permissionsForBinding(binding);
      return {
        id: binding.id,
        role: binding.role,
        customRoleName: binding.customRole?.name ?? null,
        scopeType: binding.scopeType,
        scopeId: binding.scopeId,
        scopeName: scopes.names.get(binding.scopeId) ?? null,
        permissions,
        cappedBySeat: seatCapsBinding({
          binding: { scopeType: binding.scopeType, viaGroupId: binding.groupId },
          organizationRole: organizationRole ?? "MEMBER",
          permissions,
        }),
      };
    };
    const groupBindings = new Map<string, AuthzAccessBinding[]>();
    for (const binding of bindings) {
      if (!binding.groupId) {
        continue;
      }

      const rows = groupBindings.get(binding.groupId) ?? [];
      rows.push(binding);
      groupBindings.set(binding.groupId, rows);
    }

    const orgRole = organizationRole ?? "MEMBER";

    return {
      user: {
        id: userId,
        name: userName,
        email: userEmail,
        orgRole,
        orgRolePermissions: this.permissionsForOrganizationRole(orgRole),
      },
      groups: groupMemberships.map((membership) => ({
        id: membership.group.id,
        name: membership.group.name,
        slug: membership.group.slug,
        scimSource: membership.group.scimSource,
        bindings: (groupBindings.get(membership.groupId) ?? []).map(bindingSummary),
      })),
      directBindings: bindings.filter((binding) => binding.userId === userId).map(bindingSummary),
    };
  }

  private async scopeContext({
    organizationId,
    bindings,
  }: {
    organizationId: string;
    bindings: readonly Pick<AuthzAccessBinding, "scopeType" | "scopeId">[];
  }): Promise<{ names: Map<string, string>; personalIds: Set<string> }> {
    const rows = await this.options.bindings.findScopeRows({
      organizationId,
      scopes: bindings,
    });
    const names = new Map(rows.map((row) => [row.id, row.name]));
    const personalIds = new Set(
      rows.filter((row) => row.personalWorkspaceName !== null).map((row) => row.id),
    );

    return { names, personalIds };
  }

  private permissionsForBinding(binding: AuthzAccessBinding): string[] {
    if (binding.role === "CUSTOM" && binding.customRole) {
      return Array.isArray(binding.customRole.permissions)
        ? binding.customRole.permissions.filter(
            (permission): permission is string =>
              typeof permission === "string" &&
              // A legacy `ops:*` entry confers nothing (the platform fence), so it is not shown.
              bindingScopeCanGrantPermission({ scopeType: "ORGANIZATION", permission }),
          )
        : [];
    }

    if (binding.scopeType === "ORGANIZATION") {
      const organizationRole = this.organizationRoleForBinding(binding);

      return this.permissionsForOrganizationRole(organizationRole);
    }

    return [...builtinRolePermissions(roleKeyForTeamRole(binding.role))];
  }

  private organizationRoleForBinding(binding: AuthzAccessBinding): OrganizationRole {
    if (binding.role === "ADMIN") {
      return "ADMIN";
    }

    if (binding.role === "MEMBER") {
      return "MEMBER";
    }

    return "EXTERNAL";
  }

  private permissionsForOrganizationRole(role: OrganizationRole): string[] {
    return [...builtinRolePermissions(role === "ADMIN" ? "org-admin" : "org-member")];
  }
}
