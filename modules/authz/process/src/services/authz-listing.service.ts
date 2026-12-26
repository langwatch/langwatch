import type {
  AuthzAccessBinding,
  AuthzBindingForSynthesis,
  AuthzCustomRole,
  AuthzFindRolePermissionsInput,
  AuthzListApiKeyBindingsInput,
  AuthzListBindingsForSynthesisInput,
  AuthzListGroupBindingsInput,
  AuthzListOrganizationBindingsInput,
  AuthzListScopeBindingsInput,
  AuthzListTeamMemberBindingsInput,
  AuthzListUserAndGroupBindingsInput,
  AuthzListUserBindingsInput,
  AuthzRolePermissions,
  AuthzTeamMemberBinding,
} from "@langwatch/authz-contract";
import { z } from "zod";

import type { AuthzListingRepository } from "../repositories/authz-listing.repository.ts";
import { AuthzOrganizationBindingsService } from "./authz-organization-bindings.service.ts";

const rolePermissionListSchema = z.array(z.string());

/** Lists the bindings and custom roles on record; it decides nothing. */
export class AuthzListingService {
  static create(options: { listing: AuthzListingRepository }): AuthzListingService {
    return new AuthzListingService(options.listing);
  }

  private readonly organizationBindings: AuthzOrganizationBindingsService;

  private constructor(private readonly listing: AuthzListingRepository) {
    this.organizationBindings = AuthzOrganizationBindingsService.create({ listing });
  }

  async listUserBindings(args: AuthzListUserBindingsInput): Promise<AuthzAccessBinding[]> {
    return this.listing.findUserBindings(args);
  }

  async listOrganizationBindings(
    args: AuthzListOrganizationBindingsInput,
  ): Promise<AuthzAccessBinding[]> {
    return this.organizationBindings.listOrganizationBindings(args);
  }

  async listUserAndGroupBindings(
    args: AuthzListUserAndGroupBindingsInput,
  ): Promise<AuthzAccessBinding[]> {
    return this.listing.findUserAndGroupBindings(args);
  }

  async listScopeBindings(args: AuthzListScopeBindingsInput): Promise<AuthzAccessBinding[]> {
    return this.listing.findScopeBindings(args);
  }

  async listApiKeyBindings(args: AuthzListApiKeyBindingsInput): Promise<AuthzAccessBinding[]> {
    return this.listing.findApiKeyBindings(args);
  }

  async listGroupBindings(args: AuthzListGroupBindingsInput): Promise<AuthzAccessBinding[]> {
    return this.listing.findGroupBindings(args);
  }

  async listTeamMemberBindings(
    args: AuthzListTeamMemberBindingsInput,
  ): Promise<Map<string, AuthzTeamMemberBinding[]>> {
    return this.listing.findTeamMemberBindings(args);
  }

  async listBindingsForSynthesis(
    args: AuthzListBindingsForSynthesisInput,
  ): Promise<AuthzBindingForSynthesis[]> {
    return this.listing.findBindingsForSynthesis(args);
  }

  async listUserCreatedRoles(args: AuthzListOrganizationBindingsInput): Promise<AuthzCustomRole[]> {
    return this.listing.findUserCreatedRoles(args);
  }

  /** A malformed stored permission set grants nothing: one bad row must not fail a read. */
  async findRolePermissions(args: AuthzFindRolePermissionsInput): Promise<AuthzRolePermissions[]> {
    const rows = await this.listing.findRolePermissionRows(args);
    return rows.map(({ id, name, permissions }) => {
      const parsed = rolePermissionListSchema.safeParse(permissions);
      return { id, name, permissions: parsed.success ? parsed.data : [] };
    });
  }
}
