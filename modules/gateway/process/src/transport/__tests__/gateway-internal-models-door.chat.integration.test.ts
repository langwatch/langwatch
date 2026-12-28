/**
 * @vitest-environment node
 * The models door's chat and Responses operations behind the family's HMAC gate, over real HTTP:
 * a paid call asks the judge's completion once, billed as a model call, and answers its price.
 * Spec: specs/ai-gateway/langwatch-models-chat-responses.feature
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { BillingApi } from "@langwatch/enterprise-billing-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { LangwatchModelsDoorService } from "../../services/langwatch-models-door.service.ts";
import { LangwatchModelsPayerService } from "../../services/langwatch-models-payer.service.ts";
import {
  mountGatewayInternalRest,
  signedGatewayRequest,
} from "./support/gateway-internal-rest.harness.ts";

const SCHEMA = {
  type: "object",
  properties: {
    verdict: { type: "string", enum: ["pass", "fail"] },
    reasoning: { type: "string" },
  },
  required: ["verdict", "reasoning"],
};

function doorWithCredits() {
  const complete = vi.fn<InstantEvalJudgeApi["complete"]>(async () => ({
    outcome: "completed",
    json: '{"verdict":"pass","reasoning":"It checks the order first."}',
    route: "llm",
    inputTokens: 1200,
    outputTokens: 40,
    priceUsd: 0.00042,
  }));
  const modelsDoor = LangwatchModelsDoorService.create({
    judge: createApiFixture<InstantEvalJudgeApi>({ complete }),
    pii: createApiFixture<DataPrivacyApi>({}),
    payer: LangwatchModelsPayerService.create({
      featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => true }),
      billing: createApiFixture<BillingApi>({
        getModelCallPayer: async () => ({
          payer: "credits",
          balanceNanoUsd: 5_000_000_000,
          hasPurchased: true,
        }),
      }),
    }),
    isInstantRouted: async () => false,
    isModelsApiReleased: async () => true,
    licenceOf: async () => "none" as const,
  });
  return { complete, app: mountGatewayInternalRest({}, { modelsDoor }) };
}

const envelope = (payload: unknown) => ({
  virtual_key_id: "lwm_project-1",
  organization_id: "org-1",
  project_id: "project-1",
  payload,
});

describe("the models door over HTTP", () => {
  /** @scenario "An answered chat completion is asked of the judge billed as a model call" */
  it("asks one completion billed as a model call and answers its price", async () => {
    const { app, complete } = doorWithCredits();

    const response = await app.request(
      signedGatewayRequest({
        method: "POST",
        path: "/api/internal/gateway/models/chat",
        body: envelope({
          model: "langwatch/evals-preview",
          messages: [{ role: "user", content: "Did the agent check the order?" }],
          response_format: { type: "json_schema", json_schema: { name: "v", schema: SCHEMA } },
        }),
      }),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("x-langwatch-route")).toBe("llm");
    expect(await response.json()).toMatchObject({ usage: { cost_usd: 0.00042 } });
    expect(complete).toHaveBeenCalledTimes(1);
    expect(complete).toHaveBeenCalledWith(
      expect.objectContaining({ billedAs: "model_call", spendModel: "langwatch/evals-preview" }),
    );
  });

  /** @scenario "An answered Responses call is asked of the judge billed as a model call" */
  it("asks one completion for a Responses call, billed as a model call under Judge", async () => {
    const { app, complete } = doorWithCredits();

    const response = await app.request(
      signedGatewayRequest({
        method: "POST",
        path: "/api/internal/gateway/models/responses",
        body: envelope({
          model: "langwatch/judge-preview",
          input: "Did the agent check the order?",
          text: { format: { type: "json_schema", name: "v", schema: SCHEMA } },
        }),
      }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ usage: { cost_usd: 0.00042 } });
    expect(complete).toHaveBeenCalledTimes(1);
    expect(complete).toHaveBeenCalledWith(
      expect.objectContaining({ billedAs: "model_call", spendModel: "langwatch/judge-preview" }),
    );
  });
});
