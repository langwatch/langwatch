/**
 * Resolve-key holds a virtual key to the standing of the person it descends from (ADR-210),
 * refusing it as the reversible `virtual_key_disabled`.
 * Spec: modules/gateway/specs/virtual-key-lineage.feature
 */
import type {
  GatewayInternalProtocol,
  GatewayPresentedVirtualKey,
} from "@langwatch/gateway-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import { VirtualKeyCryptoService } from "../../features/virtual-key/services/virtual-key-crypto.service.ts";
import { GatewayInternalDoorService } from "../gateway-internal-door.service.ts";
import { GatewayInternalSealingService } from "../gateway-internal-sealing.service.ts";

const AT = Temporal.Instant.from("2026-09-01T00:00:00.000Z");

const key: GatewayPresentedVirtualKey = {
  id: "vk-1",
  organizationId: "org-1",
  name: "key",
  description: null,
  status: "ACTIVE",
  purpose: "USER",
  externalId: null,
  metadata: {},
  disabledAt: null,
  disabledReason: null,
  expiresAt: null,
  hashedSecret: "hashed",
  displayPrefix: "vk-lw-",
  principalUserId: null,
  lineageUserId: null,
  lineageApiKeyId: null,
  traceProjectId: null,
  config: {},
  revision: 2n,
  previousHashedSecret: null,
  previousSecretValidUntil: null,
  presentedPreviousSecret: false,
  revokedAt: null,
  revokedById: null,
  createdAt: AT,
  updatedAt: AT,
  createdById: "user-1",
  lastUsedAt: null,
  routingPolicyId: null,
  routingMode: "NONE",
  scopes: [{ scopeType: "PROJECT", scopeId: "project-1" }],
  principalUser: null,
  routingPolicy: null,
};

function door({
  presented,
  outOfStanding = [],
}: {
  presented: GatewayPresentedVirtualKey;
  outOfStanding?: string[];
}) {
  const signJwt = vi.fn(() => ({ jwt: "signed.jwt", expiresAt: 1 }));
  const getPersonStanding = vi.fn<GatewayInternalProtocol["getPersonStanding"]>(
    async ({ userId }) => !outOfStanding.includes(userId),
  );
  const service = GatewayInternalDoorService.create({
    sealing: GatewayInternalSealingService.create({ publicKey: undefined, strict: false }),
    protocol: createApiFixture<GatewayInternalProtocol>({
      findVirtualKeyBySecret: async () => presented,
      getPersonStanding,
      signJwt,
      touchVirtualKeyUsage: async () => undefined,
    }),
  });
  const resolve = () =>
    service.answerResolveKey({
      raw: JSON.stringify({ key_presented: VirtualKeyCryptoService.mintSecret() }),
      node: undefined,
    });

  return { resolve, signJwt, getPersonStanding };
}

describe("resolve-key and the person a virtual key descends from", () => {
  describe("when the key's person is out of standing", () => {
    /** @scenario A virtual key stops when the person it descends from loses standing */
    it("refuses it as disabled and signs no token", async () => {
      const { resolve, signJwt, getPersonStanding } = door({
        presented: { ...key, lineageUserId: "alice", principalUserId: "bob" },
        outOfStanding: ["alice"],
      });

      const answered = await resolve();

      expect(answered.status).toBe(403);
      expect(answered.body).toMatchObject({ error: { code: "virtual_key_disabled" } });
      expect(signJwt).not.toHaveBeenCalled();
      expect(getPersonStanding).toHaveBeenCalledWith({ organizationId: "org-1", userId: "alice" });
    });
  });

  describe("when the key's person is in standing", () => {
    /** @scenario A virtual key stops when the person it descends from loses standing */
    it("signs its token", async () => {
      const { resolve, signJwt } = door({ presented: { ...key, lineageUserId: "alice" } });

      const answered = await resolve();

      expect(answered.status).toBe(200);
      expect(signJwt).toHaveBeenCalled();
    });
  });

  describe("when a key written before lineage has a principal out of standing", () => {
    /** @scenario A virtual key written before lineage answers to its principal */
    it("refuses it as disabled", async () => {
      const { resolve, getPersonStanding } = door({
        presented: { ...key, principalUserId: "bob" },
        outOfStanding: ["bob"],
      });

      const answered = await resolve();

      expect(answered.status).toBe(403);
      expect(answered.body).toMatchObject({ error: { code: "virtual_key_disabled" } });
      expect(getPersonStanding).toHaveBeenCalledWith({ organizationId: "org-1", userId: "bob" });
    });
  });

  describe("when the key has no lineage and no principal", () => {
    /** @scenario A virtual key with no person keeps resolving */
    it("signs its token without asking anyone's standing", async () => {
      const { resolve, signJwt, getPersonStanding } = door({ presented: key });

      const answered = await resolve();

      expect(answered.status).toBe(200);
      expect(signJwt).toHaveBeenCalled();
      expect(getPersonStanding).not.toHaveBeenCalled();
    });
  });
});
