/**
 * @vitest-environment node
 * The sealing-keys header travels through the real internal routes to the sealed answers
 * (ADR-224 decision 7; modules/gateway/specs/gateway-internal-sealing.feature).
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { GatewayInternalStoreRepository } from "../../repositories/gateway-internal-store.repository.ts";
import {
  openSealedAnswer,
  sealedConfigPayload,
  sealedKey,
  testSealingKeyPair,
} from "../../services/__tests__/support/sealed-answer.ts";
import type { GatewayConfigMaterialiserService } from "../../services/gateway-config-materialisation.service.ts";
import { GatewayInternalSealingService } from "../../services/gateway-internal-sealing.service.ts";
import {
  mountGatewayInternalRest,
  signedGatewayRequest,
} from "./support/gateway-internal-rest.harness.ts";

const SEALING_KEYS_HEADER = "X-LangWatch-Gateway-Sealing-Keys";
const PROVIDER_ROW_ID = "mp_codex";
const REFRESHED = { access_token: "codex-access-token", account_id: "acct-1" };

const pair = testSealingKeyPair();
const keyId = GatewayInternalSealingService.create({
  publicKey: pair.publicKey,
  strict: false,
}).keyId;

function mounted({ strict = false }: { strict?: boolean } = {}) {
  const refreshCodexForGateway = vi.fn(async () => ({
    status: "refreshed" as const,
    accessToken: REFRESHED.access_token,
    accountId: REFRESHED.account_id,
  }));
  const materialise = vi.fn(async () => sealedConfigPayload);
  const app = mountGatewayInternalRest(
    {
      store: createApiFixture<GatewayInternalStoreRepository>({
        findVirtualKeyForConfig: async () => sealedKey,
      }),
      config: createApiFixture<GatewayConfigMaterialiserService>({
        versionToken: async () => "4.0123456789abcdef",
        materialise,
      }),
      modelProviders: { refreshCodexForGateway },
    },
    { sealing: { publicKey: pair.publicKey, strict } },
  );

  return { app, materialise, refreshCodexForGateway };
}

const configAsk = (headers: Record<string, string> = {}) =>
  signedGatewayRequest({
    method: "GET",
    path: `/api/internal/gateway/config/${sealedKey.id}`,
    headers,
  });

const codexAsk = (headers: Record<string, string> = {}) =>
  signedGatewayRequest({
    method: "POST",
    path: "/api/internal/gateway/codex/refresh",
    body: { provider_row_id: PROVIDER_ROW_ID },
    headers,
  });

/** A body that is only the sealed envelope; any other field fails the parse. */
const sealedOnly = z.object({ sealed: z.string() }).strict();

function opened({ body, boundTo }: { body: unknown; boundTo: string }) {
  const { sealed } = sealedOnly.parse(body);

  return openSealedAnswer({ ...pair, envelope: sealed, boundTo });
}

describe("the internal routes, mounted with a sealing public key", () => {
  describe("when a signed ask offers the control plane's key over HTTP", () => {
    /** @scenario "the internal routes carry the offered sealing key to the config and Codex refresh answers" */
    it("answers the config as a sealed envelope that opens for the virtual key", async () => {
      const { app } = mounted();

      const response = await app.request(configAsk({ [SEALING_KEYS_HEADER]: keyId }));

      expect(response.status).toBe(200);
      expect(opened({ body: await response.json(), boundTo: sealedKey.id })).toEqual({
        keyId,
        plaintext: sealedConfigPayload,
      });
    });

    /** @scenario "the internal routes carry the offered sealing key to the config and Codex refresh answers" */
    it("answers the Codex refresh as a sealed envelope that opens for the provider row", async () => {
      const { app } = mounted();

      const response = await app.request(codexAsk({ [SEALING_KEYS_HEADER]: keyId }));

      expect(response.status).toBe(200);
      expect(opened({ body: await response.json(), boundTo: PROVIDER_ROW_ID })).toEqual({
        keyId,
        plaintext: REFRESHED,
      });
    });
  });

  describe("when strict is on and an ask offers no key", () => {
    /** @scenario "the internal routes carry the offered sealing key to the config and Codex refresh answers" */
    it("refuses the config and the Codex refresh with 403 sealing_required, reading nothing", async () => {
      const { app, materialise, refreshCodexForGateway } = mounted({ strict: true });

      const config = await app.request(configAsk());
      const codex = await app.request(codexAsk());

      expect([config.status, codex.status]).toEqual([403, 403]);
      expect(await config.json()).toMatchObject({ error: { code: "sealing_required" } });
      expect(await codex.json()).toMatchObject({ error: { code: "sealing_required" } });
      expect(materialise).not.toHaveBeenCalled();
      expect(refreshCodexForGateway).not.toHaveBeenCalled();
    });
  });
});
