/**
 * Which provider rows live keys use: one chain per route, and a bound the answer names.
 * Spec: modules/staff-access/specs/staff-access-functions-connections.feature
 */
import type { VirtualKeyWithScopes } from "@langwatch/gateway-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import type { VirtualKeyService } from "../../features/virtual-key/services/virtual-key.service.ts";
import {
  GatewayKeyChainReadService,
  LIVE_KEYS_CHECKED_MAX,
} from "../gateway-key-chain-read.service.ts";

const ORG = "org_1";

/** A live key allowed only `modelProviderId`; the read under test names it by its allowlist. */
function liveKey({ id, allowed }: { id: string; allowed: string }): VirtualKeyWithScopes {
  const now = nowInstant();
  return {
    id,
    organizationId: ORG,
    name: id,
    description: null,
    status: "ACTIVE",
    purpose: "USER",
    externalId: null,
    metadata: {},
    disabledAt: null,
    disabledReason: null,
    expiresAt: null,
    hashedSecret: "hashed",
    displayPrefix: "lw_vk_",
    principalUserId: null,
    traceProjectId: null,
    config: { providersAllowed: [allowed] },
    revision: 1n,
    previousHashedSecret: null,
    previousSecretValidUntil: null,
    revokedAt: null,
    revokedById: null,
    createdAt: now,
    updatedAt: now,
    createdById: "usr_1",
    lastUsedAt: null,
    routingPolicyId: null,
    routingMode: "NONE",
    scopes: [{ scopeType: "ORGANIZATION", scopeId: ORG }],
    principalUser: null,
    routingPolicy: null,
  };
}

function readsOver(keys: VirtualKeyWithScopes[]) {
  const resolved: string[] = [];
  const service = GatewayKeyChainReadService.create({
    virtualKeys: createApiFixture<VirtualKeyService>({
      findLiveInOrganizationInternal: async ({ limit }) => keys.slice(0, limit),
    }),
    dispatch: {
      dispatchChain: async (vk) => {
        resolved.push(vk.id);
        const [modelProviderId = ""] =
          (vk.config as { providersAllowed?: string[] }).providersAllowed ?? [];
        return {
          virtualKeyId: vk.id,
          traceProjectId: null,
          status: "ACTIVE",
          purpose: "USER",
          routingMode: "NONE",
          routingPolicyId: null,
          routingPolicyName: null,
          providersAllowed: [modelProviderId],
          chain: vk.id.startsWith("lwm_") ? [] : [{ modelProviderId, provider: "azure" }],
          routingExcluded: [],
          accessExcluded: [],
        };
      },
    },
  });
  return { service, resolved };
}

describe("given more live keys than one read checks, most of them routed alike", () => {
  const alike = Array.from({ length: LIVE_KEYS_CHECKED_MAX - 1 }, (_, index) =>
    liveKey({ id: `vk_${index}`, allowed: "mp_a" }),
  );
  const keys = [
    ...alike,
    liveKey({ id: "vk_b", allowed: "mp_b" }),
    liveKey({ id: "vk_past_the_limit", allowed: "mp_c" }),
  ];

  describe("when the gateway is asked which provider rows live keys use", () => {
    /** @scenario "The gateway resolves keys that route alike once and stops at its limit" */
    it("resolves one chain per route and says it did not check every key", async () => {
      const { service, resolved } = readsOver(keys);

      await expect(
        service.getLiveKeyProviderUse({
          organizationId: ORG,
          modelProviderIds: ["mp_a", "mp_b", "mp_c"],
        }),
      ).resolves.toEqual({ usedModelProviderIds: ["mp_a", "mp_b"], everyKeyChecked: false });
      expect(resolved).toHaveLength(2);
      expect(resolved).not.toContain("vk_past_the_limit");
    });
  });

  describe("when a key for LangWatch's own models shares the scopes and settings of a live key", () => {
    it.each([
      ["older", ["lwm_1", "vk_1"]],
      ["newer", ["vk_1", "lwm_1"]],
    ])("still reports the live key's row, the managed key being the %s", async (_, ids) => {
      const { service, resolved } = readsOver(ids.map((id) => liveKey({ id, allowed: "mp_a" })));

      await expect(
        service.getLiveKeyProviderUse({ organizationId: ORG, modelProviderIds: ["mp_a"] }),
      ).resolves.toEqual({ usedModelProviderIds: ["mp_a"], everyKeyChecked: true });
      expect(resolved).toContain("vk_1");
    });
  });

  describe("when no rows are asked about", () => {
    it("reads no keys", async () => {
      const service = GatewayKeyChainReadService.create({
        virtualKeys: createApiFixture<VirtualKeyService>({}),
        dispatch: { dispatchChain: () => Promise.reject(new Error("not asked")) },
      });

      await expect(
        service.getLiveKeyProviderUse({ organizationId: ORG, modelProviderIds: [] }),
      ).resolves.toEqual({ usedModelProviderIds: [], everyKeyChecked: true });
    });
  });
});
