import {
  ModelProviderInvalidError,
  ProviderKeyInvalidError,
  type ModelProviderCredentialVerdict,
} from "@langwatch/model-provider-contract";
import { LANGY_VK_SECRET_NAME, type SecretApi } from "@langwatch/secret-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryModelProviderCodexGatewayPingChannel } from "../../../../channels/memory/memory.model-provider-codex-gateway-ping.channel.ts";
import { MemoryModelProviderConnectionPingChannel } from "../../../../channels/memory/memory.model-provider-connection-ping.channel.ts";
import type { ModelProviderPingReply } from "../../../../channels/model-provider-connection-ping.channel.ts";
import { ModelProviderConnectionPingService } from "../model-provider-connection-ping.service.ts";

const VERIFIED: ModelProviderCredentialVerdict = { outcome: "verified", valid: true };
const ROW = { id: "provider_1", provider: "openai", customModels: [] };

function failed(overrides: Partial<Extract<ModelProviderPingReply, { outcome: "failed" }>>) {
  return {
    outcome: "failed" as const,
    status: undefined,
    message: "",
    responseBody: "",
    thrownAs: "APICallError",
    ...overrides,
  };
}

function setup(
  reply?: ModelProviderPingReply,
  storedSecrets: Record<string, string> = { [LANGY_VK_SECRET_NAME]: "vk-langy" },
  prepareError?: Error,
) {
  const channel = MemoryModelProviderConnectionPingChannel.create(reply);
  const codexChannel = MemoryModelProviderCodexGatewayPingChannel.create(reply);
  const secrets = createApiFixture<SecretApi>({ getValues: async () => storedSecrets });
  const prepared: { id: string; model: string; projectId: string }[] = [];
  const execution = {
    prepareRow: async (input: { id: string; model: string; projectId: string }) => {
      prepared.push(input);
      if (prepareError) throw prepareError;
      return { api_key: "sk-stored" };
    },
  };
  return {
    channel,
    codexChannel,
    prepared,
    pings: ModelProviderConnectionPingService.create({
      channel,
      codexChannel,
      secrets,
      execution,
    }),
  };
}

