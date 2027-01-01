// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
// Whether an API key holds a permission in an MCP session's project, asked as the REST door asks it.

import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuthzPermission } from "@langwatch/authorization";
import type { AuthzApi } from "@langwatch/authz-contract";

/** What decides which tools a key session is offered, read once when the session opens. */
export type GovernanceMcpKeyStanding =
  | Readonly<{ live: false }>
  | Readonly<{ live: true; staffAccess: boolean; owned: boolean }>;

/** Resolved in the project, then its grants at project scope (`isWithinCeiling`). */
export class GovernanceMcpKeyPermissionService {
  private constructor(
    private readonly apiKeys: Pick<ApiKeyApi, "findResolvedToken">,
    private readonly permissions: Pick<AuthzApi, "hasApiKeyPermission">,
  ) {}

  static create({
    apiKeys,
    permissions,
  }: {
    apiKeys: Pick<ApiKeyApi, "findResolvedToken">;
    permissions: Pick<AuthzApi, "hasApiKeyPermission">;
  }): GovernanceMcpKeyPermissionService {
    return new GovernanceMcpKeyPermissionService(apiKeys, permissions);
  }

  /** A revoked, unknown or legacy key, or one resolving to another project, holds nothing. */
  async holds({
    apiKey,
    projectId,
    permission,
  }: {
    apiKey: string;
    projectId: string;
    permission: AuthzPermission;
  }): Promise<boolean> {
    const resolved = await this.apiKeys.findResolvedToken({ token: apiKey, projectId });
    if (resolved?.type !== "apiKey" || resolved.project.id !== projectId) return false;
    return this.permissions.hasApiKeyPermission({
      apiKeyId: resolved.apiKeyId,
      userId: resolved.userId,
      organizationId: resolved.organizationId,
      scope: { type: "project", id: resolved.project.id, teamId: resolved.project.teamId },
      permission,
    });
  }

  /** A staff key (ADR-202) and a key no person owns, told apart as the REST door tells them. */
  async standingOf({
    apiKey,
    projectId,
  }: {
    apiKey: string;
    projectId: string;
  }): Promise<GovernanceMcpKeyStanding> {
    const resolved = await this.apiKeys.findResolvedToken({ token: apiKey, projectId });
    if (resolved?.type !== "apiKey" || resolved.project.id !== projectId) return { live: false };
    return {
      live: true,
      staffAccess: resolved.isStaffAccessKey === true,
      owned: resolved.userId !== null,
    };
  }
}
