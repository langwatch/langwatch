import {
  API_KEY_FACTS_LIMIT,
  ApiKeyNotFoundError,
  ApiKeyPermissionDeniedError,
  type ApiKey,
  type ApiKeyBinding,
  type ApiKeyCredentialCheck,
  type ApiKeyDetail,
  type ApiKeyFacts,
  type ApiKeyName,
  type ApiKeyProject,
  type ApiKeyRoleSummary,
  type ApiKeyTeam,
  type ApiKeyUser,
  isSystemApiKey,
  type ScenarioRunKeyBinding,
} from "@langwatch/api-key-contract";
import { NON_DESTINATION_PROJECT_KINDS } from "@langwatch/project-contract";

import type { ApiKeyRepository, StoredApiKey } from "../repositories/api-key.repository.ts";
import { apiKeyFactsOf } from "../rules/api-key-facts.rules.ts";
import { scenarioRunBindingOf } from "../rules/run-key.rules.ts";
import { ApiKeyGrantsService } from "./api-key-grants.service.ts";
import type { ApiKeyDependencies } from "./api-key.service.ts";

function publicApiKey(row: StoredApiKey): ApiKey {
  const { hashedSecret: _hashedSecret, ...key } = row;

  return key;
}

function isApiKeyVisibleToMember(key: ApiKey, userId: string | null): boolean {
  return Boolean(
    userId && (key.userId === userId || (key.userId === null && key.ingestSourceType === null)),
  );
}

export class ApiKeyCatalogService {
  static create(
    options: ApiKeyDependencies & { repository: ApiKeyRepository },
  ): ApiKeyCatalogService {
    return new ApiKeyCatalogService(options.repository, options);
  }

  private readonly bindings: ApiKeyGrantsService;

  private constructor(
    private readonly repository: ApiKeyRepository,
    private readonly options: ApiKeyDependencies,
  ) {
    this.bindings = ApiKeyGrantsService.create({ authz: options.authz });
  }

  async findById({ id }: { id: string }): Promise<ApiKey | null> {
    const row = await this.repository.findById({ id });

    return row ? publicApiKey(await this.bindings.attachOne(row)) : null;
  }

  /** The scenario run a run key was minted for (ADR-228); null for any other or unknown key. */
  async findScenarioRunBinding({
    apiKeyId,
  }: {
    apiKeyId: string;
  }): Promise<ScenarioRunKeyBinding | null> {
    const read = scenarioRunBindingOf({ row: await this.repository.findById({ id: apiKeyId }) });
    return read.kind === "bound" ? read.binding : null;
  }

  async getByIdForCaller(input: {
    id: string;
    organizationId: string;
    callerUserId: string | null;
    callerCanReadAnyKey: boolean;
  }): Promise<ApiKeyDetail> {
    const row = await this.getInOrganization(input.id, input.organizationId);
    const isHiddenFromCaller =
      isSystemApiKey(row) ||
      (!input.callerCanReadAnyKey && !isApiKeyVisibleToMember(row, input.callerUserId));
    if (isHiddenFromCaller) {
      throw new ApiKeyNotFoundError(input.id);
    }

    return {
      ...publicApiKey(row),
      permissions: await this.customPermissions(row, input.organizationId),
    };
  }

  async findNameByIdInOrg(input: {
    id: string;
    organizationId: string;
  }): Promise<ApiKeyName | null> {
    const row = await this.repository.findByIdInOrganization(input);

    return row ? { name: row.name, revoked: row.revokedAt !== null } : null;
  }

  async getUserBindings(input: {
    userId: string;
    organizationId: string;
  }): Promise<ApiKeyBinding[]> {
    const bindings = await this.options.authz.listUserBindings(input);

    return bindings.map((binding) => ({
      id: binding.id,
      role: binding.role,
      customRoleId: binding.customRoleId,
      scopeType: binding.scopeType,
      scopeId: binding.scopeId,
    }));
  }

  async getOrgProjects({ organizationId }: { organizationId: string }): Promise<ApiKeyProject[]> {
    const page = await this.options.projects.listByOrganization({
      organizationId,
      page: 1,
      limit: 1000,
    });

    // Neither the governance project nor an aggregate receives traces through a key.
    return page.data
      .filter((project) => !NON_DESTINATION_PROJECT_KINDS.includes(project.kind))
      .map((project) => ({ id: project.id, name: project.name, teamId: project.teamId }));
  }

  async getOrgTeams({ organizationId }: { organizationId: string }): Promise<ApiKeyTeam[]> {
    const page = await this.options.organizations.listTeams({
      organizationId,
      page: 1,
      limit: 1000,
    });

    return page.data.map((team) => ({ id: team.id, name: team.name }));
  }

