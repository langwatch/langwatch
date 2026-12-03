/**
 * @vitest-environment node
 * A virtual key records the person and the API key it descends from, and a suspended organisation
 * mints none (ADR-210). The real virtual key service over memory twins; authz and api-key are
 * peers. Spec: modules/gateway/specs/virtual-key-lineage.feature
 */
import { HandledError } from "@langwatch/handled-error";
import { describe, expect, it } from "vitest";

import {
  apiKeyPeer,
  credentialStanding,
  memoryVirtualKeyService,
  oneProjectDirectory,
  serviceApiKey,
  standingPeer,
} from "../../../../__tests__/support/credential-standing.fixture.ts";

const ORG = "org_1";
const PROJECT_SCOPE = [{ scopeType: "PROJECT" as const, scopeId: "project_1" }];
const SERVICE_KEY = serviceApiKey({
  id: "key_service",
  organizationId: ORG,
  lineageUserId: "alice",
});

function harness() {
  const state = credentialStanding();
  const { virtualKeys, repositories } = memoryVirtualKeyService({
    projects: oneProjectDirectory({ projectId: "project_1" }),
    standing: standingPeer({ state }),
    apiKeys: apiKeyPeer({ keys: [SERVICE_KEY] }),
  });
  const stored = async (id: string) =>
    repositories.virtualKeys.findById({ id, organizationId: ORG });
  const storedInOrganization = () => repositories.virtualKeys.findAllInOrganization(ORG);

  return { virtualKeys, stored, storedInOrganization, state };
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
      const { virtualKeys, storedInOrganization, state } = harness();
      state.suspended.add(ORG);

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
      expect(await storedInOrganization()).toEqual([]);
    });
  });

  describe("when another organisation is suspended", () => {
    /** @scenario A suspended organisation creates no virtual key by any route */
    it("creates the key in this one", async () => {
      const { virtualKeys, storedInOrganization, state } = harness();
      state.suspended.add("org_other");

      await virtualKeys.create({
        organizationId: ORG,
        name: "allowed",
        scopes: PROJECT_SCOPE,
        actorUserId: "alice",
        requestedBy: { apiKeyId: null, userId: "alice" },
      });

      expect(await storedInOrganization()).toHaveLength(1);
    });
  });
});
