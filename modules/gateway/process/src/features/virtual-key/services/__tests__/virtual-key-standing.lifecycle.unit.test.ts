/**
 * @vitest-environment node
 * A virtual key create asks the organisation's standing again inside its write, and a suspension
 * revokes the virtual keys that descend from the person (ADR-209, ADR-210).
 * Spec: modules/gateway/specs/virtual-key-lineage.feature
 */
import type { ApiKey, ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { GatewayCredentialRequester } from "@langwatch/gateway-contract";
import { HandledError } from "@langwatch/handled-error";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryGatewayRepositories } from "../../../../repositories/memory/memory.gateway.repositories.ts";
import { MemoryGatewayStore } from "../../../../repositories/memory/memory.gateway.store.ts";
import {
  type GatewayPlatformProviders,
  GatewayScopeResolutionService,
} from "../../../../services/gateway-scope-resolution.service.ts";
import { VirtualKeyCryptoService } from "../virtual-key-crypto.service.ts";
import { VirtualKeyService } from "../virtual-key.service.ts";

const ORG = "org_shared";
const SAM = "user_sam";
const RAVI = "user_ravi";
const OPERATOR = "user_operator";
const PROJECT_SCOPE = [{ scopeType: "PROJECT" as const, scopeId: "project_1" }];

/** A service key with no owner, descended from `lineageUserId`. */
function serviceKey({ id, lineageUserId }: { id: string; lineageUserId: string }): ApiKey {
  const at = new Date(0);
  return {
    id,
    name: id,
    description: null,
    organizationId: ORG,
    userId: null,
    createdByUserId: null,
    createdByDeviceLabel: null,
    lookupId: `lookup-${id}`,
    permissionMode: "all",
    expiresAt: null,
    revokedAt: null,
    lastUsedAt: null,
    ingestSourceType: null,
    ingestionTemplateId: null,
    lineageUserId,
    createdAt: at,
    updatedAt: at,
    grants: [],
  };
}

const SERVICE_KEYS = [
  serviceKey({ id: "key_from_sam", lineageUserId: SAM }),
  serviceKey({ id: "key_from_ravi", lineageUserId: RAVI }),
];

/** `organizationStands` answers each standing read in turn; the last answer repeats. */
function harness({ organizationStands = [true] }: { organizationStands?: boolean[] } = {}) {
  const answers = [...organizationStands];
  const projects = createApiFixture<ProjectApi>({
    resolveTraceDestination: async () => ({
      outcome: "resolved",
      project: { id: "project_1", teamId: "team_1", archivedAt: null, kind: "application" },
    }),
  });
  const store = MemoryGatewayStore.create();
  const { repositories } = new MemoryGatewayRepositories(store);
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
    crypto: VirtualKeyCryptoService.create({ pepper: "test-virtual-key-pepper" }),
    standing: createApiFixture<AuthzApi>({
      getStanding: async () => ({
        person: true,
        organization: (answers.length > 1 ? answers.shift() : answers[0]) ?? true,
      }),
    }),
    apiKeys: createApiFixture<ApiKeyApi>({
      findById: async ({ id }) => SERVICE_KEYS.find((key) => key.id === id) ?? null,
    }),
  });
  const mintThrough = (apiKeyId: string) => {
    const requestedBy: GatewayCredentialRequester = { apiKeyId, userId: null };
    return virtualKeys.create({
      organizationId: ORG,
      name: `made through ${apiKeyId}`,
      scopes: PROJECT_SCOPE,
      actorUserId: `svc_${apiKeyId}`,
      requestedBy,
    });
  };

  return { virtualKeys, repositories, store, mintThrough };
}

describe("VirtualKeyService.create", () => {
  describe("when the organisation stops standing after the first check", () => {
    /** @scenario A virtual key create asks the organisation again inside its write */
    it("refuses with organization_suspended and writes no key and no audit entry", async () => {
      const { repositories, store, mintThrough } = harness({ organizationStands: [true, false] });

      const refusal = await mintThrough("key_from_ravi").then(
        () => null,
        (error: unknown) => (HandledError.isHandled(error) ? error.code : error),
      );

      expect(refusal).toBe("organization_suspended");
      await expect(repositories.virtualKeys.findUnrevokedInOrganization(ORG)).resolves.toEqual([]);
      expect(store.auditEntries).toEqual([]);
    });
  });
});

describe("VirtualKeyService.revokeOfUser", () => {
  describe("when a virtual key descends from Sam through a service key he created", () => {
    /** @scenario A suspension revokes the virtual keys that descend from the person */
    it("revokes it and leaves the one that descends from Ravi live", async () => {
      const { virtualKeys, repositories, mintThrough } = harness();
      const fromSam = await mintThrough("key_from_sam");
      const fromRavi = await mintThrough("key_from_ravi");

      const answer = await virtualKeys.revokeOfUser({
        organizationIds: [ORG],
        userId: SAM,
        actorUserId: OPERATOR,
      });

      expect(answer).toEqual({ revoked: 1 });
      const statusOf = async (id: string) =>
        (await repositories.virtualKeys.findById({ id, organizationId: ORG }))?.status;
      expect(await statusOf(fromSam.virtualKey.id)).toBe("REVOKED");
      expect(await statusOf(fromRavi.virtualKey.id)).toBe("ACTIVE");
    });
  });
});
