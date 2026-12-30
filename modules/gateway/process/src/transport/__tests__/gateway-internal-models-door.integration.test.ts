/**
 * @vitest-environment node
 * The LangWatch models door behind the family's HMAC gate, over real HTTP.
 * Spec: specs/ai-gateway/langwatch-models-catalogue.feature,
 * specs/ai-gateway/systemone-langwatch-models.feature
 */
import type { Authorize } from "@langwatch/api/access";
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import { HandledError } from "@langwatch/handled-error";
import type { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import { gatewayInternalSignatureHeaders } from "@langwatch/process/gateway-internal-signature";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { describe, expect, it, vi } from "vitest";

import { modelCreditsNotReleased } from "../../services/__tests__/langwatch-models-payer.fixture.ts";
import { LangwatchModelsDoorService } from "../../services/langwatch-models-door.service.ts";
import {
  mountGatewayInternalRest,
  signedGatewayRequest,
} from "./support/gateway-internal-rest.harness.ts";

const PATH = "/api/internal/gateway/models/systemone";

class EmailConfirmationRequired extends HandledError {
  constructor() {
    super("email_confirmation_required", "Confirm your email address to continue.", {
      httpStatus: 403,
    });
  }
}

/** An installation that sends email: only `org-confirmed` holds a confirmed member. */
function mailSendingAuthorization() {
  const asked: Parameters<Authorize["assertEmailConfirmed"]>[0][] = [];
  const base = restTestAuthorization().forRequest();
  const authorize: Authorize = {
    ...base,
    organizationOf: async ({ id }) =>
      id === "project-confirmed" ? "org-confirmed" : "org-unconfirmed",
    assertEmailConfirmed: async (subject) => {
      asked.push(subject);
      if (subject.organizationId !== "org-confirmed") throw new EmailConfirmationRequired();
    },
  };

  return { asked, authorization: { forRequest: () => authorize } };
}

/** An Evals call the gateway signed for one project. */
function evalsCallFor(projectId: string): Request {
  return signedGatewayRequest({
    method: "POST",
    path: PATH,
    body: {
      virtual_key_id: `lwm_${projectId}`,
      organization_id: "org-named-in-the-envelope",
      project_id: projectId,
      payload: {
        model: "langwatch/evals-preview",
        text: "The capital of France is Paris.",
        questions: [{ id: "q1", kind: "yes_no", question: "Is it correct?" }],
      },
    },
  });
}

describe("the LangWatch models door", () => {
  describe("when a call arrives signed with the wrong secret", () => {
    /** @scenario "A bad signature on the LangWatch models door is refused" */
    it("is refused 401 as a signature mismatch, reaching no judge", async () => {
      const judge = vi.fn<InstantEvalJudgeApi["judge"]>();
      const modelsDoor = LangwatchModelsDoorService.create({
        judge: createApiFixture<InstantEvalJudgeApi>({ judge }),
        pii: createApiFixture<DataPrivacyApi>({}),
        payer: modelCreditsNotReleased(),
        isInstantRouted: async () => false,
        isModelsApiReleased: async () => true,
        licenceOf: async () => "none" as const,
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
        payer: modelCreditsNotReleased(),
        isInstantRouted: async () => false,
        isModelsApiReleased: async () => true,
        licenceOf: async () => "none" as const,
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
      const judge = vi.fn<InstantEvalJudgeApi["judge"]>(async () => ({
        outcome: "judged",
        judgement: {
          verdicts: [{ questionId: "polite", probability: 0.9 }],
          inputTokens: 600,
          isTextTruncated: false,
        },
        priceUsd: 0.0000429,
      }));
      const modelsDoor = LangwatchModelsDoorService.create({
        judge: createApiFixture<InstantEvalJudgeApi>({ judge }),
        pii: createApiFixture<DataPrivacyApi>({}),
        payer: modelCreditsNotReleased(),
        isInstantRouted: async () => false,
        isModelsApiReleased: async () => true,
        licenceOf: async () => "none" as const,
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
          cost_usd: 0.0000429,
          escalated: false,
          fallback: false,
        },
      });
    });
  });

  describe("when mail is configured and the project's organization holds a confirmed member", () => {
    /** @scenario "With mail configured, a LangWatch models call is served when the project's organization holds a confirmed member" */
    it("is answered, the door having asked about the signed project's organization", async () => {
      const judge = vi.fn<InstantEvalJudgeApi["judge"]>(async () => ({
        outcome: "judged",
        judgement: {
          verdicts: [{ questionId: "q1", probability: 0.97 }],
          inputTokens: 120,
          isTextTruncated: false,
        },
        priceUsd: 0.0001,
      }));
      const { asked, authorization } = mailSendingAuthorization();
      const modelsDoor = LangwatchModelsDoorService.create({
        judge: createApiFixture<InstantEvalJudgeApi>({ judge }),
        pii: createApiFixture<DataPrivacyApi>({}),
        payer: modelCreditsNotReleased(),
        isInstantRouted: async () => false,
        isModelsApiReleased: async () => true,
        licenceOf: async () => "none" as const,
      });
      const app = mountGatewayInternalRest({}, { modelsDoor, authorization });

      const response = await app.request(evalsCallFor("project-confirmed"));

      expect(response.status).toBe(200);
      expect(judge).toHaveBeenCalledOnce();
      expect(asked).toEqual([
        { userId: null, projectId: "project-confirmed", organizationId: "org-confirmed" },
      ]);
    });
  });

  describe("when mail is configured and the project's organization holds no confirmed member", () => {
    /** @scenario "With mail configured, a LangWatch models call is refused when the project's organization holds no confirmed member" */
    it("is refused 403 email_confirmation_required before the judge runs", async () => {
      const judge = vi.fn<InstantEvalJudgeApi["judge"]>();
      const { authorization } = mailSendingAuthorization();
      const modelsDoor = LangwatchModelsDoorService.create({
        judge: createApiFixture<InstantEvalJudgeApi>({ judge }),
        pii: createApiFixture<DataPrivacyApi>({}),
        payer: modelCreditsNotReleased(),
        isInstantRouted: async () => false,
        isModelsApiReleased: async () => true,
        licenceOf: async () => "none" as const,
      });
      const app = mountGatewayInternalRest({}, { modelsDoor, authorization });

      const response = await app.request(evalsCallFor("project-unconfirmed"));

      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: "email_confirmation_required" });
      expect(judge).not.toHaveBeenCalled();
    });
  });
});
