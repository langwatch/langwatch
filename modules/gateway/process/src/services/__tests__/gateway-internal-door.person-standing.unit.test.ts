/**
 * Resolve-key holds a virtual key to the standing of the person it descends from (ADR-210),
 * refusing it as the reversible `virtual_key_disabled`. The real protocol, JWT and virtual key
 * services over memory twins; authz and api-key are peers. Spec: virtual-key-lineage.feature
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

  /** A key stored before lineage was recorded: a principal and no lineage columns. */
  const seedKeyFromBeforeLineage = async ({ principalUserId }: { principalUserId: string }) => {
    const crypto = VirtualKeyCryptoService.create({ pepper: TEST_VIRTUAL_KEY_PEPPER });
    const secret = crypto.mintSecret();
    await repositories.virtualKeys.create({
      id: VirtualKeyCryptoService.mintUlid(),
      organizationId: ORG,
      name: "from before lineage",
      hashedSecret: crypto.hashSecret(secret),
      displayPrefix: crypto.parseSecret(secret).displayPrefix,
      config: {},
      createdById: principalUserId,
      principalUserId,
      scopes: SCOPES,
    });
    return secret;
  };

  return { virtualKeys, resolve, outOfStanding, seedKeyFromBeforeLineage, jwt };
}

describe("resolve-key and the person a virtual key descends from", () => {
  describe("when the key's person is out of standing", () => {
    /** @scenario A virtual key stops when the person it descends from loses standing */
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

  describe("when the key has no principal and its lineage person is out of standing", () => {
    /** @scenario A virtual key stops when the person it descends from loses standing */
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

  describe("when the key's person is in standing", () => {
    /** @scenario A virtual key stops when the person it descends from loses standing */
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

  describe("when a key written before lineage has a principal out of standing", () => {
    /** @scenario A virtual key written before lineage answers to its principal */
    it("refuses it as disabled", async () => {
      const { resolve, outOfStanding, seedKeyFromBeforeLineage } = door();
      const secret = await seedKeyFromBeforeLineage({ principalUserId: "bob" });
      outOfStanding(ORG, "bob");

      const answered = await resolve(secret);

      expect(answered.status).toBe(403);
      expect(answered.body).toMatchObject({ error: { code: "virtual_key_disabled" } });
    });
  });

  describe("when the key has no lineage and no principal", () => {
    /** @scenario A virtual key with no person keeps resolving */
    it("signs its token whoever is out of standing", async () => {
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
