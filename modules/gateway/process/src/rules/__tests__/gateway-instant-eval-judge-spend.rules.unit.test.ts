/**
 * The ledger row a judge's priced fact becomes: Instant Evals, or a paid LangWatch models API call
 * (ADR-252 decision 5). Spec: specs/ai-gateway/credits-required.feature
 */
import {
  INSTANT_EVAL_REQUEST_TYPE,
  INSTANT_EVAL_SPEND_MODEL,
  type InstantEvalJudgeSpendPricedEventData,
  LANGWATCH_MODELS_REQUEST_TYPE,
} from "@langwatch/instant-eval-judge-contract";
import { describe, expect, it } from "vitest";

import { gatewayPricedSpendOfJudge } from "../gateway-instant-eval-judge-spend.rules.ts";

const FACT: InstantEvalJudgeSpendPricedEventData = {
  tenantId: "organization-1",
  occurredAt: Date.UTC(2026, 11, 15),
  organizationId: "organization-1",
  projectId: "project-1",
  requestId: "instantevaljudge_langwatch-models:systemone:project-1:1",
  model: INSTANT_EVAL_SPEND_MODEL,
  rateVersion: "instant_eval@0.042x1.3",
  inputTokens: 1_000,
  priceNanoUsd: 100_000_000,
  costNanoUsd: 76_923_077,
};

describe("given a judge's priced fact", () => {
  describe("when it is a paid LangWatch models API call", () => {
    /** @scenario "A model call's spend is written to the ledger as a LangWatch models call" */
    it("writes the row under the langwatch_models request type at the customer price", () => {
      const row = gatewayPricedSpendOfJudge({
        fact: { ...FACT, billedAs: "model_call" },
        teamId: "team-1",
      });

      expect(row.requestType).toBe(LANGWATCH_MODELS_REQUEST_TYPE);
      expect(row.costNanoUsd).toBe(FACT.priceNanoUsd);
    });
  });

  describe("when it is in-platform Instant Evals", () => {
    it("writes the row under the instant_eval request type", () => {
      const row = gatewayPricedSpendOfJudge({ fact: FACT, teamId: "team-1" });

      expect(row.requestType).toBe(INSTANT_EVAL_REQUEST_TYPE);
    });
  });
});
