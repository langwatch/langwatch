/**
 * The models door's payer with release_model_credits off for every organisation: calls are
 * admitted as before and billing is never asked (ADR-252 decision 8).
 */
import type { BillingApi } from "@langwatch/enterprise-billing-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

import { LangwatchModelsPayerService } from "../langwatch-models-payer.service.ts";

export function modelCreditsNotReleased(): LangwatchModelsPayerService {
  return LangwatchModelsPayerService.create({
    featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => false }),
    billing: createApiFixture<BillingApi>({}, "billing, never asked with the flag off"),
  });
}
