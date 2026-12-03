/**
 * The peers a virtual key's lineage reads (ADR-210): authz's standing and api-key's directory,
 * answering from their input over in-test state as the real modules do, and the real virtual key
 * service composed over the gateway's memory twins.
 */
import type { ApiKey, ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

import { VirtualKeyCryptoService } from "../../features/virtual-key/services/virtual-key-crypto.service.ts";
import { VirtualKeyService } from "../../features/virtual-key/services/virtual-key.service.ts";
import type { GatewayRepositories } from "../../repositories/gateway.repositories.ts";
import { MemoryGatewayRepositories } from "../../repositories/memory/memory.gateway.repositories.ts";
import {
  type GatewayPlatformProviders,
  GatewayScopeResolutionService,
} from "../../services/gateway-scope-resolution.service.ts";

export const TEST_VIRTUAL_KEY_PEPPER = "test-virtual-key-pepper";

/** Who is out of standing, per membership, and which organisations have nobody in standing. */
export type CredentialStanding = Readonly<{
  outOfStanding: Set<string>;
  suspended: Set<string>;
}>;

/** One person's membership of one organisation, the unit standing is held per. */
export function membershipOf({
  organizationId,
  userId,
}: {
  organizationId: string;
  userId: string;
}): string {
  return `${organizationId}/${userId}`;
}

export function credentialStanding(): CredentialStanding {
  return { outOfStanding: new Set(), suspended: new Set() };
}

/** Authz's `getStanding`, answered from the organisation and person it is asked about. */
export function standingPeer({ state }: { state: CredentialStanding }) {
  return createApiFixture<AuthzApi>({
    getStanding: async ({ organizationId, userId }) => ({
      person: userId === null || !state.outOfStanding.has(membershipOf({ organizationId, userId })),
      organization: !state.suspended.has(organizationId),
    }),
  });
}

/** Api-key's `findById`, answered from the keys the test holds. */
export function apiKeyPeer({ keys }: { keys: readonly ApiKey[] }) {
  return createApiFixture<ApiKeyApi>({
    findById: async ({ id }) => keys.find((key) => key.id === id) ?? null,
  });
}

/** A live service key nobody owns, whose lineage names the person it descends from. */
export function serviceApiKey({
  id,
  organizationId,
  lineageUserId,
}: {
  id: string;
  organizationId: string;
  lineageUserId: string;
}): ApiKey {
  const at = new Date("2026-09-01T00:00:00.000Z");
  return {
    id,
    name: id,
    description: null,
    organizationId,
    userId: null,
    createdByUserId: null,
    createdByDeviceLabel: null,
    parentApiKeyId: null,
    lookupId: `lookup_${id}`,
    permissionMode: "all",
    expiresAt: null,
    revokedAt: null,
    lastUsedAt: null,
    ingestSourceType: null,
    ingestionTemplateId: null,
    lineageUserId,
    lineageApiKeyId: null,
    createdAt: at,
    updatedAt: at,
    grants: [],
  };
}

/** A project directory holding one project of one team. */
export function oneProjectDirectory({ projectId }: { projectId: string }) {
  const project = {
    id: projectId,
    teamId: "team_1",
    archivedAt: null,
    kind: "application" as const,
  };
  return createApiFixture<ProjectApi>({
    listIdsByOrganization: async () => [projectId],
    findTraceDestination: async (id) => (id === projectId ? project : null),
    resolveTraceDestination: async () => ({ outcome: "resolved", project }),
  });
}

/** The real virtual key service over the gateway's memory twins, as gateway.app.ts composes it. */
export function memoryVirtualKeyService({
  projects,
  standing,
  apiKeys,
}: {
  projects: ProjectApi;
  standing: Pick<AuthzApi, "getStanding">;
  apiKeys: Pick<ApiKeyApi, "findById">;
}): { virtualKeys: VirtualKeyService; repositories: GatewayRepositories } {
  const repositories = MemoryGatewayRepositories.create();
  const virtualKeys = VirtualKeyService.create({
    transactions: repositories.transactions,
    keyBudgets: repositories.keyBudgets,
    scopeResolution: GatewayScopeResolutionService.create({
      repository: repositories.scopeResolution,
      platformProviders: createApiFixture<GatewayPlatformProviders>({}),
      projects,
    }),
    projects,
    repository: repositories.virtualKeys,
    changeEvents: repositories.changeEvents,
    auditLog: repositories.audit,
    crypto: VirtualKeyCryptoService.create({ pepper: TEST_VIRTUAL_KEY_PEPPER }),
    standing,
    apiKeys,
  });
  return { virtualKeys, repositories };
}
