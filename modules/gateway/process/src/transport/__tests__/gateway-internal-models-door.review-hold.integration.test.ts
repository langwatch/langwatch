import type { ApiKey, ApiKeyApi } from "@langwatch/api-key-contract";
/**
 * @vitest-environment node
 * The LangWatch models door hands the sign-up review the people behind the key the gateway signed
 * (ADR-223 v27), over real HTTP and the family's own HMAC gate.
 * Spec: specs/auth/sign-up-screening.feature
 */
import type { Authorize } from "@langwatch/api/access";
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import { HandledError } from "@langwatch/handled-error";
import type { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { describe, expect, it, vi } from "vitest";

import { modelCreditsNotReleased } from "../../services/__tests__/langwatch-models-payer.fixture.ts";
import { GatewaySignedKeyPeopleService } from "../../services/gateway-signed-key-people.service.ts";
import { LangwatchModelsDoorService } from "../../services/langwatch-models-door.service.ts";
import {
  mountGatewayInternalRest,
  signedGatewayRequest,
} from "./support/gateway-internal-rest.harness.ts";

class AccountUnderReview extends HandledError {
  constructor() {
    super("account_under_review", "We're checking your account.", { httpStatus: 403 });
  }
}

const HELD = "user-held";
const SETTLED = "user-settled";
const NO_LINEAGE = { principalUserId: null, lineageUserId: null, lineageApiKeyId: null };

const VIRTUAL_KEYS = new Map(
  Object.entries({
    "vk-made-by-held": { ...NO_LINEAGE, createdById: HELD },
    "vk-acting-for-held": { ...NO_LINEAGE, createdById: SETTLED, principalUserId: HELD },
    "vk-descending-from-held": { ...NO_LINEAGE, createdById: SETTLED, lineageUserId: HELD },
    "vk-made-through-held-key": {
      ...NO_LINEAGE,
      createdById: SETTLED,
      lineageApiKeyId: "key-made-by-held",
    },
    "vk-made-by-settled": { ...NO_LINEAGE, createdById: SETTLED, lineageUserId: SETTLED },
    "lwm_project-1": { ...NO_LINEAGE, createdById: "system" },
  }),
);

const API_KEYS = new Map(
  Object.entries({
    "key-made-by-held": { userId: null, createdByUserId: HELD, lineageUserId: null },
    "key-owned-by-held": { userId: HELD, createdByUserId: null, lineageUserId: null },
    "key-descending-from-held": { userId: null, createdByUserId: SETTLED, lineageUserId: HELD },
    "key-owned-by-settled": { userId: SETTLED, createdByUserId: SETTLED, lineageUserId: SETTLED },
  }),
);

/** The review asked as the auth door asks it: held while one of the people it is handed waits. */
function reviewingAuthorization() {
  const authorize: Authorize = {
    ...restTestAuthorization().forRequest(),
    organizationOf: async () => "org-1",
    assertReviewSettled: async (subject) => {
      const people = "keyPeople" in subject ? await subject.keyPeople?.() : undefined;
      if (people?.includes(HELD)) throw new AccountUnderReview();
    },
  };

  return { forRequest: () => authorize };
}

function mounted() {
  const judge = vi.fn<InstantEvalJudgeApi["judge"]>(async () => ({
    outcome: "judged",
    judgement: {
      verdicts: [{ questionId: "q1", probability: 0.97 }],
      inputTokens: 120,
      isTextTruncated: false,
    },
    priceUsd: 0.0001,
  }));
  const app = mountGatewayInternalRest(
    {},
    {
      authorization: reviewingAuthorization(),
      signedKeyPeople: GatewaySignedKeyPeopleService.create({
        virtualKeys: {
          findById: async ({ id, organizationId }) =>
            organizationId === "org-1" ? (VIRTUAL_KEYS.get(id) ?? null) : null,
        },
        apiKeys: createApiFixture<ApiKeyApi>({
          findById: async ({ id }) => {
            const key = API_KEYS.get(id);
            return key ? createApiFixture<ApiKey>({ id, ...key }) : null;
          },
        }),
      }),
      modelsDoor: LangwatchModelsDoorService.create({
        judge: createApiFixture<InstantEvalJudgeApi>({ judge }),
        pii: createApiFixture<DataPrivacyApi>({}),
        payer: modelCreditsNotReleased(),
        isInstantRouted: async () => false,
        isModelsApiReleased: async () => true,
        licenceOf: async () => "none" as const,
      }),
    },
  );

  const call = async (key: { virtual_key_id: string; api_key_id?: string }) => {
    const response = await app.request(
      signedGatewayRequest({
        method: "POST",
        path: "/api/internal/gateway/models/systemone",
        body: {
          ...key,
          organization_id: "org-1",
          project_id: "project-1",
          payload: {
            model: "langwatch/evals-preview",
            text: "The capital of France is Paris.",
            questions: [{ id: "q1", kind: "yes_no", question: "Is it correct?" }],
          },
        },
      }),
    );
    return { status: response.status, body: (await response.json()) as { code?: string } };
  };

  return { call, judge };
}

describe("the LangWatch models door, asked about the people behind a key", () => {
  describe("when a held person is behind the virtual key", () => {
    /** @scenario "A virtual key or a LangWatch API key is held at the LangWatch models with the people behind it" */
    it.each([
      "vk-made-by-held",
      "vk-acting-for-held",
      "vk-descending-from-held",
      "vk-made-through-held-key",
    ])("refuses %s with account_under_review before any model runs", async (id) => {
      const { call, judge } = mounted();

      const answer = await call({ virtual_key_id: id });

      expect(answer).toMatchObject({ status: 403, body: { code: "account_under_review" } });
      expect(judge).not.toHaveBeenCalled();
    });
  });

  describe("when a held person is behind the LangWatch API key of the project's managed key", () => {
    /** @scenario "A virtual key or a LangWatch API key is held at the LangWatch models with the people behind it" */
    it.each(["key-made-by-held", "key-owned-by-held", "key-descending-from-held"])(
      "refuses %s with account_under_review before any model runs",
      async (apiKeyId) => {
        const { call, judge } = mounted();

        const answer = await call({ virtual_key_id: "lwm_project-1", api_key_id: apiKeyId });

        expect(answer).toMatchObject({ status: 403, body: { code: "account_under_review" } });
        expect(judge).not.toHaveBeenCalled();
      },
    );
  });

  describe("when everyone behind the key is accepted", () => {
    /** @scenario "A virtual key or a LangWatch API key is held at the LangWatch models with the people behind it" */
    it("answers the organization's other keys", async () => {
      const { call } = mounted();

      const statuses = [
        await call({ virtual_key_id: "vk-made-by-settled" }),
        await call({ virtual_key_id: "lwm_project-1", api_key_id: "key-owned-by-settled" }),
        await call({ virtual_key_id: "lwm_project-1" }),
      ].map((answer) => answer.status);

      expect(statuses).toEqual([200, 200, 200]);
    });
  });
});
