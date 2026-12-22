/**
 * A licence call to LangWatch models is paid by the licence's contract (ADR-271 decisions 3 and 4):
 * no credits read, no free allowance, no wait for the models API release.
 * Spec: specs/self-hosting/connected-services/managed-models-provider.feature
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { BillingApi } from "@langwatch/enterprise-billing-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type {
  InstantEvalJudgeAnswer,
  InstantEvalJudgeApi,
  InstantEvalJudgeCompletionAnswer,
} from "@langwatch/instant-eval-judge-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { LangwatchModelsDoorService } from "../langwatch-models-door.service.ts";
import { LangwatchModelsPayerService } from "../langwatch-models-payer.service.ts";

const ORGANIZATION_ID = "org-licensed";
const LICENCE_KEY_ID = "vk-connect-licence-1";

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

function doorOver({ licence }: { licence: "none" | "entitled" | "not_entitled" }) {
  const judge = vi.fn<InstantEvalJudgeApi["judge"]>(async () => judged());
  const complete = vi.fn<InstantEvalJudgeApi["complete"]>(
    async (): Promise<InstantEvalJudgeCompletionAnswer> => ({
      outcome: "completed",
      json: '{"polite":true}',
      route: "llm",
      inputTokens: 40,
      outputTokens: 6,
      priceUsd: 0.0001,
    }),
  );
  const isEnabled = vi.fn<FeatureFlagApi["isEnabled"]>(async () => true);
  const getModelCallPayer = vi.fn<BillingApi["getModelCallPayer"]>(async () => ({
    payer: "none",
    balanceNanoUsd: 0,
    hasPurchased: false,
  }));
  const isModelsApiReleased = vi.fn(async (_input: { organizationId: string }) => false);
  const licenceOf = vi.fn(
    async (_key: { virtual_key_id: string; organization_id: string }) => licence,
  );
  const door = LangwatchModelsDoorService.create({
    judge: createApiFixture<InstantEvalJudgeApi>({ judge, complete }),
    pii: createApiFixture<DataPrivacyApi>({}),
    payer: LangwatchModelsPayerService.create({
      featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled }),
      billing: createApiFixture<BillingApi>({ getModelCallPayer }),
    }),
    isInstantRouted: async () => false,
    isModelsApiReleased,
    licenceOf,
  });
  const systemOne = () =>
    door.answer({
      operation: "systemone",
      raw: JSON.stringify({
        virtual_key_id: LICENCE_KEY_ID,
        organization_id: ORGANIZATION_ID,
        project_id: "governance-project",
        payload: {
          model: "langwatch/instant-preview",
          text: "Thanks so much for your help!",
          questions: [{ id: "q1", kind: "yes_no", question: "Is the reply polite?" }],
        },
      }),
    });
  const chat = () =>
    door.answer({
      operation: "chat",
      raw: JSON.stringify({
        virtual_key_id: LICENCE_KEY_ID,
        organization_id: ORGANIZATION_ID,
        project_id: "governance-project",
        payload: {
          model: "langwatch/judge-preview",
          messages: [{ role: "user", content: "Is this reply polite: thanks a lot!" }],
          response_format: {
            type: "json_schema",
            json_schema: {
              name: "verdict",
              schema: {
                type: "object",
                properties: { polite: { type: "boolean" } },
                required: ["polite"],
              },
            },
          },
        },
      }),
    });
  return { systemOne, chat, judge, complete, getModelCallPayer, licenceOf };
}

describe("the LangWatch models door for a licence key", () => {
  describe("given a licence entitled to managed models, credits released and none bought", () => {
    /** @scenario "A licence call is paid by the contract, never by credits or the free allowance" */
    it("judges the call as a model call without asking billing who pays", async () => {
      const { systemOne, judge, getModelCallPayer, licenceOf } = doorOver({
        licence: "entitled",
      });

      const answered = await systemOne();

      expect(answered.status).toBe(200);
      expect(licenceOf).toHaveBeenCalledWith(
        expect.objectContaining({
          virtual_key_id: LICENCE_KEY_ID,
          organization_id: ORGANIZATION_ID,
        }),
      );
      expect(getModelCallPayer).not.toHaveBeenCalled();
      expect(judge).toHaveBeenCalledWith(expect.objectContaining({ billedAs: "model_call" }));
    });
  });

  describe("given a licence entitled to managed models calling Judge on chat completions", () => {
    /** @scenario "A licence call is recorded as hosted Instant Evals spend on the contract" */
    it("names the licence key on the completion, so its spend row is the contract's", async () => {
      const { chat, complete } = doorOver({ licence: "entitled" });

      const answered = await chat();

      expect(answered.status).toBe(200);
      expect(complete).toHaveBeenCalledWith(
        expect.objectContaining({ virtualKeyId: LICENCE_KEY_ID, billedAs: "model_call" }),
      );
    });
  });

  describe("given the LangWatch models API is not released for the organisation", () => {
    /** @scenario "A licence call does not wait for the LangWatch models API release" */
    it("still judges a licence call", async () => {
      const { systemOne, judge } = doorOver({ licence: "entitled" });

      const answered = await systemOne();

      expect(answered.status).toBe(200);
      expect(judge).toHaveBeenCalledTimes(1);
    });

    it("refuses an ordinary key as before", async () => {
      const { systemOne, judge } = doorOver({ licence: "none" });

      const answered = await systemOne();

      expect(answered.status).toBe(400);
      expect(judge).not.toHaveBeenCalled();
    });
  });

  describe("given a licence whose entitlement was removed after the gateway cached its models", () => {
    /** @scenario "A license without the managed models entitlement is refused" */
    it("refuses with connect_service_not_entitled before any payer or judge is asked", async () => {
      const { systemOne, judge, getModelCallPayer } = doorOver({ licence: "not_entitled" });

      const answered = await systemOne();

      expect(answered.status).toBe(403);
      expect((answered.body as { error: { code: string } }).error.code).toBe(
        "connect_service_not_entitled",
      );
      expect(getModelCallPayer).not.toHaveBeenCalled();
      expect(judge).not.toHaveBeenCalled();
    });
  });
});
