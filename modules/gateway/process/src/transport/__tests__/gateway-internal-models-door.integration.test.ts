/**
 * @vitest-environment node
 * The LangWatch models door behind the family's HMAC gate, over real HTTP.
 * Spec: specs/ai-gateway/langwatch-models-catalogue.feature
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import { gatewayInternalSignatureHeaders } from "@langwatch/process/gateway-internal-signature";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { LangwatchModelsDoorService } from "../../services/langwatch-models-door.service.ts";
import { mountGatewayInternalRest } from "./support/gateway-internal-rest.harness.ts";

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
});
