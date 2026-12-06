/**
 * The internal door seals the config and Codex refresh answers to the key the gateway offers
 * (ADR-224 decision 7; modules/gateway/specs/gateway-internal-sealing.feature).
 */
import type { GatewayInternalProtocol, VirtualKeyWithScopes } from "@langwatch/gateway-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import { GatewayInternalDoorService } from "../gateway-internal-door.service.ts";
import { GatewayInternalSealingService } from "../gateway-internal-sealing.service.ts";
import { openSealedAnswer, testSealingKeyPair } from "./support/sealed-answer.ts";

const VK_ID = "vk-sealed";
const ETAG = "4.0123456789abcdef";
const PLAIN_CONFIG = {
  providers: [{ id: "mp_1", type: "openai", credentials: { api_key: "sk-test-provider" } }],
  project_otlp_token: "lw-trace-token",
  budgets: [],
};

const AT = Temporal.Instant.from("2026-12-01T00:00:00.000Z");
const sealedKey: VirtualKeyWithScopes = {
  id: VK_ID,
  organizationId: "org-1",
  name: "sealed key",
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
  traceProjectId: null,
  config: {},
  revision: 4n,
  previousHashedSecret: null,
  previousSecretValidUntil: null,
  revokedAt: null,
  revokedById: null,
  createdAt: AT,
  updatedAt: AT,
  createdById: "user-1",
  lastUsedAt: null,
  routingPolicyId: null,
  routingMode: "FALLBACK_ALL",
  scopes: [{ scopeType: "PROJECT", scopeId: "project-1" }],
  principalUser: null,
  routingPolicy: null,
};

const pair = testSealingKeyPair();
const other = testSealingKeyPair();

function doorWith({
  strict = false,
  publicKey = pair.publicKey,
  refreshCodex = vi.fn(async () => ({
    status: "refreshed" as const,
    accessToken: "codex-access-token",
    accountId: "acct-1",
  })),
}: {
  strict?: boolean;
  publicKey?: string | undefined;
  refreshCodex?: GatewayInternalProtocol["refreshCodex"];
} = {}) {
  const materialiseConfig = vi.fn(async () => PLAIN_CONFIG);
  const sealing = GatewayInternalSealingService.create({ publicKey, strict });
  const door = GatewayInternalDoorService.create({
    protocol: createApiFixture<GatewayInternalProtocol>({
      findVirtualKeyForConfig: async () => sealedKey,
      configVersionToken: async () => ETAG,
      materialiseConfig,
      refreshCodex,
    }),
    sealing,
  });

  return { door, sealing, materialiseConfig, refreshCodex };
}

describe("the internal door's config answer", () => {
  describe("when the gateway offers the control plane's sealing key", () => {
    /** @scenario "the config answer is sealed to the key the gateway offers" */
    it("answers only a sealed envelope that opens to the plain config for that key id", async () => {
      const { door, sealing } = doorWith();

      const answered = await door.answerConfig({
        vkId: VK_ID,
        ifNoneMatch: undefined,
        sealingKeys: `other-kid, ${sealing.keyId}`,
      });

      expect(answered.status).toBe(200);
      const body = answered.body as Record<string, unknown>;
      expect(Object.keys(body)).toEqual(["sealed"]);
      expect(JSON.stringify(body)).not.toContain("sk-test-provider");
      const opened = openSealedAnswer({
        ...pair,
        envelope: String(body.sealed),
        boundTo: VK_ID,
      });
      expect(opened).toEqual({ keyId: sealing.keyId, plaintext: PLAIN_CONFIG });
      expect(() =>
        openSealedAnswer({ ...pair, envelope: String(body.sealed), boundTo: "vk-other" }),
      ).toThrow("Unsupported state or unable to authenticate data");
    });
  });

  describe("when the gateway offers no matching key and strict is off", () => {
    /** @scenario "a config ask that offers no matching key gets the plain answer while strict is off" */
    it("answers the plain config", async () => {
      const { door } = doorWith({ publicKey: other.publicKey });

      for (const sealingKeys of [undefined, "kid-the-app-does-not-hold"]) {
        const answered = await door.answerConfig({
          vkId: VK_ID,
          ifNoneMatch: undefined,
          sealingKeys,
        });

        expect(answered).toMatchObject({ status: 200, body: PLAIN_CONFIG });
      }
    });
  });

  describe("when the gateway offers no matching key and strict is on", () => {
    /** @scenario "a strict control plane refuses a config ask that offers no matching key" */
    it("refuses it as sealing_required without materialising the config", async () => {
      const { door, materialiseConfig } = doorWith({ strict: true });

      const answered = await door.answerConfig({
        vkId: VK_ID,
        ifNoneMatch: undefined,
        sealingKeys: "kid-the-app-does-not-hold",
      });

      expect(answered).toMatchObject({
        status: 403,
        body: { error: { code: "sealing_required" } },
      });
      expect(materialiseConfig).not.toHaveBeenCalled();
    });
  });

  describe("when the gateway revalidates a sealed answer", () => {
    /** @scenario "sealing leaves the ETag and the not-modified answer unchanged" */
    it("answers 304 with the same ETag", async () => {
      const { door, sealing } = doorWith();
      const sealed = await door.answerConfig({
        vkId: VK_ID,
        ifNoneMatch: undefined,
        sealingKeys: sealing.keyId,
      });

      const revalidated = await door.answerConfig({
        vkId: VK_ID,
        ifNoneMatch: ETAG,
        sealingKeys: sealing.keyId,
      });

      expect(sealed.headers).toMatchObject({ ETag: ETAG });
      expect(revalidated).toMatchObject({ status: 304, headers: { ETag: ETAG } });
    });
  });
});

