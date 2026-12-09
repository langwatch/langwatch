/**
 * @vitest-environment node
 * The LangWatch models door behind the family's HMAC gate, over real HTTP.
 * Spec: specs/ai-gateway/langwatch-models-catalogue.feature
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import {
  NANO_USD_PER_USD,
  type InstantEvalJudgeApi,
  type InstantEvalJudgeSpendPricedEventData,
} from "@langwatch/instant-eval-judge-contract";
import { instantEvalJudgeOverMemory } from "@langwatch/instant-eval-judge-process/testing";
import { gatewayInternalSignatureHeaders } from "@langwatch/process/gateway-internal-signature";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { LangwatchModelsDoorService } from "../../services/langwatch-models-door.service.ts";
import {
  mountGatewayInternalRest,
  signedGatewayRequest,
} from "./support/gateway-internal-rest.harness.ts";

const PATH = "/api/internal/gateway/models/systemone";

describe("the LangWatch models door", () => {
  describe("when a call arrives signed with the wrong secret", () => {
    /** @scenario "A bad signature on the LangWatch models door is refused" */
    it("is refused 401 as a signature mismatch, reaching no judge", async () => {
      const judge = vi.fn<InstantEvalJudgeApi["judge"]>();
      const modelsDoor = LangwatchModelsDoorService.create({
        judge: createApiFixture<InstantEvalJudgeApi>({ judge }),
        pii: createApiFixture<DataPrivacyApi>({}),
      });
      const app = mountGatewayInternalRest({}, { modelsDoor });
      const body = JSON.stringify({
        virtual_key_id: "vk-models-1",
        organization_id: "org-1",
        project_id: "project-1",
        payload: { model: "langwatch/instant-preview", text: "hi", questions: [] },
      });

      const response = await app.request(
        new Request(`http://api.test${PATH}`, {
          method: "POST",
          body,
          headers: {
            "Content-Type": "application/json",
            ...gatewayInternalSignatureHeaders({
              secret: "someone-else's-secret",
              method: "POST",
              path: PATH,
              body,
              nowMs: Date.now(),
            }),
          },
        }),
      );

      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({
        code: "permission_denied",
        meta: { reason: "invalid_signature" },
      });
      expect(judge).not.toHaveBeenCalled();
    });
  });

  describe("when the judge router charged an Evals call it could not answer", () => {
    // supports: "A System One call the judge could not answer still names what it was charged"
    it("answers 422 with the charged usage kept through the declared answer", async () => {
      const judge = vi.fn<InstantEvalJudgeApi["judge"]>(async () => ({
        outcome: "judged",
        judgement: {
          verdicts: [],
          inputTokens: 900,
          outputTokens: 0,
          isTextTruncated: false,
          skippedReason: "classifier_failed",
        },
        priceUsd: 0.0009,
      }));
      const modelsDoor = LangwatchModelsDoorService.create({
        judge: createApiFixture<InstantEvalJudgeApi>({ judge }),
        pii: createApiFixture<DataPrivacyApi>({}),
      });
      const app = mountGatewayInternalRest({}, { modelsDoor });

      const response = await app.request(
        signedGatewayRequest({
          method: "POST",
          path: PATH,
          body: {
            virtual_key_id: "vk-models-1",
            organization_id: "org-1",
            project_id: "project-1",
            payload: {
              model: "langwatch/evals-preview",
              text: "hi",
              questions: [{ id: "q1", kind: "yes_no", question: "Is it polite?" }],
            },
          },
        }),
      );

      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({
        error: { code: "model_call_incomplete" },
        usage: { input_tokens: 900, output_tokens: 0, cost_usd: 0.0009 },
      });
    });
  });

  describe("when a decisions call on Instant is answered", () => {
    // supports: "A decisions call on Instant answers each question on the Decisions wire"
    it("answers 200 with the Decisions answers, the route header and the cost, over the door", async () => {
      const priced: InstantEvalJudgeSpendPricedEventData[] = [];
      const judge = instantEvalJudgeOverMemory({
        placed: [{ projectId: "project-1", organizationId: "org-1" }],
        answer: () => ({
          verdicts: [{ questionId: "polite", probability: 0.9 }],
          inputTokens: 600,
          isTextTruncated: false,
        }),
      });
      judge.connectSpend(async (fact) => {
        priced.push(fact);
      });
      const modelsDoor = LangwatchModelsDoorService.create({
        judge: createApiFixture<InstantEvalJudgeApi>({ judge: (call) => judge.judges.judge(call) }),
        pii: createApiFixture<DataPrivacyApi>({}),
      });
      const app = mountGatewayInternalRest({}, { modelsDoor });

      const response = await app.request(
        signedGatewayRequest({
          method: "POST",
          path: "/api/internal/gateway/models/decisions",
          body: {
            virtual_key_id: "vk-models-1",
            organization_id: "org-1",
            project_id: "project-1",
            payload: {
              model: "langwatch/instant-preview",
              input: "Thanks so much!",
              questions: [{ type: "predicate", name: "polite", instructions: "Is it polite?" }],
            },
          },
        }),
      );

      expect(response.status).toBe(200);
      expect(response.headers.get("x-langwatch-route")).toBe("decision");
      expect(await response.json()).toEqual({
        model: "langwatch/instant-preview",
        answers: [{ type: "predicate", name: "polite", probability: 0.9 }],
        usage: {
          input_tokens: 600,
          output_tokens: 0,
          cost_usd: (priced[0]?.priceNanoUsd ?? 0) / NANO_USD_PER_USD,
        },
      });
      expect(priced).toMatchObject([{ model: "langwatch-instant-preview", inputTokens: 600 }]);
    });
  });
});
