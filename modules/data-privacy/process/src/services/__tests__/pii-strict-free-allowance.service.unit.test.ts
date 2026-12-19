/**
 * @vitest-environment node
 * Which organisations the settings page shows a Strict free allowance to.
 * Spec: modules/data-privacy/specs/pii-strict-free-allowance.feature
 */
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryPiiRedactionUsageBillingRepository } from "../../repositories/memory/memory.pii-redaction-usage-billing.repository.ts";
import {
  PII_REDACTION_MODEL_FREE_FLAG,
  PII_STRICT_FREE_ALLOWANCE_FLAG,
} from "../../rules/pii-redaction-model.rules.ts";
import { PiiStrictFreeAllowanceService } from "../pii-strict-free-allowance.service.ts";

const CENT = 10_000_000;
const FREE = "org-free";
const BILLED = "org-billed";
const FREE_LISTED = "org-free-listed";
const TIERED = "org-tiered";

async function allowances({
  flagOn,
  selfHosted = false,
  spendTotals = { findTotal: async () => ({ spentNanoUsd: 38 * CENT }) },
}: {
  flagOn: boolean;
  selfHosted?: boolean;
  spendTotals?: { findTotal: () => Promise<{ spentNanoUsd: number }> };
}) {
  const usageBilling = MemoryPiiRedactionUsageBillingRepository.create();
  const fact = { occurredAtMs: 1, fromCatchUp: false };
  await usageBilling.upsert({ organizationId: FREE, usageBilled: false, paidPlan: false, ...fact });
  await usageBilling.upsert({ organizationId: BILLED, usageBilled: true, paidPlan: true, ...fact });
  await usageBilling.upsert({
    organizationId: TIERED,
    usageBilled: false,
    paidPlan: true,
    ...fact,
  });
  return PiiStrictFreeAllowanceService.create({
    usageBilling,
    spendTotals,
    featureFlags: createApiFixture<FeatureFlagApi>({
      isEnabled: async (key, target) =>
        (key === PII_STRICT_FREE_ALLOWANCE_FLAG && flagOn) ||
        (key === PII_REDACTION_MODEL_FREE_FLAG &&
          target.kind === "organization" &&
          target.organizationId === FREE_LISTED),
    }),
    selfHosted,
  });
}

describe("given the free allowance flag is on", () => {
  /** @scenario "The settings snapshot carries the allowance only where it applies" */
  it("shows the allowance to the free organisation alone", async () => {
    const service = await allowances({ flagOn: true });

    expect(await service.shownAllowanceOf({ organizationId: FREE })).toEqual({
      kind: "free",
      allowanceNanoUsd: 100 * CENT,
      leftNanoUsd: 62 * CENT,
    });
    for (const organizationId of [BILLED, FREE_LISTED, TIERED]) {
      expect(await service.shownAllowanceOf({ organizationId })).toEqual({ kind: "none" });
    }
  });
});

describe("given the spend total cannot be read", () => {
  /** @scenario "A paying organisation is never capped when the spend total cannot be read" */
  it("leaves billed and tiered organisations uncapped and fails the free one", async () => {
    const failure = new Error("postgres unavailable");
    const service = await allowances({
      flagOn: true,
      spendTotals: {
        findTotal: async () => {
          throw failure;
        },
      },
    });

    for (const organizationId of [BILLED, TIERED]) {
      expect(await service.capOf({ organizationId })).toBe("uncapped");
    }
    await expect(service.capOf({ organizationId: FREE })).rejects.toBe(failure);
  });
});

describe("given a self-hosted install with the free allowance flag on", () => {
  /** @scenario "A self-hosted organisation is never capped and sees no allowance" */
  it("leaves a free organisation past $1.00 uncapped and shows it nothing", async () => {
    const service = await allowances({
      flagOn: true,
      selfHosted: true,
      spendTotals: { findTotal: async () => ({ spentNanoUsd: 250 * CENT }) },
    });

    for (const organizationId of [FREE, "org-never-billed"]) {
      expect(await service.capOf({ organizationId })).toBe("uncapped");
      expect(await service.shownAllowanceOf({ organizationId })).toEqual({ kind: "none" });
    }
  });
});

describe("given the free allowance flag is off", () => {
  it("shows no allowance to anyone", async () => {
    const service = await allowances({ flagOn: false });

    expect(await service.shownAllowanceOf({ organizationId: FREE })).toEqual({ kind: "none" });
  });
});