describe("the internal door's Codex refresh answer", () => {
  const RAW = JSON.stringify({ provider_row_id: "mp_codex" });

  describe("when the gateway offers the control plane's sealing key", () => {
    /** @scenario "the Codex refresh answer is sealed to the key the gateway offers" */
    it("answers only a sealed envelope bound to the provider row id", async () => {
      const { door, sealing } = doorWith();

      const answered = await door.answerCodexRefresh({ raw: RAW, sealingKeys: sealing.keyId });

      expect(answered.status).toBe(200);
      const body = answered.body as Record<string, unknown>;
      expect(Object.keys(body)).toEqual(["sealed"]);
      expect(
        openSealedAnswer({ ...pair, envelope: String(body.sealed), boundTo: "mp_codex" }).plaintext,
      ).toEqual({ access_token: "codex-access-token", account_id: "acct-1" });
    });
  });

  describe("when the gateway offers no key and strict is off", () => {
    /** @scenario "a Codex refresh ask that offers no matching key gets the plain answer while strict is off" */
    it("answers the plain access token and account id", async () => {
      const { door } = doorWith();

      expect(await door.answerCodexRefresh({ raw: RAW, sealingKeys: undefined })).toEqual({
        status: 200,
        body: { access_token: "codex-access-token", account_id: "acct-1" },
      });
    });
  });

  describe("when the gateway offers no matching key and strict is on", () => {
    /** @scenario "a strict control plane refuses a Codex refresh ask that offers no matching key" */
    it("refuses it as sealing_required and refreshes nothing", async () => {
      const { door, refreshCodex } = doorWith({ strict: true });

      const answered = await door.answerCodexRefresh({ raw: RAW, sealingKeys: undefined });

      expect(answered).toMatchObject({
        status: 403,
        body: { error: { code: "sealing_required" } },
      });
      expect(refreshCodex).not.toHaveBeenCalled();
    });
  });
});

describe("GatewayInternalSealingService", () => {
  /** @scenario "a strict control plane needs a sealing key" */
  it("refuses strict without a sealing public key, naming the variable", () => {
    expect(() =>
      GatewayInternalSealingService.create({ publicKey: undefined, strict: true }),
    ).toThrow(/LW_GATEWAY_CONFIG_SEALING_PUBLIC_KEY/);
  });

  it("refuses a public key that is not 32 bytes of base64, naming the variable", () => {
    expect(() =>
      GatewayInternalSealingService.create({ publicKey: "not-a-key", strict: false }),
    ).toThrow(/LW_GATEWAY_CONFIG_SEALING_PUBLIC_KEY/);
  });
});

describe("GatewayInternalSealingService key checks", () => {
  it("refuses a low-order public key that cannot complete an agreement, naming the variable", () => {
    expect(() =>
      GatewayInternalSealingService.create({
        publicKey: Buffer.alloc(32).toString("base64"),
        strict: false,
      }),
    ).toThrow(/LW_GATEWAY_CONFIG_SEALING_PUBLIC_KEY/);
  });
});