describe("ModelProviderConnectionPingService", () => {
  describe("given a row its call cannot be prepared for", () => {
    /** @scenario "A Vertex AI provider without a saved service account is refused unless the deployment opts in" */
    /** @scenario "Test Connection on a Vertex AI provider without a saved service account asks for a key" */
    it("reports the configuration refusal by name, never as unreachable", async () => {
      const message =
        "This Vertex AI provider has no service account key: save a service account key on the provider in Settings > Model Providers.";
      const refusal = new ModelProviderInvalidError(message, "service_account_key_missing");
      const { pings, channel } = setup(undefined, undefined, refusal);

      const verdict = await pings.verify({
        row: ROW,
        projectId: "project_1",
        credential: VERIFIED,
      });

      expect(verdict).toEqual({
        outcome: "refused",
        valid: false,
        domainError: refusal.serialize(),
      });
      expect(verdict).toMatchObject({
        domainError: { meta: { reason: "service_account_key_missing" } },
      });
      expect(channel.sent).toHaveLength(0);
    });
  });

  describe("given a chat provider whose credential probe was happy", () => {
    describe("when the generation succeeds", () => {
      /** @scenario "A chat provider is proven by a generation, not by a listing" */
      it("reports it verified, having pinged the row the reader asked about", async () => {
        const { pings, channel, prepared } = setup();

        const verdict = await pings.verify({
          row: ROW,
          projectId: "project_1",
          credential: VERIFIED,
        });

        expect(verdict).toEqual(VERIFIED);
        expect(prepared[0]?.id).toBe("provider_1");
        expect(channel.sent).toHaveLength(1);
        expect(channel.sent[0]).toMatchObject({
          providerKey: "openai",
          parameters: { api_key: "sk-stored" },
        });
        expect(channel.sent[0]?.model).toMatch(/^openai\//);
      });
    });

    it.each([
      [
        "out of credit",
        failed({ status: 429, responseBody: "insufficient_quota" }),
        "provider_out_of_credit",
      ],
      [
        "over its usage limit",
        failed({ status: 429, responseBody: '{"type":"usage_limit_reached"}' }),
        "provider_usage_limit_reached",
      ],
      [
        "refused the key",
        failed({ status: 401, responseBody: "Incorrect API key sk-secret-key" }),
        "provider_key_invalid",
      ],
      [
        "refused for a reason we cannot place",
        failed({ status: 400, responseBody: "bad request" }),
        "provider_refused",
      ],
    ])("when the account is %s, reports it by class", async (_label, reply, code) => {
      const { pings } = setup(reply);

      const verdict = await pings.verify({
        row: ROW,
        projectId: "project_1",
        credential: VERIFIED,
      });

      expect(verdict).toMatchObject({ outcome: "refused", valid: false, domainError: { code } });
      expect(JSON.stringify(verdict)).not.toContain("sk-secret-key");
    });

    /** @scenario "A generation that never reached the provider is not read as a refusal" */
    it("reports a generation that got no answer as unreachable", async () => {
      const { pings } = setup(failed({ thrownAs: "TypeError", message: "fetch failed" }));

      await expect(
        pings.verify({ row: ROW, projectId: "project_1", credential: VERIFIED }),
      ).resolves.toMatchObject({ domainError: { code: "provider_unreachable" } });
    });
  });

  describe("given a verdict no generation should follow", () => {
    /** @scenario "A refused credential is not asked twice" */
    it("stops at a refused credential rather than paying for a generation", async () => {
      const { pings, channel } = setup();
      const refused: ModelProviderCredentialVerdict = {
        outcome: "refused",
        valid: false,
        domainError: new ProviderKeyInvalidError({ provider: "openai" }).serialize(),
      };

      await expect(
        pings.verify({ row: ROW, projectId: "project_1", credential: refused }),
      ).resolves.toBe(refused);
      expect(channel.sent).toEqual([]);
    });

    /** @scenario "A row whose credential could not be read is not pinged" */
    it("does not ping a row whose credential could not be read", async () => {
      const { pings, channel } = setup();
      const unchecked: ModelProviderCredentialVerdict = {
        outcome: "unchecked",
        valid: true,
        reason: "no_credential",
      };

      await expect(
        pings.verify({ row: ROW, projectId: "project_1", credential: unchecked }),
      ).resolves.toBe(unchecked);
      expect(channel.sent).toEqual([]);
    });

    it("keeps the credential's verdict when the test names no project", async () => {
      const { pings, channel } = setup();

      await expect(
        pings.verify({ row: ROW, projectId: undefined, credential: VERIFIED }),
      ).resolves.toBe(VERIFIED);
      expect(channel.sent).toEqual([]);
    });
  });

  describe("given the Codex provider, which has no listing endpoint", () => {
    const CODEX_ROW = { ...ROW, provider: "openai_codex" };

    describe("when the connection is tested", () => {
      /** @scenario "A subscription-billed provider with no listing endpoint is testable" */
      it("pings it through the AI gateway, the way Langy reaches it", async () => {
        const { pings, channel, codexChannel } = setup();

        const verdict = await pings.verify({
          row: CODEX_ROW,
          projectId: "project_1",
          credential: VERIFIED,
        });

        expect(verdict).toEqual(VERIFIED);
        expect(codexChannel.sent).toEqual([
          { model: expect.stringMatching(/^openai_codex\//), virtualKey: "vk-langy" },
        ]);
        expect(channel.sent).toEqual([]);
      });
    });

    describe("when the project holds no gateway virtual key yet", () => {
      it("refuses it as unreachable without sending anything", async () => {
        const { pings, codexChannel } = setup(undefined, {});

        const verdict = await pings.verify({
          row: CODEX_ROW,
          projectId: "project_1",
          credential: VERIFIED,
        });

        expect(verdict).toMatchObject({
          outcome: "refused",
          domainError: { code: "provider_unreachable" },
        });
        expect(codexChannel.sent).toEqual([]);
      });
    });

    describe("when the gateway says the OpenAI session expired", () => {
      it("refuses it as a sign-in that ran out, never as an invalid API key", async () => {
        const { pings } = setup(
          failed({
            status: 401,
            responseBody: '{"error":{"type":"codex_session_expired"}}',
          }),
        );

        const verdict = await pings.verify({
          row: CODEX_ROW,
          projectId: "project_1",
          credential: VERIFIED,
        });

        expect(verdict).toMatchObject({
          outcome: "refused",
          domainError: { code: "codex_auth_failed", meta: { kind: "refresh_rejected" } },
        });
      });
    });

    describe("when the plan is over its usage limit", () => {
      it("refuses it as the plan's usage limit", async () => {
        const { pings } = setup(
          failed({ status: 429, responseBody: '{"type":"usage_limit_reached"}' }),
        );

        const verdict = await pings.verify({
          row: CODEX_ROW,
          projectId: "project_1",
          credential: VERIFIED,
        });

        expect(verdict).toMatchObject({
          outcome: "refused",
          domainError: { code: "provider_usage_limit_reached" },
        });
      });
    });
  });
});
