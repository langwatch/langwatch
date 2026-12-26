/** The real financing service over memory, for a suite that builds a service it serves. */
import type {
  BillingApi,
  PiiChargeability,
  PiiFinancingCapNotice,
} from "@langwatch/enterprise-billing-contract";
import { entitlementOverMemory } from "@langwatch/entitlement-process/testing";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";

import { MemoryPiiModelFinancingRepository } from "../../repositories/memory/memory.pii-model-financing.repository.ts";
import { MemoryPiiRedactionOutcomeRepository } from "../../repositories/memory/memory.pii-redaction-outcome.repository.ts";
import type { PiiModelFinancingRepository } from "../../repositories/pii-model-financing.repository.ts";
import type { PiiRedactionOutcomeRepository } from "../../repositories/pii-redaction-outcome.repository.ts";
import { PiiModelFinancingService } from "../pii-model-financing.service.ts";

export function financingOverMemory({
  featureFlags,
  repository = MemoryPiiModelFinancingRepository.create(),
  usage = MemoryPiiRedactionOutcomeRepository.create(),
  sendNotice = async () => true,
  chargeability = async () => "chargeable" as const,
  selfHosted = false,
  now,
}: {
  featureFlags: Pick<FeatureFlagApi, "isEnabled">;
  repository?: PiiModelFinancingRepository;
  usage?: PiiRedactionOutcomeRepository;
  /** Billing's answer to the cap notice: whether it was sent. */
  sendNotice?: BillingApi["noticePiiFinancingCapReached"];
  /** Billing's answer to whether an acceptance could be charged. */
  chargeability?: () => Promise<PiiChargeability>;
  selfHosted?: boolean;
  now?: () => number;
}) {
  const notices: PiiFinancingCapNotice[] = [];
  const notChargeable: string[] = [];
  const financing = PiiModelFinancingService.create({
    repository,
    usage,
    featureFlags,
    billing: {
      noticePiiFinancingCapReached: (notice) => {
        notices.push(notice);
        return sendNotice(notice);
      },
      getPiiChargeability: chargeability,
      noticePiiNotChargeable: async ({ organizationId }) => {
        notChargeable.push(organizationId);
      },
    },
    acceptance: { accept: async () => undefined },
    checkTerms: { acceptOrganizationPrice: ({ record }) => record() },
    permissions: { canManageOrganization: async () => true },
    rules: { listOrganizationRules: async () => [] },
    entitlements: entitlementOverMemory({ paidPlan: "GROWTH" }),
    selfHosted,
    ...(now ? { now } : {}),
  });
  return { financing, notices, notChargeable };
}

/** The checks' payer where every organization is priced as before, for a suite about traces. */
export const everyCheckPriced = {
  coverOf: async () => ({ kind: "organization" as const, checksPriceAccepted: false }),
};

/** One day's unpriced calls of an organization, as the tally flushes them. */
export function freeCalls({
  organizationId,
  day,
  characters,
  costNanoUsd,
}: {
  organizationId: string;
  day: number;
  characters: number;
  costNanoUsd: number;
}) {
  return {
    organizationId,
    day,
    use: "trace_masking",
    outcome: "ok",
    batches: 0,
    texts: 0,
    characters: 0,
    calls: 0,
    heldTexts: 0,
    heldCalls: 0,
    oversizedBatches: 0,
    freeCharacters: characters,
    freeCostNanoUsd: costNanoUsd,
  };
}
