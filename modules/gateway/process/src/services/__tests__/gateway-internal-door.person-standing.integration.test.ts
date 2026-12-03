/**
 * Wiring: resolve-key asks authz about the person a virtual key answers to (ADR-210) and refuses
 * it as `virtual_key_disabled` on a "no". Real protocol, JWT and virtual key services over memory
 * twins; authz is a double keyed by organisation and person (real in apps/api credential-standing).
 */
import { describe, expect, it } from "vitest";

import {
  apiKeyPeer,
  credentialStanding,
  memoryVirtualKeyService,
  membershipOf,
  oneProjectDirectory,
  standingPeer,
  TEST_VIRTUAL_KEY_PEPPER,
} from "../../__tests__/support/credential-standing.fixture.ts";
import { VirtualKeyCryptoService } from "../../features/virtual-key/services/virtual-key-crypto.service.ts";
import { composeGatewayInternalProtocol } from "../../transport/__tests__/support/gateway-internal-rest.harness.ts";
import { GatewayInternalDoorService } from "../gateway-internal-door.service.ts";
import { GatewayJwtService } from "../gateway-jwt.service.ts";

const ORG = "org-1";
const OTHER_ORG = "org-2";
const SCOPES = [{ scopeType: "PROJECT" as const, scopeId: "project-1" }];

function door() {
  const state = credentialStanding();
  const standing = standingPeer({ state });
  const projects = oneProjectDirectory({ projectId: "project-1" });
  const { virtualKeys, repositories } = memoryVirtualKeyService({
    projects,
    standing,
    apiKeys: apiKeyPeer({ keys: [] }),
  });
  const jwt = GatewayJwtService.create({ secret: "test-gateway-jwt-secret" });
  const service = GatewayInternalDoorService.create({
    protocol: composeGatewayInternalProtocol({ virtualKeys, projects, standing, jwt }),
  });
  const resolve = (secret: string) =>
    service.answerResolveKey({ raw: JSON.stringify({ key_presented: secret }), node: undefined });
  const outOfStanding = (organizationId: string, userId: string) =>
    state.outOfStanding.add(membershipOf({ organizationId, userId }));

  /** A stored key with the principal and lineage person given; no lineage for a key from before. */
  const seedKey = async ({
    principalUserId,
    lineageUserId = null,
  }: {
    principalUserId: string;
    lineageUserId?: string | null;
  }) => {
    const crypto = VirtualKeyCryptoService.create({ pepper: TEST_VIRTUAL_KEY_PEPPER });
    const secret = crypto.mintSecret();
    await repositories.virtualKeys.create({
      id: VirtualKeyCryptoService.mintUlid(),
      organizationId: ORG,
      name: "stored key",
      hashedSecret: crypto.hashSecret(secret),
      displayPrefix: crypto.parseSecret(secret).displayPrefix,
      config: {},
      createdById: principalUserId,
      principalUserId,
      lineageUserId,
      scopes: SCOPES,
    });
    return secret;
  };

  return { virtualKeys, resolve, outOfStanding, seedKey, jwt };
}

describe("resolve-key asking authz about the person a virtual key answers to", () => {
  describe("when authz answers the key's principal out of standing in its organisation", () => {
    it("refuses it as disabled and signs no token", async () => {
      const { virtualKeys, resolve, outOfStanding } = door();
      const { secret } = await virtualKeys.create({
        organizationId: ORG,
        name: "alice's key for bob",
        scopes: SCOPES,
        principalUserId: "bob",
        actorUserId: "alice",
        requestedBy: { apiKeyId: null, userId: "alice" },
      });
      outOfStanding(ORG, "bob");

      const answered = await resolve(secret);

      expect(answered.status).toBe(403);
      expect(answered.body).toMatchObject({ error: { code: "virtual_key_disabled" } });
      expect(answered.body).not.toHaveProperty("jwt");
    });
  });

  describe("when the key has no principal and authz answers its lineage person out of standing", () => {
    it("refuses it as disabled from the lineage alone", async () => {
      const { virtualKeys, resolve, outOfStanding } = door();
      const { secret } = await virtualKeys.create({
        organizationId: ORG,
        name: "alice's key",
        scopes: SCOPES,
        actorUserId: "alice",
        requestedBy: { apiKeyId: null, userId: "alice" },
      });
      outOfStanding(ORG, "alice");

      const answered = await resolve(secret);

      expect(answered.status).toBe(403);
      expect(answered.body).toMatchObject({ error: { code: "virtual_key_disabled" } });
    });
  });

  describe("when authz answers the key's person out of standing only in another organisation", () => {
    it("signs its token", async () => {
      const { virtualKeys, resolve, outOfStanding, jwt } = door();
      const { virtualKey, secret } = await virtualKeys.create({
        organizationId: ORG,
        name: "alice's key",
        scopes: SCOPES,
        actorUserId: "alice",
        requestedBy: { apiKeyId: null, userId: "alice" },
      });
      outOfStanding(OTHER_ORG, "alice");

      const answered = await resolve(secret);

      expect(answered.status).toBe(200);
      const signed = (answered.body as { jwt: string }).jwt;
      expect(jwt.verify(signed)).toMatchObject({ vk_id: virtualKey.id, org_id: ORG });
    });
  });

  describe("when the key's lineage names another person than its principal", () => {
    describe("and authz answers the lineage person out of standing", () => {
      it("refuses it as disabled though its principal stands", async () => {
        const { resolve, outOfStanding, seedKey } = door();
        const secret = await seedKey({ principalUserId: "bob", lineageUserId: "alice" });
        outOfStanding(ORG, "alice");

        const answered = await resolve(secret);

        expect(answered.status).toBe(403);
        expect(answered.body).toMatchObject({ error: { code: "virtual_key_disabled" } });
      });
    });

    describe("and authz answers only the principal out of standing", () => {
      it("signs its token for the principal, the lineage person deciding", async () => {
        const { resolve, outOfStanding, seedKey, jwt } = door();
        const secret = await seedKey({ principalUserId: "bob", lineageUserId: "alice" });
        outOfStanding(ORG, "bob");

        const answered = await resolve(secret);

        expect(answered.status).toBe(200);
        const signed = (answered.body as { jwt: string }).jwt;
        expect(jwt.verify(signed)).toMatchObject({ principal_id: "bob", org_id: ORG });
      });
    });
  });

  describe("when a key written before lineage has a principal authz answers out of standing", () => {
    it("refuses it as disabled", async () => {
      const { resolve, outOfStanding, seedKey } = door();
      const secret = await seedKey({ principalUserId: "bob" });
      outOfStanding(ORG, "bob");

      const answered = await resolve(secret);

      expect(answered.status).toBe(403);
      expect(answered.body).toMatchObject({ error: { code: "virtual_key_disabled" } });
    });
  });

  describe("when the key has no lineage and no principal", () => {
    it("signs its token whoever authz answers out of standing", async () => {
      const { virtualKeys, resolve, outOfStanding } = door();
      const { secret } = await virtualKeys.create({
        organizationId: ORG,
        name: "Langy",
        scopes: SCOPES,
        actorUserId: "alice",
        purpose: "LANGY",
      });
      outOfStanding(ORG, "alice");

      const answered = await resolve(secret);

      expect(answered.status).toBe(200);
      expect(answered.body).toHaveProperty("jwt");
    });
  });
});