  async getOrgMembers({ organizationId }: { organizationId: string }): Promise<ApiKeyUser[]> {
    const members = new Map<string, ApiKeyUser>();
    for (const binding of await this.options.authz.listOrganizationBindings({
      organizationId,
    })) {
      if (binding.user) {
        members.set(binding.user.id, {
          id: binding.user.id,
          name: binding.user.name,
          email: binding.user.email,
        });
      }
    }

    return [...members.values()];
  }

  async list(input: { userId: string; organizationId: string }): Promise<ApiKey[]> {
    const rows = await this.repository.findForUser(input);

    return (await this.bindings.attach(rows)).map(publicApiKey);
  }

  async listAll({ organizationId }: { organizationId: string }): Promise<ApiKey[]> {
    const rows = await this.repository.findForOrganization({ organizationId });

    return (await this.bindings.attach(rows)).map(publicApiKey);
  }

  /** Every key of the organization as ids, kinds, reach and times; never a name or secret. */
  async findKeyFactsForOrganization({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<ApiKeyFacts[]> {
    const rows = await this.repository.findEveryKeyInOrganization({
      organizationId,
      limit: API_KEY_FACTS_LIMIT,
    });
    const keys = await this.bindings.attach(rows);
    const roleIds = [
      ...new Set(keys.flatMap((key) => key.grants.flatMap((grant) => grant.customRoleId ?? []))),
    ];
    const roles =
      roleIds.length === 0
        ? []
        : await this.options.authz.findRolePermissions({ organizationId, roleIds });
    const customRolePermissions = new Map(roles.map((role) => [role.id, role.permissions]));

    return keys.map((key) => apiKeyFactsOf({ key, customRolePermissions }));
  }

  async listForCaller(input: ApiKeyCredentialCheck): Promise<ApiKey[]> {
    const { organizationId, userId } = input;
    if (userId) return this.list({ userId, organizationId });

    const canManage = await this.options.authz.hasApiKeyPermission({
      apiKeyId: input.apiKeyId,
      userId,
      organizationId,
      scope: { type: "org", id: organizationId },
      permission: "organization:manage",
    });
    if (!canManage) throw new ApiKeyPermissionDeniedError("organization:manage");

    return this.listAll({ organizationId });
  }

  async findIngestionKey(input: {
    organizationId: string;
    projectId: string;
    sourceType: string;
  }): Promise<ApiKey | null> {
    const row = await this.repository.findIngestKey({
      organizationId: input.organizationId,
      sourceType: input.sourceType,
      apiKeyIds: await this.bindings.findKeyIdsReachingProject(input),
    });

    return row ? publicApiKey(await this.bindings.attachOne(row)) : null;
  }

  async findByLookupId(input: { lookupId: string }): Promise<ApiKey | null> {
    const row = await this.repository.findByLookupId(input);

    return row ? publicApiKey(await this.bindings.attachOne(row)) : null;
  }

  async listIngestionKeysForProject(input: {
    organizationId: string;
    projectId: string;
  }): Promise<ApiKey[]> {
    const rows = await this.repository.findIngestKeys({
      organizationId: input.organizationId,
      apiKeyIds: await this.bindings.findKeyIdsReachingProject(input),
    });

    return (await this.bindings.attach(rows)).map(publicApiKey);
  }

  async findIngestionKeysForUser(input: {
    organizationId: string;
    userId: string;
  }): Promise<ApiKey[]> {
    const rows = await this.repository.findIngestKeysForUser(input);

    return (await this.bindings.attach(rows)).map(publicApiKey);
  }

  async customRoles(ids: string[], organizationId: string): Promise<ApiKeyRoleSummary[]> {
    if (ids.length === 0) {
      return [];
    }

    return this.options.authz.findRolePermissions({ organizationId, roleIds: ids });
  }

  private async getInOrganization(id: string, organizationId: string): Promise<StoredApiKey> {
    const row = await this.repository.findByIdInOrganization({
      id,
      organizationId,
    });
    if (!row) {
      throw new ApiKeyNotFoundError(id);
    }

    return this.bindings.attachOne(row);
  }

  private async customPermissions(row: StoredApiKey, organizationId: string): Promise<string[]> {
    const roleIds = [
      ...new Set(
        row.grants.flatMap((binding) => (binding.customRoleId ? [binding.customRoleId] : [])),
      ),
    ];
    if (roleIds.length === 0) {
      return [];
    }

    const roles = await this.options.authz.findRolePermissions({ organizationId, roleIds });

    return [...new Set(roles.flatMap((role) => role.permissions))].toSorted();
  }
}
