/**
 * @vitest-environment node
 * `/api/model-providers/organization`: the organization's own provider rows behind any key.
 * @see specs/features/platform-evaluator-and-model-provider-tools.feature
 */
import {
  bindMiddlewareContext,
  canonicalErrorResponse,
  createRestRuntime,
} from "@langwatch/api/rest";
import {
  MASKED_KEY_PLACEHOLDER,
  ModelProviderAmbiguousError,
  type ModelProviderApi,
  type ModelProviderSummary,
} from "@langwatch/model-provider-contract";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { describe, expect, it, vi } from "vitest";

import { modelDefaultsRestCredential } from "../model-defaults.rest.ts";
import { modelProviderKeyCaller, modelProviderRest } from "../model-provider.rest.ts";
import { mountableModelProviderApp } from "./model-provider.harness.ts";

const ORGANIZATION_ID = "organization-1";

function row(
  overrides: Partial<ModelProviderSummary> & Pick<ModelProviderSummary, "id" | "provider">,
): ModelProviderSummary {
  return {
    organizationId: ORGANIZATION_ID,
    name: overrides.provider,
    enabled: true,
    routingHandle: null,
    scopes: [{ scopeType: "ORGANIZATION", scopeId: ORGANIZATION_ID }],
    customKeys: null,
    customModels: [],
    customEmbeddingsModels: [],
    extraHeaders: [],
    rateLimitRpm: null,
    rateLimitTpm: null,
    rateLimitRpd: null,
    fallbackPriorityGlobal: null,
    providerConfig: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    isSystem: false,
    embeddingsUnsupported: false,
    ...overrides,
  };
}

const KEY_CALLER = { apiKeyId: "key_agent", userId: "user-1" };

function mount(modelProviders: Partial<ModelProviderApi>) {
  const { app } = mountableModelProviderApp({ modelProviders });
  const authenticate = vi.fn(() => ({
    actor: { type: "user" as const, id: "user-1" },
    scope: { tier: "organization" as const, id: ORGANIZATION_ID },
  }));
  const hono = createRestRuntime({
    audit: { record: async () => {} },
    authorization: restTestAuthorization(),
    identity: {
      authenticate: () => {
        throw new Error("the organization routes never ask the project door");
      },
    },
    doors: { api_key: { authenticate } },
  }).mount(modelProviderRest.router(), {
    app: () => app,
    onError: canonicalErrorResponse,
    middlewareContext: [
      bindMiddlewareContext(modelProviderKeyCaller, () => KEY_CALLER),
      bindMiddlewareContext(modelDefaultsRestCredential, () => null),
    ],
  });

  const send = (method: string, path: string, body?: unknown) =>
    hono.fetch(
      new Request(`http://api.test${path}`, {
        method,
        headers: { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );

  return { send, authenticate };
}

describe("the organization model-providers routes", () => {
  describe("when a key lists the organization's providers", () => {
    /** @scenario An API key lists its organization's own model providers */
    it("answers only the organization-level rows, credentials masked", async () => {
      const { send, authenticate } = mount({
        listForOrganization: async () => [
          row({
            id: "mp_bedrock",
            provider: "bedrock",
            name: "Bedrock",
            customKeys: {
              AWS_ACCESS_KEY_ID: MASKED_KEY_PLACEHOLDER,
              AWS_REGION_NAME: "us-east-1",
            },
          }),
          row({
            id: "mp_project_openai",
            provider: "openai",
            scopes: [{ scopeType: "PROJECT", scopeId: "project-1" }],
          }),
          row({ id: "system_anthropic", provider: "anthropic", isSystem: true }),
        ],
      });

      const response = await send("GET", "/api/model-providers/organization");

      expect(response.status).toBe(200);
      const body = (await response.json()) as { providers: Record<string, unknown>[] };
      expect(body.providers).toHaveLength(1);
      expect(body.providers[0]).toMatchObject({
        id: "mp_bedrock",
        name: "Bedrock",
        provider: "bedrock",
        customKeys: { AWS_ACCESS_KEY_ID: MASKED_KEY_PLACEHOLDER, AWS_REGION_NAME: "us-east-1" },
      });
      expect(authenticate).toHaveBeenCalledWith(
        expect.objectContaining({ permission: "organization:view", reach: "organization" }),
      );
    });
  });

  describe("when a key lists rows that were saved before", () => {
    /** @scenario Provider lists say when each stored row was last saved */
    it("says when each organization row was last saved", async () => {
      const { send } = mount({
        listForOrganization: async () => [
          row({
            id: "mp_bedrock",
            provider: "bedrock",
            updatedAt: new Date("2026-12-04T17:18:09.123Z"),
          }),
        ],
      });

      const response = await send("GET", "/api/model-providers/organization");

      const body = (await response.json()) as { providers: Record<string, unknown>[] };
      expect(body.providers[0]?.updatedAt).toBe("2026-12-04T17:18:09.123Z");
    });
  });

  describe("when a key writes an organization-level provider", () => {
    /** @scenario An API key saves an organization-level provider's credentials */
    it("upserts it at the key's organization, named by the key it came in on", async () => {
      const upsert = vi.fn(async (_input: unknown) => ({
        ...row({ id: "mp_bedrock", provider: "bedrock" }),
        customKeys: { AWS_ACCESS_KEY_ID: MASKED_KEY_PLACEHOLDER },
      }));
      const { send, authenticate } = mount({ upsertUnattributed: upsert as never });

      const response = await send("PUT", "/api/model-providers/organization/bedrock", {
        enabled: true,
        customKeys: { AWS_ACCESS_KEY_ID: "AKIANEW", AWS_REGION_NAME: "eu-central-1" },
      });

      expect(response.status).toBe(200);
      expect(upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          organizationId: ORGANIZATION_ID,
          provider: "bedrock",
          enabled: true,
          customKeys: { AWS_ACCESS_KEY_ID: "AKIANEW", AWS_REGION_NAME: "eu-central-1" },
          requestedBy: KEY_CALLER,
        }),
      );
      expect(upsert.mock.calls[0]?.[0]).not.toHaveProperty("projectId");
      expect(authenticate).toHaveBeenCalledWith(
        expect.objectContaining({ permission: "organization:manage", reach: "organization" }),
      );
      const body = (await response.json()) as Record<string, unknown>;
      expect(body).toMatchObject({ id: "mp_bedrock", provider: "bedrock" });
      expect(JSON.stringify(body)).not.toContain("AKIANEW");
    });

    it("passes the row id through when the caller names one", async () => {
      const upsert = vi.fn(async () => row({ id: "mp_bedrock_2", provider: "bedrock" }));
      const { send } = mount({ upsertUnattributed: upsert as never });

      await send("PUT", "/api/model-providers/organization/bedrock", {
        enabled: true,
        id: "mp_bedrock_2",
      });

      expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ id: "mp_bedrock_2" }));
    });

    /** @scenario A write naming a provider the organization holds twice is refused */
    it("answers 409 when the organization holds more than one row of that provider", async () => {
      const { send } = mount({
        upsertUnattributed: (async () => {
          throw new ModelProviderAmbiguousError({ provider: "bedrock", ids: ["a", "b"] });
        }) as never,
      });

      const response = await send("PUT", "/api/model-providers/organization/bedrock", {
        enabled: true,
      });

      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({ code: "model_provider_ambiguous" });
    });
  });
});
