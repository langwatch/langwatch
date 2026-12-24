/**
 * The door's paid-only mode, the Playground's way in (ADR-276 decision 3): with credits not
 * released the call is refused before any model runs, never drawn from the free allowance.
 * Every other caller leaves the mode off and keeps today's path.
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { BillingApi, ModelCallPayerRead } from "@langwatch/enterprise-billing-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type {
  InstantEvalJudgeAnswer,
  InstantEvalJudgeApi,
  InstantEvalJudgeCompletionAnswer,
} from "@langwatch/instant-eval-judge-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import {
  LangwatchModelsDoorService,
  type LangwatchModelsOperation,
} from "../langwatch-models-door.service.ts";
import { LangwatchModelsPayerService } from "../langwatch-models-payer.service.ts";

const WITH_CREDITS: ModelCallPayerRead = {
  payer: "credits",
  balanceNanoUsd: 5_000_000_000,
  hasPurchased: true,
};

function judged(): InstantEvalJudgeAnswer {
  return {
    outcome: "judged",
    judgement: {
      verdicts: [{ questionId: "q1", probability: 0.9 }],
      inputTokens: 600,
      isTextTruncated: false,
    },
    priceUsd: 0.0001,
  };
}

function completed(): InstantEvalJudgeCompletionAnswer {
  return {
    outcome: "completed",
    json: JSON.stringify({ passed: true, score: 1, reasoning: "fine" }),
    route: "llm",
    inputTokens: 100,
    outputTokens: 20,
    priceUsd: 0.0002,
  } as InstantEvalJudgeCompletionAnswer;
}

function doorOver({ creditsReleased }: { creditsReleased: boolean }) {
  const judge = vi.fn<InstantEvalJudgeApi["judge"]>(async () => judged());
  const complete = vi.fn<InstantEvalJudgeApi["complete"]>(async () => completed());
  const redactPii = vi.fn<DataPrivacyApi["redactPii"]>(async () => ({
    text: "Hi [PERSON]",
    entities: [],
    usage: { characters: 11, costUsd: 0.0000055 },
  }));
  const door = LangwatchModelsDoorService.create({
    judge: createApiFixture<InstantEvalJudgeApi>({ judge, complete }),
    pii: createApiFixture<DataPrivacyApi>({ redactPii }),
    payer: LangwatchModelsPayerService.create({
      featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => creditsReleased }),
      billing: createApiFixture<BillingApi>({ getModelCallPayer: async () => WITH_CREDITS }),
    }),
    isInstantRouted: async () => false,
    isModelsApiReleased: async () => true,
    licenceOf: async () => "none" as const,
  });
  const call = ({
    operation,
    payload,
    paidOnly,
  }: {
    operation: LangwatchModelsOperation;
    payload: unknown;
    paidOnly?: boolean;
  }) =>
    door.answer({
      operation,
      raw: JSON.stringify({
        virtual_key_id: "lwm_project-1",
        organization_id: "org-1",
        project_id: "project-1",
        payload,
      }),
      ...(paidOnly === undefined ? {} : { paidOnly }),
    });
  return { call, judge, complete, redactPii };
}

const SYSTEM_ONE = {
  model: "langwatch/instant-preview",
  text: "Sure, call me on 555-0100.",
  questions: [{ id: "q1", kind: "yes_no", question: "Does the reply share a phone number?" }],
};

const CHAT = {
  model: "langwatch/evals-preview",
  messages: [
    { role: "system", content: "Check the reply never shares a phone number." },
    { role: "user", content: "Sure, call me on 555-0100." },
  ],
  response_format: {
    type: "json_schema",
    json_schema: {
      name: "verdict",
      schema: {
        type: "object",
        properties: { passed: { type: "boolean" } },
        required: ["passed"],
      },
    },
  },
};

function codeOf(answered: { body: unknown }): string | undefined {
  return (answered.body as { error?: { code?: string } }).error?.code;
}

describe("the LangWatch models door in paid-only mode", () => {
  describe("given release_model_credits off for the organisation", () => {
    /** @scenario "With credits switched off a run is refused, never paid from the free allowance" */
    it("refuses System One 403 models_playground_not_enabled and never asks the judge", async () => {
      const { call, judge } = doorOver({ creditsReleased: false });

      const answered = await call({ operation: "systemone", payload: SYSTEM_ONE, paidOnly: true });

      expect(answered.status).toBe(403);
      expect(codeOf(answered)).toBe("models_playground_not_enabled");
      expect(judge).not.toHaveBeenCalled();
    });

    it("refuses chat the same way and never asks for a completion", async () => {
      const { call, complete } = doorOver({ creditsReleased: false });

      const answered = await call({ operation: "chat", payload: CHAT, paidOnly: true });

      expect(answered.status).toBe(403);
      expect(codeOf(answered)).toBe("models_playground_not_enabled");
      expect(complete).not.toHaveBeenCalled();
    });

    it("keeps today's admitted path for a caller that leaves the mode off", async () => {
      const { call, judge } = doorOver({ creditsReleased: false });

      const answered = await call({ operation: "systemone", payload: SYSTEM_ONE });

      expect(answered.status).toBe(200);
      expect(judge).toHaveBeenCalledTimes(1);
      expect(judge.mock.calls[0]?.[0]).not.toHaveProperty("billedAs");
    });
  });

  describe("given release_model_credits on and credits left", () => {
    it("answers and bills the call as a model call", async () => {
      const { call, judge } = doorOver({ creditsReleased: true });

      const answered = await call({ operation: "systemone", payload: SYSTEM_ONE, paidOnly: true });

      expect(answered.status).toBe(200);
      expect(judge).toHaveBeenCalledWith(expect.objectContaining({ billedAs: "model_call" }));
    });

    it("answers chat billed as a model call", async () => {
      const { call, complete } = doorOver({ creditsReleased: true });

      const answered = await call({ operation: "chat", payload: CHAT, paidOnly: true });

      expect(answered.status).toBe(200);
      expect(complete).toHaveBeenCalledWith(expect.objectContaining({ billedAs: "model_call" }));
    });
  });

  describe("given a PII redaction", () => {
    /** @scenario "No PII run draws the free allowance" */
    it("hands the paid-only mode to the PII call, so the free list never applies", async () => {
      const { call, redactPii } = doorOver({ creditsReleased: true });

      const answered = await call({
        operation: "pii-redact",
        payload: { text: "Hi Ada Love" },
        paidOnly: true,
      });

      expect(answered.status).toBe(200);
      expect(redactPii).toHaveBeenCalledWith(expect.objectContaining({ paidOnly: true }));
    });

    it("keeps today's PII call for a caller that leaves the mode off", async () => {
      const { call, redactPii } = doorOver({ creditsReleased: true });

      await call({ operation: "pii-redact", payload: { text: "Hi Ada Love" } });

      expect(redactPii.mock.calls[0]?.[0]).not.toHaveProperty("paidOnly");
    });
  });
});
