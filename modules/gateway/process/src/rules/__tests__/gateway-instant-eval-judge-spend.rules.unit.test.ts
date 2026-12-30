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
import { pricedSpendCommandData } from "../gateway-spend-command.rules.ts";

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

  describe("when it carries the output tokens the answer reported", () => {
    /** @scenario "A System One call's spend row keeps the output tokens its answer reports" */
    it("keeps them on the row, beside the input tokens, at the same price", () => {
      const row = gatewayPricedSpendOfJudge({
        fact: { ...FACT, outputTokens: 7, billedAs: "model_call" },
        teamId: "team-1",
      });

      expect(row).toMatchObject({ inputTokens: 1_000, outputTokens: 7 });
      expect(row.costNanoUsd).toBe(FACT.priceNanoUsd);
    });
  });

  describe("when it was written before facts carried output tokens", () => {
    /** @scenario "A System One call's spend row keeps the output tokens its answer reports" */
    it("writes a row with no output tokens, which the ledger stores as 0", () => {
      const row = gatewayPricedSpendOfJudge({ fact: FACT, teamId: "team-1" });

      expect(row.outputTokens ?? 0).toBe(0);
      expect(pricedSpendCommandData(row)).toMatchObject({
        cost_nano_usd: FACT.priceNanoUsd,
        usage: { input_tokens: FACT.inputTokens, output_tokens: 0 },
      });
    });
  });

  describe("when the call came from a virtual key", () => {
    /** @scenario "The spend row of a virtual key's call names the key" */
    it("names the key on the row, at the customer price, so the key's budgets are charged", () => {
      const row = gatewayPricedSpendOfJudge({
        fact: { ...FACT, billedAs: "model_call", virtualKeyId: "vk-customer" },
        teamId: "team-1",
      });

      expect(row.virtualKeyId).toBe("vk-customer");
      expect(row.costNanoUsd).toBe(100_000_000);
    });
  });

  describe("when it is in-platform Instant Evals", () => {
    it("writes the row under the instant_eval request type", () => {
      const row = gatewayPricedSpendOfJudge({ fact: FACT, teamId: "team-1" });

      expect(row.requestType).toBe(INSTANT_EVAL_REQUEST_TYPE);
    });
  });
});

describe("given a judge's priced fact from a licence's managed key (ADR-271)", () => {
  /** @scenario "A licence call is recorded as hosted Instant Evals spend on the contract" */
  it("writes the row as instant_eval, naming the key, so credits never pay it and the contract budget is charged", () => {
    const row = gatewayPricedSpendOfJudge({
      fact: { ...FACT, billedAs: "model_call", virtualKeyId: "vk-connect-licence-1" },
      teamId: "team-home",
      keyPurpose: "CONNECT",
    });

    expect(row.requestType).toBe(INSTANT_EVAL_REQUEST_TYPE);
    expect(row.virtualKeyId).toBe("vk-connect-licence-1");
    expect(row.costNanoUsd).toBe(FACT.priceNanoUsd);
  });

  it("keeps an ordinary key's paid call as langwatch_models", () => {
    const row = gatewayPricedSpendOfJudge({
      fact: { ...FACT, billedAs: "model_call", virtualKeyId: "vk-customer" },
      teamId: "team-1",
      keyPurpose: "USER",
    });

    expect(row.requestType).toBe(LANGWATCH_MODELS_REQUEST_TYPE);
  });
});
