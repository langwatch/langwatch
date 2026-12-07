/**
 * How every caller of the judge reads a project's own decision model (ADR-182 decisions 6 and 9).
 * @see specs/model-providers/instant-evals-decision-model.feature
 */

import { describe, expect, it } from "vitest";

import {
  instantEvalOwnDecisionModelOf,
  type InstantEvalOwnDecisionModel,
} from "../instant-eval-judge.api.ts";

describe("given a resolved own decision model", () => {
  describe("when it is handed to the judge", () => {
    it("carries only the fields the judge calls with", () => {
      const resolved: InstantEvalOwnDecisionModel & { kind: "own" } = {
        kind: "own",
        model: "openai/decisions:gpt-5-decision",
        wire: "openai_decisions",
        providerModel: "gpt-5-decision",
        endpoint: "https://api.openai.com/v1/decisions",
        apiKey: "sk-test",
      };

      expect(instantEvalOwnDecisionModelOf(resolved)).toEqual({
        model: "openai/decisions:gpt-5-decision",
        wire: "openai_decisions",
        providerModel: "gpt-5-decision",
        endpoint: "https://api.openai.com/v1/decisions",
        apiKey: "sk-test",
      });
    });

    it("keeps an Azure model's api-key header, so its key is never sent as a bearer token", () => {
      const resolved: InstantEvalOwnDecisionModel = {
        model: "azure/decisions:gpt-6-luna",
        wire: "openai_decisions",
        providerModel: "my-deployment",
        endpoint: "https://acme.openai.azure.com/openai/v1/decisions",
        authHeader: "api_key",
        apiKey: "azure-key",
      };

      expect(instantEvalOwnDecisionModelOf(resolved).authHeader).toBe("api_key");
    });
  });
});
