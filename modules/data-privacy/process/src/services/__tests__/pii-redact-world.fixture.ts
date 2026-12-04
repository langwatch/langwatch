/**
 * The redact API's service as the module composes it: its own routing and spend services, with
 * only the model's answer and the outside APIs (feature flags, plan, price acceptance) doubled.
 */
import type { PiiRedactionSpendPricedEventData } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import type { EntitlementApi, Plan } from "@langwatch/entitlement-contract";
import type { PiiDetectionRequest } from "@langwatch/evaluation-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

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

export type RedactWorldOptions = {
  /** The model's feature flag for the project. */
  flag?: boolean;
  /** Whether the organization is on the model's free list (trace redaction only). */
  freeList?: boolean;
  /** Whether the organization is on the Free plan. */
  freePlan?: boolean;
  /** Whether an organization admin accepted the model's price. */
  accepted?: boolean;
  selfHosted?: boolean;
  /** Self-hosted: whether the install holds an Enterprise license. */
  enterprise?: boolean;
  /** Whether the flag service cannot be read. */
  outsideFails?: boolean;
  /** The model's answer in place of the fixture's; a throw is a failed call. */
  answer?: (input: PiiDetectionRequest) => Promise<ReturnType<typeof modelAnswerTo>>;
};

export function redactWorld({
  flag = true,
  freeList = false,
  freePlan = false,
  accepted = true,
  selfHosted = false,
  enterprise = true,
  outsideFails = false,
  answer = async (input) => modelAnswerTo(input),
}: RedactWorldOptions = {}) {
  const planTypeOf = () => {
    if (selfHosted) return enterprise ? "ENTERPRISE" : "OPEN_SOURCE";
    return freePlan ? "FREE" : "GROWTH";
  };
  /** Batches that carried text; the empty one is the configuration probe. */
  const batches: PiiDetectionRequest[] = [];
  const facts: PiiRedactionSpendPricedEventData[] = [];
  const model = PresidioRedactionService.create({
    presidio: {
      detect: async (input) => {
        if (input.texts.length === 0) return modelAnswerTo(input);
        batches.push(input);
        return answer(input);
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
        isEnabled: async (key) => {
          if (outsideFails) throw new Error("feature flag service unreachable");
          return key === PII_REDACTION_MODEL_FREE_FLAG ? freeList : flag;
        },
      }),
      organizations: createApiFixture<OrganizationApi>({
        isPiiRedactionModelAccepted: async () => accepted,
      }),
      scopes: DataPrivacyProjectScopeService.create({ repository: createDataPrivacyTestScopes() }),
      selfHosted,
      entitlements: createApiFixture<EntitlementApi>({
        getActivePlan: async () => ({ free: freePlan, type: planTypeOf() }) as Plan,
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
  return { service, batches, facts, projectId: dataPrivacyTestGraph.projectId };
}
