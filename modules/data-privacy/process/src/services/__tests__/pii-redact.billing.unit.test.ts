/**
 * The redact API with the module's own routing and spend services, only the model's answer and
 * the outside APIs (flags, plan, acceptance) doubled: what it bills and what it refuses.
 * Spec: modules/data-privacy/specs/pii-redact-api.feature
 */
import {
  PiiRedactionModelNotAvailableError,
  PiiRedactionPaidPlanRequiredError,
  piiRedactInputSchema,
} from "@langwatch/data-privacy-contract";
import {
  PII_REDACTION_NANO_USD_PER_CHARACTER,
  PII_REDACTION_RATE_VERSION,
  PII_REDACTION_SPEND_MODEL,
  type PiiRedactionSpendPricedEventData,
} from "@langwatch/data-privacy-contract/pii-redaction-spend";
import type { EntitlementApi, Plan } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import {
  createDataPrivacyTestScopes,
  dataPrivacyTestGraph,
} from "../../app/__tests__/data-privacy.fixture.ts";
import { PII_REDACTION_MODEL_FREE_FLAG } from "../../rules/pii-redaction-model.rules.ts";
import { piiRedactionRequestIdKey } from "../../rules/pii-redaction-spend.rules.ts";
import { DataPrivacyProjectScopeService } from "../data-privacy-project-scope.service.ts";
import { PiiRedactService } from "../pii-redact.service.ts";
import { PiiRedactionModelRoutingService } from "../pii-redaction-model-routing.service.ts";
import { PiiRedactionSpendService } from "../pii-redaction-spend.service.ts";
import { PresidioRedactionService } from "../presidio-redaction.service.ts";
import { modelAnswerTo } from "./pii-redact.fixture.ts";

function setup({
  flag = true,
  freeList = false,
  freePlan = false,
  accepted = true,
}: { flag?: boolean; freeList?: boolean; freePlan?: boolean; accepted?: boolean } = {}) {
  const facts: PiiRedactionSpendPricedEventData[] = [];
  let modelCalls = 0;
  const model = PresidioRedactionService.create({
    presidio: {
      detect: async (input) => {
        // The empty batch is the configuration probe, which sends no text.
        if (input.texts.length > 0) modelCalls++;
        return modelAnswerTo(input);
      },
    },
    metrics: { analysisCalled: () => {}, analysisObserved: () => {}, analysisFinished: () => {} },
    timeoutMs: 1_000,
    method: "pii_redaction_model",
  });
  const service = PiiRedactService.create({
    model,
    routing: PiiRedactionModelRoutingService.create({
      model,
      featureFlags: createApiFixture<FeatureFlagApi>({
        isEnabled: async (key) => (key === PII_REDACTION_MODEL_FREE_FLAG ? freeList : flag),
      }),
      organizations: createApiFixture<OrganizationApi>({
        isPiiRedactionModelAccepted: async () => accepted,
      }),
      scopes: DataPrivacyProjectScopeService.create({ repository: createDataPrivacyTestScopes() }),
      selfHosted: false,
      entitlements: createApiFixture<EntitlementApi>({
        getActivePlan: async () => ({ free: freePlan, type: freePlan ? "FREE" : "GROWTH" }) as Plan,
      }),
      metrics: { modelFellBack: () => {} },
      now: () => 0,
    }),
    spend: PiiRedactionSpendService.create({
      requestIdKey: piiRedactionRequestIdKey("test-key-pepper"),
      recordSpendPriced: async (fact) => {
        facts.push(fact);
      },
      now: () => 0,
    }),
    log: { info: () => {}, warn: () => {} },
  });
  const redact = (body: unknown) =>
    service.redact({
      ...piiRedactInputSchema.parse(body),
      projectId: dataPrivacyTestGraph.projectId,
    });
  return { redact, facts, modelCalls: () => modelCalls };
}

describe("the redact API, billed through the module's own services", () => {
  describe("given a paid Cloud organization that accepted the price", () => {
    /** @scenario "A redacted request is billed once on the PII meter" */
    it("records one fact on the PII meter at the trace redaction rate", async () => {
      const { redact, facts } = setup();

      await redact({ texts: ["Hi Alice", "and Bob"] });

      expect(facts).toHaveLength(1);
      expect(facts[0]).toMatchObject({
        organizationId: dataPrivacyTestGraph.organizationId,
        projectId: dataPrivacyTestGraph.projectId,
        model: PII_REDACTION_SPEND_MODEL,
        rateVersion: PII_REDACTION_RATE_VERSION,
        characters: 15,
        texts: 2,
        priceNanoUsd: 15 * PII_REDACTION_NANO_USD_PER_CHARACTER,
      });
    });
  });

  describe("given the organization is also on the model's free list", () => {
    /** @scenario "The free list does not reach the redact API" */
    it("still prices the call", async () => {
      const { redact, facts } = setup({ freeList: true });

      await redact({ texts: ["Alice"] });

      expect(facts[0]?.priceNanoUsd).toBe(5 * PII_REDACTION_NANO_USD_PER_CHARACTER);
    });
  });

  describe("given an organization on the Free plan", () => {
    /** @scenario "An organization on the Free plan is asked to upgrade" */
    it("refuses with the upgrade error, calling and billing nothing", async () => {
      const { redact, facts, modelCalls } = setup({ freePlan: true });

      await expect(redact({ texts: ["Alice"] })).rejects.toThrow(PiiRedactionPaidPlanRequiredError);
      expect([modelCalls(), facts.length]).toEqual([0, 0]);
    });
  });

  describe("given the model's flag is off or the price not accepted", () => {
    /** @scenario "A project without the model is refused, never sent to Presidio" */
    it.each([
      [{ flag: false }, "not_enabled"],
      [{ accepted: false }, "not_accepted"],
    ] as const)("refuses %o with reason %s", async (options, reason) => {
      const { redact, facts, modelCalls } = setup(options);

      const failure = await redact({ texts: ["Alice"] }).catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(PiiRedactionModelNotAvailableError);
      expect((failure as PiiRedactionModelNotAvailableError).reason).toBe(reason);
      expect([modelCalls(), facts.length]).toEqual([0, 0]);
    });
  });
});
