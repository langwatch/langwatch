/**
 * @vitest-environment node
 * A virtual key records the person and the API key it descends from, and a suspended organisation
 * mints none (ADR-210). Spec: modules/gateway/specs/virtual-key-lineage.feature
 */
import type { ApiKey, ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuthzApi, AuthzStanding } from "@langwatch/authz-contract";
import { HandledError } from "@langwatch/handled-error";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { MemoryGatewayRepositories } from "../../../../repositories/memory/memory.gateway.repositories.ts";
import {
  type GatewayPlatformProviders,
  GatewayScopeResolutionService,
} from "../../../../services/gateway-scope-resolution.service.ts";
import { VirtualKeyCryptoService } from "../virtual-key-crypto.service.ts";
import { VirtualKeyService } from "../virtual-key.service.ts";

const ORG = "org_1";
const PROJECT_SCOPE = [{ scopeType: "PROJECT" as const, scopeId: "project_1" }];
const SERVICE_KEY = { id: "key_service", userId: null, lineageUserId: "alice" } as ApiKey;

function harness({ organization = true }: { organization?: boolean } = {}) {
  const projects = createApiFixture<ProjectApi>({
    listIdsByOrganization: async () => ["project_1"],
    resolveTraceDestination: async () => ({
      outcome: "resolved",
      project: { id: "project_1", teamId: "team_1", archivedAt: null, kind: "application" },
    }),
  });
  const getStanding = vi.fn<AuthzApi["getStanding"]>(async (): Promise<AuthzStanding> => ({
    person: true,
    organization,
  }));
  const repositories = MemoryGatewayRepositories.create();
  const create = vi.spyOn(repositories.virtualKeys, "create");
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
    standing: createApiFixture<AuthzApi>({ getStanding }),
    apiKeys: createApiFixture<ApiKeyApi>({
      findById: async ({ id }) => (id === SERVICE_KEY.id ? SERVICE_KEY : null),
    }),
  });
  const stored = async (id: string) =>
    repositories.virtualKeys.findById({ id, organizationId: ORG });

  return { virtualKeys, stored, create, getStanding };
}

async function codeOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return HandledError.isHandled(error) ? error.code : error;
  }
  return null;
}

describe("a virtual key's lineage", () => {
  describe("when a service key creates a virtual key with no principal", () => {
    /** @scenario A virtual key made through an API key records that key and its person */
    it("records the service key's person and the service key", async () => {
      const { virtualKeys, stored } = harness();

      const { virtualKey } = await virtualKeys.create({
        organizationId: ORG,
        name: "through a key",
        scopes: PROJECT_SCOPE,
        actorUserId: "svc_key_service",
        requestedBy: { apiKeyId: SERVICE_KEY.id, userId: null },
      });

      expect(await stored(virtualKey.id)).toMatchObject({
        lineageUserId: "alice",
        lineageApiKeyId: SERVICE_KEY.id,
      });
    });
  });

  describe("when a signed-in person creates a virtual key for a principal", () => {
    /** @scenario A virtual key for a principal records the principal as its person */
    it("records the principal as its person", async () => {
      const { virtualKeys, stored } = harness();

      const { virtualKey } = await virtualKeys.create({
        organizationId: ORG,
        name: "for bob",
        scopes: PROJECT_SCOPE,
        principalUserId: "bob",
        actorUserId: "alice",
        requestedBy: { apiKeyId: null, userId: "alice" },
      });

      expect(await stored(virtualKey.id)).toMatchObject({ lineageUserId: "bob" });
    });
  });

  describe("when a signed-in person creates a virtual key with no principal", () => {
    /** @scenario A virtual key made by a signed-in person records that person */
    it("records that person and no requesting key", async () => {
      const { virtualKeys, stored } = harness();

      const { virtualKey } = await virtualKeys.create({
        organizationId: ORG,
        name: "mine",
        scopes: PROJECT_SCOPE,
        actorUserId: "alice",
        requestedBy: { apiKeyId: null, userId: "alice" },
      });

      expect(await stored(virtualKey.id)).toMatchObject({
        lineageUserId: "alice",
        lineageApiKeyId: null,
      });
    });
  });

  describe("when the product provisions a key with no principal and no requester", () => {
    /** @scenario A product-managed virtual key records no person */
    it("records no person and no requesting key", async () => {
      const { virtualKeys, stored } = harness();

      const { virtualKey } = await virtualKeys.create({
        organizationId: ORG,
        name: "Langy",
        scopes: PROJECT_SCOPE,
        actorUserId: "alice",
        purpose: "LANGY",
      });

      expect(await stored(virtualKey.id)).toMatchObject({
        lineageUserId: null,
        lineageApiKeyId: null,
      });
    });
  });
});

describe("a suspended organisation", () => {
  describe("when a virtual key is created where nobody stands", () => {
    /** @scenario A suspended organisation creates no virtual key by any route */
    it("refuses with organization_suspended and writes nothing", async () => {
      const { virtualKeys, create, getStanding } = harness({ organization: false });

      expect(
        await codeOf(() =>
          virtualKeys.create({
            organizationId: ORG,
            name: "refused",
            scopes: PROJECT_SCOPE,
            actorUserId: "alice",
            requestedBy: { apiKeyId: null, userId: "alice" },
          }),
        ),
      ).toBe("organization_suspended");
      expect(create).not.toHaveBeenCalled();
      expect(getStanding).toHaveBeenCalledWith({ organizationId: ORG, userId: null });
    });
  });
});
